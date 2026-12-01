import {
  Config,
  createHarness,
  type ApprovalRequest,
  type IHarness,
  SUPPORTED_PROVIDERS,
} from "@racso2609/core";
import { CommandContext, CommandRepository } from "@/commands/CommandRepository";
import { createFlows, type Flows } from "@/flows";
import { startSetup } from "@/flows/startSetup";
import { createLogger, type ILogger } from "@racso2609/core";
import { input } from "@/terminal/stdin";
import { CliUiAdapter } from "@/ui/CliUiAdapter";
import { TuiUiAdapter } from "@/ui/TuiUiAdapter";
import {
  batchKey,
  CONTINUATION_DROPPED_NOTICE,
  CONTINUATION_PROMPT,
  continuationDecision,
  dropContinuations,
  type QueuedPrompt,
} from "@/ui/continuation";
import { toStatusEvent, toUiEvents } from "@/ui/renderEvents";
import type { UiAdapter } from "@/ui/UiAdapter";

// Message of the bare `--resume` that finds no persisted session at all.
const NO_SESSIONS_TO_RESUME = "no hay sesiones que reanudar";

// How long shutdown() waits for the MCP servers to close before giving up.
// Closing one means signalling a child and waiting for it to go, and that wait
// can hang (a server that ignores SIGTERM, a transport that never settles).
// Past this the loop stops waiting and leaves anyway: a terminal left in ink
// mode with the process still alive is the worse failure.
//
// Saving the session is deliberately outside this deadline: it is a
// `writeFileSync`, which cannot hang, can only take time proportional to the
// size of `session.json`, and cutting it half way with a timeout would leave a
// truncated file behind.
export const SHUTDOWN_TIMEOUT_MS = 3_000;

// Resolved by the timer of `bounded()` when the wait ran out, so a caller can
// tell a timeout from a promise that resolved with `undefined`.
const TIMED_OUT = Symbol("timed out");

// Waits for `promise`, or for `ms` milliseconds, whichever comes first.
const bounded = async <T>(promise: Promise<T> | T, ms: number): Promise<T | typeof TIMED_OUT> => {
  let timer: NodeJS.Timeout | undefined;

  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms).unref();
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    // The promise that won leaves a pending timer behind: clear it, so a
    // resolved wait does not keep the loop alive until the deadline.
    if (timer) clearTimeout(timer);
  }
};

// Emits the children persisted in the session (previous runs) so the strip
// starts with what the session launched instead of empty. Only the core knows
// whether a load happened, so the loop asks instead of guessing.
export const showChildHistory = (harness: IHarness, ui: UiAdapter) => {
  const handles = harness.childHistory();
  if (handles.length) ui.render({ type: "spawnHistory", handles });
};

// Emits the conversation the session now in charge carries, so a resumed one
// paints its messages instead of keeping the previous transcript on screen. An
// empty conversation stays silent: a new session must not clear the screen.
export const showConversation = (harness: IHarness, ui: UiAdapter) => {
  const entries = harness.conversation();
  if (entries.length) ui.render({ type: "conversation", entries });
  // The last close is persisted outside history: painting it here is what
  // makes a failed/incomplete turn survive /resume as a visible notice.
  const outcome = harness.lastTurnOutcome?.();
  if (outcome) ui.render({ type: "turnEnd", outcome });
};

// Thrown by resolveResume() when resuming cannot be honoured. It escapes
// start() on purpose: main.ts is the one that reports it and decides the exit
// code, so a single place decides how a run ends, and it is raised before
// initialize() and before any renderer is built.
class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

interface MainLoopOptions {
  // Id of a previously persisted session to resume on boot. A full id, a unique
  // prefix or a 1-based index: resolveSession decides which.
  sessionId?: string;
  // Resume the most recent session instead of naming one. An id wins over it.
  resumeLatest?: boolean;
  // Agent to use when starting a new session.
  agent?: string;
  // Configuration source; defaults to a new Config.
  config?: Config;
  // Renders the full-screen ink TUI instead of plain lines.
  tui?: boolean;
  // Renderer to paint through instead of the one `tui` would build. A seam for
  // tests; the real boot never passes it.
  ui?: UiAdapter;
}

class MainLoop {
  harness: IHarness;
  config: Config;
  commands: CommandRepository;
  // Renderer the loop paints through. Built on first use and never in the
  // constructor: mounting ink is a side effect on the terminal, and a boot that
  // is about to be refused (an unreadable --resume) must not have one. Every
  // path that can reach a refusal runs before this is first touched.
  private renderer: UiAdapter | null = null;
  private createdFlows: Flows | null = null;
  // Which renderer to build on first use.
  private tui: boolean;
  // Guard so the shutdown handler runs only once.
  private closing = false;
  // Prompts submitted by the TUI. The line renderer reads stdin directly.
  // A continuation travels here too, marked, so a user prompt can drop it.
  private queue: QueuedPrompt[] = [];
  private pending: ((turn: QueuedPrompt) => void) | null = null;
  // True from the moment the loop takes a prompt until the turn it starts has
  // closed. Without it a prompt taken out of the queue looks parked in
  // nextPrompt(), and a child settling right then would start a second turn
  // behind the one still running.
  private turnInFlight = false;
  // Batch of undelivered children the "I will wait for your prompt" notice was
  // already shown for, so typing does not repeat it on every keystroke.
  private noticedBatch = "";
  // Automatic turns queued since the last prompt the user sent. It lives here
  // because spending a budget is a policy of the loop, not a fact of the
  // session, and it is deliberately not persisted: a restarted session starts
  // with a fresh budget instead of inheriting the spend of a previous run, which
  // would leave the user capped by turns they never saw.
  private autoContinuations = 0;
  // Aborts the in-flight ask() on SIGINT.
  protected turnAbort: AbortController | null = null;

  constructor(options: MainLoopOptions = {}) {
    this.config = options.config ?? new Config();
    this.commands = new CommandRepository();
    this.tui = options.tui ?? false;
    // A seam for tests that need a renderer without a terminal. Assigning one
    // builds nothing else.
    if (options.ui) this.renderer = options.ui;
    this.harness = createHarness({
      config: this.config,
      // Asked lazily, at the first render or the first approval: by then
      // start() has already accepted the session it was asked to resume.
      logger: lazyLogger(() => this.ui),
      approval: (request: ApprovalRequest) => this.ui.promptApproval(request),
    });
  }

  // The renderer, built the first time something needs to paint or to ask a
  // question. A boot refused before that ran nothing that could have needed
  // it.
  get ui(): UiAdapter {
    this.renderer ??= this.tui
      ? new TuiUiAdapter(this.config.config.ui?.theme)
      : new CliUiAdapter();

    return this.renderer;
  }

  // The `ui` above used to be a plain field that tests assigned to, so the
  // setter keeps that seam working.
  set ui(ui: UiAdapter) {
    this.renderer = ui;
  }

  // The flows the slash commands use. They ask their pickers through the UI,
  // so they are built with it on first use, not in the constructor: they are
  // only needed once a command wants one.
  get flows(): Flows {
    this.createdFlows ??= createFlows(this.ui, [...SUPPORTED_PROVIDERS]);

    return this.createdFlows;
  }

  // Boots the session, wiring key handling and running the prompt loop.
  // Runs the interactive config setup first when no provider is configured.
  async start(options: MainLoopOptions = {}) {
    // Resolved before anything else, and so before the setup flow: startSetup()
    // writes to the terminal and may ask questions, and a session that cannot be
    // resumed must not get that far. Re-resolving here is deliberate even when
    // main.ts already did it and passes the full id back: start() is called
    // directly with raw flag values too (a prefix, a 1-based index), and it is the
    // one that must not hand core something it would load literally. Resolving a
    // full id again is idempotent, since resolveSession() matches the exact id
    // first.
    const sessionId = this.resolveResume(options);

    if (this.config.needsSetup()) {
      await startSetup(this.config);
    }

    await this.harness.initialize({
      sessionId,
      agent: options.agent,
    });

    // A resumed session keeps the children of its previous runs on disk, so the
    // strip starts with them; starting and settling produce pushed events, since
    // the UI shows a child the moment it exists, even inside a turn.
    showChildHistory(this.harness, this.ui);
    // The session may have been resumed by id: its conversation is what the
    // screen must show, not what a previous run left there.
    showConversation(this.harness, this.ui);

    this.harness.onSpawnEvent((event) => {
      this.ui.render(
        event.type === "started"
          ? { type: "spawn", handle: event.handle }
          : { type: "spawnSettled", handle: event.handle },
      );

      // A child that settles while the session waits for a prompt can leave work
      // the parent still owes: that turn starts on its own. A settle that lands
      // mid-turn is not continued from here; the end of that turn judges it.
      if (event.type === "settled") this.maybeContinue();
    });

    if (this.isTui()) {
      // Ink owns stdin, so the app pushes prompts into the same loop.
      (this.ui as TuiUiAdapter).start({
        onSubmit: (prompt) => this.enqueueFromUser(prompt),
        onExit: () => void this.shutdown(0),
        // A click on a running child of the strip stops it with the same verb
        // /stop uses, so both paths end in the same abort — and answer the same
        // way: a child that settled between the frame on screen and the click
        // aborts nothing, so that is said out loud instead of swallowed.
        onCancelSpawn: (spawnId) => {
          const stopped = this.harness.cancelSpawn(spawnId);

          if (!stopped) {
            this.ui.render({
              type: "notice",
              message: `Unknown or already finished child: ${spawnId}`,
            });
          }

          return stopped;
        },
        // The draft decides whether a continuation may start: the box reports every
        // change, including the emptying that follows a send.
        onDraftChange: () => this.maybeContinue({ fromDraft: true }),
        // The catalog the input box completes: the dropdown is a menu of the
        // commands the loop can actually run.
        commands: this.commands.list(),
      });
    } else {
      this.printStatus();
    }

    this.installKeyHandlers();
    await this.loop();
  }

  // The id core must load, or undefined for a brand new session: the only door
  // to a session id, and the same gate /resume uses. initialize() loads an id
  // literally, so a prefix or a 1-based index reaching it would boot a fresh
  // session in silence. Public because main.ts runs it before the logo and
  // before start(): a boot that cannot be honoured has to fail before anything
  // touches the terminal. Throws UsageError (before initialize() and before any
  // renderer is built) instead of falling back to the literal.
  resolveResume(options: MainLoopOptions): string | undefined {
    const target = options.sessionId?.trim();
    if (target) {
      const resolved = this.harness.resolveSession(target);
      if (!resolved) throw new UsageError(`no session matches "${target}"`);

      return resolved;
    }

    if (!options.resumeLatest) return undefined;

    // listSessions() is ordered by activity, so the first entry is the most
    // recent. An empty store cannot honour "the latest one", and booting a new
    // session instead would look like the flag had been ignored.
    const latest = this.harness.listSessions()[0]?.id;
    if (!latest) throw new UsageError(NO_SESSIONS_TO_RESUME);

    return latest;
  }

  // Asked from the prompt loop, which may run before anything was painted
  // (a first command with nothing to render), so it reads the choice and not
  // the renderer: an `instanceof` would build one.
  protected isTui(): boolean {
    return this.renderer ? this.renderer instanceof TuiUiAdapter : this.tui;
  }

  // Ctrl-C triggers cleanup and exit. A first SIGINT during a turn aborts the
  // in-flight ask so the provider stops waiting; a second SIGINT, or one while
  // idle, shuts down.
  protected installKeyHandlers() {
    process.on("SIGINT", () => {
      if (this.closing) {
        this.ui.close();
        process.exit(130);
        return;
      }

      if (this.turnInFlight && this.turnAbort && !this.turnAbort.signal.aborted) {
        this.turnAbort.abort(new Error("Turn interrupted by SIGINT"));
        this.ui.render({ type: "notice", message: "Interrupting turn..." });
        return;
      }

      void this.shutdown(130);
    });
  }

  // Hands a prompt to the loop waiting for one. The entry is built even on the
  // direct hand-off: the turn it starts marks the batch it waits for, which is
  // what tells its end that the work was delivered.
  protected enqueue(
    prompt: string,
    kind: "user" | "continuation" = "user",
    batch: QueuedPrompt["batch"] = undefined,
    fromDraft = false,
  ) {
    const entry: QueuedPrompt = {
      text: prompt,
      continuation: kind === "continuation",
      ...(fromDraft ? { fromDraft } : {}),
      ...(batch ? { batch } : {}),
    };

    if (this.pending) {
      const resolve = this.pending;
      this.pending = null;
      // Hand-off is delivery: the loop wakes up with this turn already in hand.
      if (entry.continuation) this.autoContinuations += 1;
      resolve(entry);
      return;
    }
    this.queue.push(entry);
  }

  // A prompt the user typed wins over the continuations still waiting: they
  // would run the very work the user is asking for now.
  protected enqueueFromUser(prompt: string) {
    // Any prompt the user sends opens a new budget, whether it drops a
    // continuation or arrives after the cap stopped the chain.
    this.autoContinuations = 0;
    // The send empties the input box, and that draft change may have queued a
    // continuation a moment ago: it is the user prompt itself that supersedes it,
    // so it goes with the ones already waiting.
    if (dropContinuations(this.queue, this.queue.length) > 0) {
      this.ui.render({ type: "notice", message: CONTINUATION_DROPPED_NOTICE });
    }
    this.enqueue(prompt);
  }

  // Starts a turn on its own when a child left work and the user is not
  // holding the loop. Called from the only two points where that can become
  // true: a child settling, and the end of a turn, because a settle that lands
  // mid-turn (or behind an approval dialog) is only continuable once the turn
  // that was running is over. Both go through here so the rule lives once.
  //
  // `userPrompt` marks the end of a turn the user asked for: their prompt
  // supersedes any continuation still owed, and delivering the batch is all the
  // work it needs. `atTurnEnd` lets that moment judge a settle even though the
  // prompt was already taken and the loop has no parked resolver.
  protected maybeContinue(
    options: { userPrompt?: boolean; fromDraft?: boolean; atTurnEnd?: boolean } = {},
  ) {
    const pending = this.harness.pendingSpawns();
    const key = batchKey(pending);
    // Another batch is another chance to announce we are waiting; an emptied
    // one simply forgets the notice it had already given.
    if (key !== this.noticedBatch) this.noticedBatch = "";

    const decision = continuationDecision({
      waitingForPrompt: this.isWaitingForPrompt(),
      atTurnEnd: options.atTurnEnd ?? false,
      hasUserDraft: this.hasUserDraft(),
      pending,
      budget: { used: this.autoContinuations, max: this.maxAutoContinuations() },
      userSentPrompt: options.userPrompt ?? false,
      fromDraft: options.fromDraft ?? false,
    });
    // The queue is the truth about what will run next, so dropping from the
    // verdict keeps the budget honest: a dropped continuation never runs.
    if (decision.discard && dropContinuations(this.queue, this.queue.length) > 0) {
      this.ui.render({ type: "notice", message: CONTINUATION_DROPPED_NOTICE });
    }

    if (decision.notice && this.noticedBatch !== key) {
      this.noticedBatch = key;
      this.ui.render({ type: "notice", message: decision.notice });
    }
    if (decision.continue) this.enqueue(CONTINUATION_PROMPT, "continuation", pending);
  }

  // The cap from the config, read on every decision so an edited value applies
  // without restarting. Missing (unreachable past Config.applyDefaults) falls
  // back to the same default rather than meaning "no cap".
  protected maxAutoContinuations(): number | false {
    return this.config.config.sessions?.maxAutoContinuations ?? 5;
  }

  // True when the loop is parked in nextPrompt() with nobody to hand a prompt
  // to: the only moment a turn may start without the user asking for it. A turn
  // already running is not waiting, even between taking its prompt and parking
  // again.
  protected isWaitingForPrompt(): boolean {
    return !this.turnInFlight && this.pending !== null && this.queue.length === 0;
  }

  // Only the TUI knows whether the input box holds text the user has not sent;
  // the line renderer reads stdin itself and has no draft to inspect.
  protected hasUserDraft(): boolean {
    const ui = this.ui as Partial<TuiUiAdapter>;

    return this.isTui() && typeof ui.hasDraft === "function" && ui.hasDraft();
  }

  // Next prompt: from the TUI queue, or from stdin in line mode. A queued
  // continuation is marked, so the turn it starts knows nobody asked for it.
  protected async nextPrompt(): Promise<QueuedPrompt> {
    // The line renderer reads stdin directly, so it has no queue to park a
    // resolver in and no draft to respect: a continuation would have to steal a
    // turn the user is about to type into. Continuations are TUI-only.
    if (!this.isTui()) {
      const text = await input("Type your prompt: ", { commands: this.commands.list() });

      return { text, continuation: false };
    }

    const queued = this.queue.shift();
    if (queued !== undefined) {
      // Taking it out of the queue is the moment an automatic turn starts.
      // Counting at enqueue would charge continuations a user prompt drops.
      if (queued.continuation) this.autoContinuations += 1;
      return queued;
    }

    return new Promise<QueuedPrompt>((resolve) => {
      this.pending = resolve;
    });
  }

  // Main prompt loop: reads, dispatches to the harness and renders output.
  protected async loop() {
    while (true) {
      const turn = await this.nextPrompt();
      const prompt = turn.text.trim();
      if (!prompt) continue;

      if (prompt.startsWith("/")) {
        const before = this.harness.status().sessionId;
        const handled = await this.commands.run(prompt, this.commandContext());
        // A command can switch sessions (/resume, /switch): the screen must show
        // the conversation and the children of the session we are in now, not the
        // previous one. The conversation goes first: it replaces the transcript, and
        // the strip belongs to the session it just painted.
        if (this.harness.status().sessionId !== before) {
          showConversation(this.harness, this.ui);
          showChildHistory(this.harness, this.ui);
        }
        if (!handled) {
          this.ui.render({
            type: "notice",
            message: `Unknown command: ${prompt}. Type /help for a list.`,
          });
        }
        continue;
      }

      this.ui.render({ type: "turnStart", prompt });
      // From here until turnEnd the loop owes the user an answer: no child settling
      // in between may start a turn of its own.
      this.turnInFlight = true;
      this.turnAbort = new AbortController();
      // A turn nobody asked for carries the batch it was queued for: delivering it
      // is the work it owed.
      const owed = turn.continuation ? (turn.batch ?? []) : [];
      const userPrompt = !turn.continuation;

      try {
        const { text, images, outcome } = await this.harness.ask(prompt, {
          signal: this.turnAbort.signal,
          onEvent: (event) => {
            for (const uiEvent of toUiEvents(event)) this.ui.render(uiEvent);
          },
          // Only a continuation is marked: core keeps the turn in the history but
          // leaves it out of conversation(), so /resume does not show the automatic
          // text as if the user had typed it. A turn the user sent never carries the
          // flag, even when children are still waiting for it.
          unprompted: turn.continuation ? true : undefined,
        });

        // The final text is authoritative: the stream may have been empty (no
        // deltas) or cut short. The line renderer prints it as one notice; the TUI
        // replaces the accumulated answer with it.
        if (text) {
          this.ui.render({ type: "answer", text });
        }
        // A prompt the user sent while this turn ran was queued, not dropped: it
        // supersedes the continuation and the work this turn delivered.
        const queuedUserPrompt = this.queue.some((entry) => !entry.continuation);
        // Delivering the batch a continuation waited for is the continuation itself,
        // so the same results are not continued a second time. A user turn owed no
        // batch, so a child that settled while it ran is still owed.
        const deliveredOwed =
          owed.length > 0 && batchKey(this.harness.pendingSpawns()) !== batchKey(owed);
        for (const image of images ?? []) {
          await this.ui.renderImage(image.url);
        }
        // Release the turn before judging what settled inside ask(): the prompt
        // was taken already, so the loop has no parked resolver to infer from,
        // and a render that throws cannot leave the flag hanging.
        this.turnInFlight = false;
        this.turnAbort = null;
        this.maybeContinue({
          atTurnEnd: true,
          userPrompt: queuedUserPrompt || (userPrompt && deliveredOwed),
        });
        // A turn nobody asked for that queues another one goes on alone: its close
        // says so instead of looking like a stopped process. The last turn of the
        // chain (a completed one queues nothing) closes like any other turn.
        this.ui.render({
          type: "turnEnd",
          text,
          outcome,
          continuation: turn.continuation && this.queue.some((entry) => entry.continuation),
        });
        this.printStatus();
      } catch (err) {
        this.turnInFlight = false;
        this.turnAbort = null;
        this.maybeContinue({
          atTurnEnd: true,
          userPrompt: this.queue.some((entry) => !entry.continuation),
        });
        this.ui.render({
          type: "notice",
          message: `failed to handle prompt: ${String(err)}`,
        });
      }
    }
  }

  protected printStatus() {
    this.ui.render(toStatusEvent(this.harness.status()));
  }

  // Dependencies exposed to slash command handlers.
  protected commandContext(): CommandContext {
    return {
      harness: this.harness,
      flows: this.flows,
      config: this.config,
      exit: () => void this.shutdown(0),
      clear: () => this.ui.render({ type: "reset" }),
      notify: (message) => this.ui.render({ type: "notice", message }),
      help: () => this.commands.helpText(),
    };
  }

  // Releases the terminal without exiting, for a run that dies of an error main.ts
  // does not report itself: the entrypoint still leaves on its own, and ink
  // would stay mounted (and the tty unrestored) over the failure. Idempotent, and
  // a no-op when no renderer was ever built. Persisting the session stays with
  // shutdown(): a boot that failed has nothing worth saving.
  close() {
    if (this.closing) return;
    this.closing = true;

    this.renderer?.close();
  }

  // Persists the session, closes its MCP servers, restores the terminal and
  // exits.
  //
  // The close is awaited before process.exit: an MCP server is a child process,
  // and exiting first would leave it running. A close that throws is reported
  // instead of leaving the exit to skip.
  //
  // The two halves are driven apart on purpose, which is why this does not call
  // `harness.shutdown()`: saving is a synchronous write that cannot hang, and a
  // deadline over it could truncate `session.json`; the close is the half that
  // can hang, so only it is raced against SHUTDOWN_TIMEOUT_MS. A failed save is
  // reported and the close is attempted anyway.
  //
  // A second Ctrl-C during the wait leaves without waiting (see
  // installKeyHandlers), so a hanging close costs at most one deadline.
  protected async shutdown(code: number): Promise<void> {
    if (this.closing) return;
    this.closing = true;

    // Painted before the wait, so the terminal does not look frozen between the
    // Ctrl-C and the deadline: closing the framework and its servers is not
    // instant even when nothing hangs.
    this.ui.render({ type: "notice", message: "closing the MCP servers..." });

    try {
      this.harness.save();
    } catch (err) {
      // The session of this run is lost; the close below still runs.
      this.ui.render({
        type: "notice",
        message: `failed to persist session on shutdown: ${String(err)}`,
      });
    }

    try {
      const outcome = await bounded(this.harness.closeMcp(), SHUTDOWN_TIMEOUT_MS);

      if (outcome === TIMED_OUT) {
        // Not "the signal was already sent": the SIGKILL of the escalation runs
        // behind a sleep, on the path this stopped waiting for, so a server that
        // ignores the signal can outlive the process.
        this.ui.render({
          type: "notice",
          message: `closing the MCP servers is taking longer than ${SHUTDOWN_TIMEOUT_MS} ms: exiting anyway, a server that ignores the signal may outlive this process`,
        });
      }
    } catch (err) {
      this.ui.render({
        type: "notice",
        message: `failed to close the mcp servers: ${String(err)}`,
      });
    }

    this.ui.close();
    process.exit(code);
  }
}

// The logger is optional in the UI contract; line mode always provides one.
const uiLogger = (ui: UiAdapter): ILogger => {
  if ("logger" in ui && typeof ui.logger === "function") {
    return (ui.logger as () => ILogger)();
  }
  return createLogger(() => {});
};

// Forwards to the logger of the renderer, asking for the renderer only when a
// line is actually logged: building it in the constructor is what mounted ink
// for a run that was refused right after. Each level asks for the renderer of
// the moment, so the six levels of the contract stay whatever it provides.
const lazyLogger = (ui: () => UiAdapter): ILogger => {
  const forward = (name: keyof ILogger) => (first: unknown, second?: string) =>
    uiLogger(ui())[name](first, second);

  return {
    fatal: forward("fatal"),
    error: forward("error"),
    warn: forward("warn"),
    info: forward("info"),
    debug: forward("debug"),
    trace: forward("trace"),
  };
};

export { MainLoop, UsageError };
export type { MainLoopOptions };

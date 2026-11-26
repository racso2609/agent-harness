import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AskOptions,
  ConversationEntry,
  HarnessOptions,
  IHarness,
  SessionSummary,
  SpawnHandle,
  SpawnEventListener,
} from "@racso2609/core";
import type { MainLoopOptions } from "../../src/MainLoop";
import type { TuiState } from "../../src/ui/tui/App";
import type { UiEvent } from "../../src/ui/UiAdapter";

// Ink patches the console the moment it mounts, which a headless run cannot
// take, so the renderer is stubbed: these tests are about the wiring of the
// loop, not about what ink paints.
// The loop would otherwise run the interactive setup on a machine with no
// usable config, and that flow reads stdin. The config these cases build has no
// providers, so `needsSetup()` is true by construction and the flow is stubbed.
vi.mock("../../src/flows/startSetup", () => ({ startSetup: async () => {} }));

vi.mock("ink", () => ({
  render: () => ({ rerender: () => {}, unmount: () => {} }),
  Box: () => null,
  Text: () => null,
  useInput: () => {},
  useStdout: () => ({ stdout: { columns: 80, rows: 24 } }),
}));

const { MainLoop, UsageError } = await import("../../src/MainLoop");
const { Config, SUPPORTED_PROVIDERS } = await import("@racso2609/core");
const { TuiUiAdapter } = await import("../../src/ui/TuiUiAdapter");
const { createFlows } = await import("../../src/flows");

// The loop runs a stdin loop that cannot be mounted, so the prompts are handed
// to it the way the TUI does: through the callback the adapter gets from
// start(). This is the real MainLoop — its queue, its slash dispatch and its
// turns — with only the renderer substituted where it touches the terminal.
class Probe extends TuiUiAdapter {
  get view(): TuiState {
    return this.state as TuiState as TuiState;
  }

  get events(): UiEvent[] {
    return this.seen;
  }

  // Everything rendered, in order, for the assertions about the repaint.
  protected seen: UiEvent[] = [];

  override render(event: UiEvent) {
    this.seen.push(event);
    super.render(event);
  }

  // What the input box reports when the user sends a prompt.
  submit(prompt: string) {
    this.reportDraft("");
    this.onSubmit(prompt);
  }

  // Forgets what was rendered so far, so an assertion can be about one command.
  clearEvents() {
    this.seen = [];
  }
}

const CONTINUATION =
  "Continue with the work left by the children whose results you just received. If nothing is left, say so and stop.";

const handle = (overrides: Partial<SpawnHandle> = {}): SpawnHandle => ({
  spawnId: "spawn-1",
  sessionId: "session-old",
  agentId: "coder",
  prompt: "implement",
  status: "running",
  startedAt: new Date(0).toISOString(),
  ...overrides,
});

type Settle = (settled: SpawnHandle) => void;

interface FakeOptions {
  // Sessions the store lists, most recent first; empty means a first run.
  sessions?: SessionSummary[];
  // Session `loadSession` switches to; undefined means the switch failed.
  resumeTo?: string;
  conversation?: ConversationEntry[];
  history?: SpawnHandle[];
  // Undelivered children of the parent; drained once a continuation turn runs,
  // which is what delivery does in core.
  pending?: SpawnHandle[];
  maxAutoContinuations?: number | false;
  onAsk?: (prompt: string, settle: Settle) => void | Promise<void>;
  throwOnFirstAsk?: boolean;
}

// A complete harness, not just the two methods the helpers use: the real loop
// calls initialize, status, ask and the spawn subscription too, and a stub that
// lied about them would let the wiring under test go untested.
const fakeHarness = (options: FakeOptions = {}) => {
  const calls = {
    ask: [] as { prompt: string; options?: AskOptions }[],
    // What the loop asked core to boot, which is the whole point of resuming.
    initialize: [] as (HarnessOptions | undefined)[],
  };
  const listeners: SpawnEventListener[] = [];
  let sessionId = "session-new";
  let pending = options.pending ?? [];
  const settle: Settle = (settled) => {
    pending = [...pending.filter((entry) => entry.spawnId !== settled.spawnId), settled];
    for (const listener of listeners) listener({ type: "settled", handle: settled });
  };

  const harness: IHarness = {
    ...options.harness,
    initialize: async (initOptions) => {
      calls.initialize.push(initOptions);
    },
    ask: async (prompt, askOptions) => {
      calls.ask.push({ prompt, options: askOptions });
      pending = [];
      await options.onAsk?.(prompt, settle);
      if (options.throwOnFirstAsk && calls.ask.length === 1) throw new Error("provider exploded");
      return { text: "done" };
    },
    status: () => ({
      sessionId,
      provider: "openai",
      model: "gpt-test",
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      costUsd: 0,
      contextTokens: 0,
      contextUsage: 0,
      autoCompact: true,
      autoCompactThreshold: 60,
    }),
    listSessions: () =>
      options.sessions ?? [
        {
          id: "session-old",
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-02T00:00:00.000Z",
          provider: "openai",
          model: "gpt-test",
          messageCount: 2,
          title: "hola",
        },
      ],
    // The real gate, narrowed to what these cases need: an exact id, a unique
    // prefix or a 1-based index resolve; anything else does not, so a case
    // cannot "resume" a session the store never held.
    resolveSession: (target) => {
      const sessions = options.sessions ?? [{ id: "session-old" }];
      const index = Number(target);
      if (Number.isInteger(index) && index >= 1 && index <= sessions.length) {
        return sessions[index - 1]!.id;
      }
      const matches = sessions.filter((session) => session.id.startsWith(target));
      return matches.length === 1 ? matches[0]!.id : undefined;
    },
    loadSession: async () => {
      if (!options.resumeTo) return false;
      sessionId = options.resumeTo;
      return true;
    },
    save: () => {},
    conversation: () => options.conversation ?? [],
    listProviders: () => [...SUPPORTED_PROVIDERS],
    listProviderDetails: () => [],
    configureProvider: () => {},
    removeProvider: () => false,
    setProvider: async () => false,
    listModels: () => [],
    setModel: () => false,
    listAgents: () => [],
    listSkills: () => [],
    reloadSkills: () => [],
    setAgent: async () => false,
    approveWith: () => {},
    spawn: () => handle(),
    pollSpawn: () => undefined,
    listSpawns: () => [],
    childHistory: () => options.history ?? [],
    pendingSpawns: () => pending,
    onSpawnEvent: (listener) => {
      listeners.push(listener);
      return () => {};
    },
    waitSpawn: async () => undefined,
    collectSpawns: async () => [],
    compactSession: async () => false,
    shutdown: () => {},
  };

  return { harness, calls, settle };
};

const sleep = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits for the loop to reach a state, so no case depends on how many
// microtasks a turn happens to take.
const until = async (done: () => boolean) => {
  for (let attempt = 0; attempt < 500 && !done(); attempt += 1) await sleep(1);

  expect(done()).toBe(true);
};

// Boots a real MainLoop in TUI mode on that fake harness and lets the test type
// into it. TUI mode is what parks the loop, which is the only state a turn can
// start on its own from.
const boot = async (options: FakeOptions = {}, start: MainLoopOptions = {}) => {
  const { harness, calls, settle } = fakeHarness(options);

  // A hand-built config with no providers is the one shape that never prompts:
  // it keeps the setup flow (which does read stdin) out of the run.
  const config = new Config();
  config.config.providers = {};
  config.config.defaultProvider = undefined;
  if (options.maxAutoContinuations !== undefined) {
    config.config.sessions!.maxAutoContinuations = options.maxAutoContinuations;
  }

  // The renderer goes in through the constructor seam: start() itself builds
  // nothing, so a refusal never reaches an ink mount.
  const ui = new Probe();
  const loop = new MainLoop({ config, tui: true, ui });
  loop.harness = harness;

  // A refusal is a rejected promise now, so the wait watches the promise
  // instead of a process exit.
  const started = loop.start(start).then(
    () => undefined,
    (error: unknown) => error,
  );
  // Either the loop parked in nextPrompt() — the callbacks are wired and a turn
  // may start on its own, which is the only state the queued cases make sense
  // in — or start() rejected the target. A refusal leaves nothing to shut down
  // any more: it throws before nextPrompt(), before initialize() and before any
  // renderer exists. Both states are settled, so the wait accepts either one;
  // each case still asserts which of the two it got.
  const parked = () => (loop as unknown as { isWaitingForPrompt(): boolean }).isWaitingForPrompt();
  let settled = false;
  void started.then(() => {
    settled = true;
  });
  await until(() => parked() || settled);

  return { ui, calls, settle, started, loop };
};

// Nothing here exits the process: the loop stays parked and the pending
// promise goes with the test.
afterEach(() => {
  vi.restoreAllMocks();
});

// /resume repaints the session it switched to: the transcript on screen must be
// the new one, and the turn the loop starts on its own must not read as
// something the user typed. Both are exercised through the real loop.
describe("the session now in charge", () => {
  it("repaints the conversation and the children of the resumed session", async () => {
    const entries: ConversationEntry[] = [
      { role: "user", content: "hola" },
      { role: "assistant", content: "buenas" },
    ];
    const restored = handle({ spawnId: "spawn-old", status: "done" });
    const { ui } = await boot({
      resumeTo: "session-old",
      conversation: entries,
      history: [restored],
    });

    ui.submit("/resume session-old");
    await until(() => ui.view.lines.length === 2);

    // The conversation replaces the whole transcript, styled like a live answer.
    expect(ui.view.lines.map((line) => line.role)).toEqual(["user", "answer"]);
    // The strip belongs to the session on screen too, and its restored children
    // arrive right after.
    expect(ui.view.history.map((entry) => entry.id)).toEqual(["spawn-old"]);
    // Painted once: a second conversation event would clear what it just showed.
    const repaints = ui.events.filter((event) => event.type === "conversation");
    expect(repaints).toHaveLength(1);
  });

  it("leaves the renderer at rest when it repaints", async () => {
    // The turn that was running belonged to the session we left: a transcript
    // repainted with the loop still `running` keeps the clock ticking and every
    // tool/reasoning entry previewing a tail for a turn that will never end.
    const entries: ConversationEntry[] = [{ role: "user", content: "hola" }];
    const { ui } = await boot({ resumeTo: "session-old", conversation: entries });

    ui.render({ type: "turnStart", prompt: "de la sesión anterior" });
    await until(() => ui.view.running === true);

    ui.submit("/resume session-old");
    await until(() => ui.view.lines.length === 1);

    expect(ui.view.running).toBe(false);
    expect(ui.view.activity).toBeUndefined();
  });

  it("ships nothing on boot for a session with nothing to show", async () => {
    const { ui } = await boot();

    ui.submit("/status");
    await until(() => ui.events.some((event) => event.type === "notice"));

    expect(ui.events.some((event) => event.type === "conversation")).toBe(false);
    expect(ui.events.some((event) => event.type === "spawnHistory")).toBe(false);
  });

  it("repaints nothing when a command kept the session", async () => {
    // Boot already painted this conversation once; what matters is that /help,
    // which does not switch sessions, paints nothing on top of it.
    const { ui } = await boot({ conversation: [{ role: "user", content: "de la anterior" }] });
    ui.clearEvents();

    ui.submit("/help");
    await until(() => ui.events.some((event) => event.type === "notice"));

    expect(ui.events.some((event) => event.type === "conversation")).toBe(false);
    expect(ui.events.some((event) => event.type === "spawnHistory")).toBe(false);
  });
});

// Core keeps an automatic turn in the history but leaves it out of
// conversation(), which is what makes /resume look right. The loop is what has
// to say so: without the mark the continuation text reads as a prompt the user
// wrote themselves.
describe("the turn the session starts on its own", () => {
  it("marks the continuation as unprompted", async () => {
    const child = handle({ status: "done", result: "all tests pass" });
    const { calls, settle } = await boot({ pending: [child] });

    // A child settling while the loop waits for a prompt starts a turn on its own.
    settle(child);
    await until(() => calls.ask.length === 1);

    expect(calls.ask[0]!.prompt).toBe(CONTINUATION);
    // Core's option is `?: true`: the flag says "nobody typed this", it is not a
    // boolean switch.
    expect(calls.ask[0]!.options?.unprompted).toBe(true);
  });

  it("does not mark a prompt the user sent, even with children waiting", async () => {
    const child = handle({ status: "done", result: "all tests pass" });
    const { ui, calls } = await boot({ pending: [child] });

    ui.submit("run the tests");
    await until(() => calls.ask.length >= 1);

    expect(calls.ask[0]!.prompt).toBe("run the tests");
    expect(calls.ask[0]!.options?.unprompted).toBeUndefined();
  });
});

describe("the turn that ends with a child still owed", () => {
  const child = (spawnId: string) =>
    handle({ spawnId, status: "done", result: "half of the migration is applied" });

  it("starts a continuation for a child that settled while ask() ran", async () => {
    const settledChild = child("spawn-mid");
    let settled = false;
    const { ui, calls } = await boot({
      onAsk: (_prompt, settleChild) => {
        if (!settled) {
          settled = true;
          settleChild(settledChild);
        }
      },
    });

    ui.submit("do the work");
    await until(() => calls.ask.length >= 2);

    expect(calls.ask.map((call) => call.prompt)).toEqual(["do the work", CONTINUATION]);
  });

  it("lets a prompt the user queued during the turn win", async () => {
    const settledChild = child("spawn-mid");
    let settled = false;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { ui, calls } = await boot({
      onAsk: async (_prompt, settleChild) => {
        if (!settled) {
          settled = true;
          settleChild(settledChild);
          await gate;
        }
      },
    });

    ui.submit("do the work");
    await until(() => calls.ask.length === 1);
    ui.submit("the user asks something else");
    release();
    await until(() => calls.ask.length >= 2);

    expect(calls.ask.map((call) => call.prompt)).toEqual([
      "do the work",
      "the user asks something else",
    ]);
  });

  it("evaluates a settled child when ask() throws", async () => {
    const settledChild = child("spawn-mid");
    let settled = false;
    const { ui, calls } = await boot({
      throwOnFirstAsk: true,
      onAsk: (_prompt, settleChild) => {
        if (!settled) {
          settled = true;
          settleChild(settledChild);
        }
      },
    });

    ui.submit("do the work");
    await until(() => calls.ask.length >= 2);

    expect(calls.ask.map((call) => call.prompt)).toEqual(["do the work", CONTINUATION]);
  });

  it("releases the turn flag when ask() throws with nothing settled", async () => {
    const { ui, calls, loop } = await boot({ throwOnFirstAsk: true });

    ui.submit("do the work");
    await until(() =>
      ui.events.some(
        (event) => event.type === "notice" && event.message.startsWith("failed to handle prompt:"),
      ),
    );

    expect(calls.ask.map((call) => call.prompt)).toEqual(["do the work"]);
    expect((loop as unknown as { turnInFlight: boolean }).turnInFlight).toBe(false);
  });
});

describe("the automatic continuation budget", () => {
  const child = (spawnId: string) =>
    handle({ spawnId, status: "done", result: "half of the migration is applied" });

  it("counts turns it starts and stops at the configured cap", async () => {
    const batches = [child("spawn-a"), child("spawn-b"), child("spawn-c")];
    let index = 1;
    const { ui, calls, settle } = await boot({
      maxAutoContinuations: 2,
      onAsk: (_prompt, settleChild) => {
        const next = batches[index++];
        if (next) settleChild(next);
      },
    });

    settle(batches[0]!);
    await until(() =>
      ui.events.some(
        (event) =>
          event.type === "notice" &&
          event.message ===
            "Stopping automatic continuation: reached maxAutoContinuations (2). Send a prompt to continue.",
      ),
    );

    expect(calls.ask.map((call) => call.prompt)).toEqual([CONTINUATION, CONTINUATION]);
  });

  it("opens a new budget when the user sends a prompt", async () => {
    const first = child("spawn-a");
    const second = child("spawn-b");
    const { ui, calls, settle, loop } = await boot({
      maxAutoContinuations: 1,
      onAsk: (prompt, settleChild) => {
        if (prompt === "manual") settleChild(second);
      },
    });

    settle(first);
    await until(
      () =>
        calls.ask.length === 1 &&
        (loop as unknown as { isWaitingForPrompt(): boolean }).isWaitingForPrompt(),
    );
    ui.submit("manual");
    await until(() => calls.ask.length >= 3);

    expect(calls.ask.map((call) => call.prompt)).toEqual([CONTINUATION, "manual", CONTINUATION]);
  });
});

// /resume without an argument is a picker, and the picker used to hand back a
// "N) id" label that the flow decoded with a regex. These cases pin the two
// halves of that contract: the app receives the catalog of commands, and the
// flow hands the harness the id the option carried.
describe("the session picker", () => {
  it("identifies a session by its id, not by its position in the list", async () => {
    // The harness can order listSessions() differently between two calls, so a
    // position was never a stable identity for the session the user chose.
    const loaded: string[] = [];
    const { harness } = fakeHarness();
    const ui = {
      select: async (request: { options: { label: string }[] }) => {
        expect(request.options.map((option) => option.label)).toEqual(["session-old — hola"]);

        return "session-old";
      },
    } as unknown as Parameters<typeof createFlows>[0];

    const changed = await createFlows(ui, []).changeSession({
      ...harness,
      loadSession: async (id: string) => (loaded.push(id), true),
    } as IHarness);

    expect(changed).toBe(true);
    expect(loaded).toEqual(["session-old"]);
  });

  it("answers a click that stops nothing instead of swallowing it", async () => {
    // The race behind the click: the strip still shows the child as running in the
    // frame the user is looking at, and by the time the press lands the child has
    // settled. cancelSpawn then reports false, and the user must be told so — the
    // same way /stop tells them — rather than see nothing happen at all.
    const start = vi.spyOn(TuiUiAdapter.prototype, "start");
    const cancelSpawn = vi.fn(() => false);
    const { ui } = await boot({ harness: { cancelSpawn } });

    const received = start.mock.calls[0]?.[0] as { onCancelSpawn?: (id: string) => boolean };
    const stopped = received.onCancelSpawn?.("spawn-gone");

    expect(stopped).toBe(false);
    expect(ui.events).toContainEqual({
      type: "notice",
      message: "Unknown or already finished child: spawn-gone",
    });
  });

  it("stops a running child and stays quiet", async () => {
    const start = vi.spyOn(TuiUiAdapter.prototype, "start");
    const cancelSpawn = vi.fn(() => true);
    const { ui } = await boot({ harness: { cancelSpawn } });

    const received = start.mock.calls[0]?.[0] as { onCancelSpawn?: (id: string) => boolean };
    const stopped = received.onCancelSpawn?.("spawn-live");

    expect(stopped).toBe(true);
    expect(cancelSpawn).toHaveBeenCalledWith("spawn-live");
    expect(
      ui.events.some((event) => event.type === "notice" && event.message.startsWith("Unknown")),
    ).toBe(false);
  });

  it("sends the command catalog to the app, which is what the dropdown lists", async () => {
    const start = vi.spyOn(TuiUiAdapter.prototype, "start");

    await boot();

    const received = start.mock.calls[0]?.[0] as { commands?: { name: string }[] };
    const names = received.commands?.map((command) => command.name) ?? [];

    expect(names).toContain("resume");
    expect(names).toContain("model");
  });
});

// Resuming on boot is the same repaint /resume does, only the id comes from the
// command line. These cases pin the hop that used to be missing: whatever the
// flags said has to reach initialize(), because core is the one that loads.
describe("booting into a persisted session", () => {
  const summary = (id: string, updatedAt = "2024-01-02T00:00:00.000Z"): SessionSummary => ({
    id,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt,
    provider: "openai",
    model: "gpt-test",
    messageCount: 2,
    title: id,
  });

  it("hands the given id to initialize and repaints once", async () => {
    const entries: ConversationEntry[] = [
      { role: "user", content: "hola" },
      { role: "assistant", content: "buenas" },
    ];
    const restored = handle({ spawnId: "spawn-old", status: "done" });
    const { ui, calls } = await boot(
      { conversation: entries, history: [restored], resumeTo: "session-old" },
      { sessionId: "session-old" },
    );

    // The loop resolves the id through resolveSession (prefix, index) and hands
    // the full id to initialize, which loads it literally.
    expect(calls.initialize).toEqual([{ sessionId: "session-old", agent: undefined }]);
    // One repaint of each: a second conversation event would clear what it just
    // showed, and the strip follows the transcript it belongs to.
    expect(ui.events.filter((event) => event.type === "conversation")).toHaveLength(1);
    expect(ui.events.filter((event) => event.type === "spawnHistory")).toHaveLength(1);
    expect(ui.view.history.map((entry) => entry.id)).toEqual(["spawn-old"]);
    expect(ui.view.lines.map((line) => line.role)).toEqual(["user", "answer"]);
  });

  it("resolves resumeLatest to the first session of the store", async () => {
    // Core already orders listSessions() by activity, so position one is the
    // most recent one; picking any other would resume a session the user did
    // not mean.
    const { calls } = await boot(
      { sessions: [summary("session-recent"), summary("session-stale", "2023-01-01T00:00:00Z")] },
      { resumeLatest: true },
    );

    expect(calls.initialize).toEqual([{ sessionId: "session-recent", agent: undefined }]);
  });

  it("refuses to start a new session when the store is empty", async () => {
    // Bare `--resume` with nothing persisted cannot be honoured, and booting a
    // fresh session instead would look like the flag was ignored. The loop
    // refuses before initialising and before anything is painted; reporting
    // the reason and leaving with 2 is main.ts's job now, and it is this very
    // error that reaches it. That is the code a misspelled flag gets too,
    // because the command line asked for something that cannot be done
    // either way.
    const { calls, started } = await boot({ sessions: [] }, { resumeLatest: true });

    expect(calls.initialize).toEqual([]);
    await expect(started).resolves.toBeInstanceOf(UsageError);
    await expect(started).resolves.toHaveProperty("message", "no hay sesiones que reanudar");
  });

  it("refuses an id the store cannot resolve", async () => {
    // initialize() loads an id literally: given one it does not know, it boots
    // a brand new session in silence, which is the bug this guards. It is
    // refused for the same reason an empty store is: an id nothing matches is
    // the command line asking for something that cannot be done, exactly like
    // a misspelled flag.
    const { calls, started } = await boot(
      { sessions: [summary("session-known")] },
      { sessionId: "nope" },
    );

    expect(calls.initialize).toEqual([]);
    await expect(started).resolves.toBeInstanceOf(UsageError);
    await expect(started).resolves.toHaveProperty("message", 'no session matches "nope"');
  });

  it("hands core the full id of a prefix the store matches", async () => {
    const { calls } = await boot(
      { sessions: [summary("session-abc123")] },
      { sessionId: "session-ab" },
    );

    expect(calls.initialize).toEqual([{ sessionId: "session-abc123", agent: undefined }]);
  });

  it("prefers the explicit id over resumeLatest", async () => {
    // The id the user named wins even when the first entry of the store is a
    // different session, which is what "the latest one" would have picked.
    const { calls } = await boot(
      { sessions: [summary("session-recent"), summary("session-chosen")] },
      { sessionId: "session-chosen", resumeLatest: true },
    );

    expect(calls.initialize).toEqual([{ sessionId: "session-chosen", agent: undefined }]);
  });

  it("boots a new session when neither is asked for", async () => {
    const { calls } = await boot();

    expect(calls.initialize).toEqual([{ sessionId: undefined, agent: undefined }]);
  });
});

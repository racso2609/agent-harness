import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../../src/types/providers";
import type { Config } from "../../src/configuration";
import { OpenAiProvider } from "../../src/providers/openai";
import { retryHint, SessionManager } from "../../src/session/SessionManager";
import { summarize } from "../../src/session/spawn";
import { resolveInWorkspace } from "../../src/tools/paths";
import { logger } from "../../src/utils/logger";
import type { SessionStore } from "../../src/session/SessionStore";
import { CANCELLED_SUMMARY, DEFAULT_RETRY_GUIDANCE, type SpawnHandle } from "../../src/session/spawn";

const makeConfig = (overrides: Record<string, unknown> = {}) => {
  const config = { providers: {}, ...overrides };

  return {
    config,
    // Mirrors the Config helpers SessionManager delegates to.
    listProviders: () => Object.keys(config.providers),
    listProviderDetails: () =>
      Object.entries(config.providers).map(([id, provider]) => ({
        id,
        type: "openai",
        ...(provider as object),
        isDefault: false,
      })),
    configureProvider: vi.fn(),
    removeProvider: vi.fn(),
    writeConfig: vi.fn(),
  } as unknown as Config;
};

const makeStore = () =>
  ({
    save: vi.fn(),
    load: vi.fn(() => null),
    list: vi.fn(() => []),
  }) as unknown as SessionStore;

const stopTurn = (
  text = "ok",
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number },
  costUsd?: number,
) => ({
  turn: {
    text,
    toolCalls: [],
    finishReason: "stop" as const,
  },
  usage,
  costUsd,
});

describe("SessionManager status", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    provider.getContextWindow = () => 1000;
    provider.getContextTokens = () => 900;
    store = makeStore();
  });

  it("starts with zero usage and cost", () => {
    const session = new SessionManager(makeConfig(), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";

    expect(session.status()).toMatchObject({
      sessionId: session.sessionId,
      provider: "openai",
      model: "model",
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      costUsd: 0,
      contextTokens: 900,
      contextWindow: 1000,
      contextUsage: 0.9,
      autoCompact: true,
      autoCompactThreshold: 60,
    });
  });

  it("accumulates token usage and cost across prompts", async () => {
    const session = new SessionManager(makeConfig({ autoCompact: false }), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    provider.chat = vi.fn(async () =>
      stopTurn("ok", { promptTokens: 100, completionTokens: 50, totalTokens: 150 }, 0.25),
    );

    await session.ask("first");
    await session.ask("second");

    expect(session.status().usage).toEqual({
      inputTokens: 200,
      outputTokens: 100,
      totalTokens: 300,
    });
    expect(session.status().costUsd).toBeCloseTo(0.5);
  });

  it("auto-compacts when context reaches the configured threshold", async () => {
    const session = new SessionManager(
      makeConfig({ autoCompact: true, autoCompactThreshold: 80, compactThreshold: 2 }),
      store,
    );
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    session.history = [
      { role: "user", content: "u1" },
      { role: "user", content: "u2" },
      { role: "user", content: "u3" },
      { role: "user", content: "u4" },
      { role: "user", content: "u5" },
      { role: "user", content: "u6" },
    ];
    provider.chat = vi.fn(async () => stopTurn());

    await session.ask("hello");

    expect(session.history).toEqual([
      {
        role: "system",
        content:
          "[Memoria previa compactada]: user: u1 | user: u2 | user: u3 | user: u4 | user: u5 | user: u6",
      },
      { role: "user", content: "hello" },
      { role: "assistant", content: "ok" },
    ]);
  });

  it("auto-compacts when a turn fails at the configured threshold", async () => {
    const session = new SessionManager(
      makeConfig({ autoCompact: true, autoCompactThreshold: 80, compactThreshold: 2 }),
      store,
    );
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    session.history = [
      { role: "user", content: "u1" },
      { role: "user", content: "u2" },
      { role: "user", content: "u3" },
      { role: "user", content: "u4" },
      { role: "user", content: "u5" },
      { role: "user", content: "u6" },
    ];
    vi.spyOn(provider, "resetContextUsage");
    provider.chat = vi.fn().mockRejectedValue(new Error("gateway exploded"));

    await expect(session.ask("hello")).rejects.toThrow("gateway exploded");

    expect(
      session.history.some(
        (message) =>
          message.role === "system" && message.content.startsWith("[Memoria previa compactada]"),
      ),
    ).toBe(true);
    expect(provider.resetContextUsage).toHaveBeenCalled();
  });

  it("does not auto-compact below the configured threshold", async () => {
    const session = new SessionManager(
      makeConfig({ autoCompact: true, autoCompactThreshold: 95, compactThreshold: 2 }),
      store,
    );
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    session.history = [
      { role: "user", content: "u1" },
      { role: "user", content: "u2" },
      { role: "user", content: "u3" },
      { role: "user", content: "u4" },
    ];
    provider.chat = vi.fn(async () => stopTurn());

    await session.ask("hello");

    expect(session.history).toHaveLength(6);
  });
});

describe("SessionManager agent definition", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    store = makeStore();
  });

  const makeSession = (overrides: Record<string, unknown> = {}) => {
    const session = new SessionManager(makeConfig({ autoCompact: false, ...overrides }), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("injects the agent persona as the first system message", async () => {
    const session = makeSession();
    session.agent = {
      id: "reviewer",
      name: "Reviewer",
      personality: "Only review code.",
    };
    session.agentId = "reviewer";
    session["applySystemPrompt"]();
    provider.chat = vi.fn(async () => stopTurn("ok"));

    await session.ask("hi");

    expect(session.history[0]).toMatchObject({ role: "system" });
    expect(session.history[0].content).toContain("Only review code.");
  });

  it("tightens approval using the agent policy", async () => {
    const session = makeSession({ tools: { approval: "auto" } });
    session.agent = {
      id: "safe",
      name: "Safe",
      personality: "x",
      approval: "deny",
    };

    await expect(
      session["approve"]({ tool: "shell", kind: "exec", subject: "rm -rf /" }),
    ).resolves.toBe("deny");
  });

  it("allows reads without prompting in every mode", async () => {
    const session = makeSession({ tools: { approval: "deny" } });

    await expect(
      session["approve"]({ tool: "readFile", kind: "read", subject: "/x" }),
    ).resolves.toBe("allow");
  });

  it("allows exec in auto mode without prompting", async () => {
    const session = makeSession({ tools: { approval: "auto" } });

    await expect(
      session["approve"]({
        tool: "shell",
        kind: "exec",
        subject: "git push origin main",
      }),
    ).resolves.toBe("allow");
  });

  it("remembers an 'always' answer for the session", async () => {
    const session = makeSession({ tools: { approval: "ask" } });
    const handler = vi.fn(async () => "always" as const);
    session.approveWith(handler);
    const request = {
      tool: "writeFile",
      kind: "write" as const,
      subject: "/x/file.txt",
    };

    await expect(session["approve"](request)).resolves.toBe("allow");
    await expect(session["approve"](request)).resolves.toBe("allow");

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("denies a write in ask mode when the handler says no", async () => {
    const session = makeSession({ tools: { approval: "ask" } });
    session.approveWith(vi.fn(async () => "deny" as const));

    await expect(
      session["approve"]({ tool: "writeFile", kind: "write", subject: "/x" }),
    ).resolves.toBe("deny");
  });

  it("denies writes in ask mode when no approval handler is installed", async () => {
    const session = makeSession({ tools: { approval: "ask" } });

    await expect(
      session["approve"]({ tool: "writeFile", kind: "write", subject: "/x" }),
    ).resolves.toBe("deny");
  });

  it("lowers maxIterations to the agent cap", async () => {
    const session = makeSession({ tools: { maxIterations: 8 } });
    session.agent = {
      id: "quick",
      name: "Quick",
      personality: "x",
      maxIterations: 2,
    };
    session.tools.register({
      name: "loop",
      description: "loop",
      parameters: { type: "object" },
      execute: vi.fn(async () => ({ output: "again" })),
    });
    provider.chat = vi.fn(async () => ({
      turn: {
        text: "",
        toolCalls: [{ id: "c", name: "loop", args: {} }],
        finishReason: "toolCalls" as const,
      },
    }));

    await session.ask("spin");

    // Agent cap stops the tool loop, then one tool-free call closes the turn.
    expect(provider.chat).toHaveBeenCalledTimes(3);
  });

  it("reports the active agent in status", () => {
    const session = makeSession();
    session.agentId = "reviewer";

    expect(session.status().agent).toBe("reviewer");
  });

  it("switches agent tools when changing agent", async () => {
    const session = makeSession();
    session["agentsLoaded"] = true;
    session.agentRegistry.register({
      id: "reader",
      name: "Reader",
      personality: "read only",
      tools: ["readFile"],
    });

    const changed = await session.setAgent("reader");

    expect(changed).toBe(true);
    expect(session.status().agent).toBe("reader");
    expect(session.tools.list().map((tool) => tool.name)).toEqual(["readFile"]);
  });

  it("switches the effective provider and model when changing agent", async () => {
    const session = makeSession({
      providers: { openai: { url: "https://api.example.com", apikey: "key" } },
    });
    const created: Array<{ provider: string; model: string }> = [];
    session["createProvider"] = ((name: string, _config: unknown, model: string) => {
      created.push({ provider: name, model });
      const fake = new OpenAiProvider("https://api.example.com", "key", model);
      fake.initialize = vi.fn(async () => {});
      fake.setModel = vi.fn(() => true);
      fake.getModel = () => model;
      return fake;
    }) as unknown as (typeof session)["createProvider"];
    session["agentsLoaded"] = true;
    session.agentRegistry.register({
      id: "coder",
      name: "Coder",
      personality: "code",
      model: "cheap-model",
    });

    const changed = await session.setAgent("coder");

    expect(changed).toBe(true);
    expect(created).toEqual([{ provider: "openai", model: "cheap-model" }]);
    expect(session.status()).toMatchObject({
      agent: "coder",
      provider: "openai",
      model: "cheap-model",
    });
  });

  it("falls back to the current model when the agent has no override", async () => {
    const session = makeSession({
      providers: { openai: { url: "https://api.example.com", apikey: "key" } },
    });
    const created: Array<{ provider: string; model: string }> = [];
    session["createProvider"] = ((name: string, _config: unknown, model: string) => {
      created.push({ provider: name, model });
      const fake = new OpenAiProvider("https://api.example.com", "key", model);
      fake.initialize = vi.fn(async () => {});
      fake.setModel = vi.fn(() => true);
      fake.getModel = () => model;
      return fake;
    }) as unknown as (typeof session)["createProvider"];
    session["agentsLoaded"] = true;
    session.agentRegistry.register({
      id: "plain",
      name: "Plain",
      personality: "x",
    });

    const changed = await session.setAgent("plain");

    expect(changed).toBe(true);
    expect(created).toEqual([]);
    expect(session.status().model).toBe("model");
  });

  it("keeps compacted memory when applying a new persona", async () => {
    const session = makeSession();
    session.history = [{ role: "system", content: "compacted memory" }];
    session.agent = {
      id: "reviewer",
      name: "Reviewer",
      personality: "new persona",
    };

    session["applySystemPrompt"](true);

    expect(session.history[0].content).toContain("new persona");
    expect(session.history).toHaveLength(1);
  });
});

describe("SessionManager stored sessions", () => {
  const record = (id: string, content = "hello") => ({
    id,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-02T00:00:00.000Z",
    provider: "openai",
    model: "model",
    history: [
      { role: "system" as const, content: "persona" },
      { role: "user" as const, content },
    ],
  });

  const makeSession = (records: ReturnType<typeof record>[]) => {
    const store = makeStore();
    store.list = vi.fn(() => records) as unknown as SessionStore["list"];
    const session = new SessionManager(makeConfig(), store);
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("summarizes stored sessions with a title and message count", () => {
    const session = makeSession([record("session-1", "hello world")]);

    expect(session.listSessions()).toEqual([
      {
        id: "session-1",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-02T00:00:00.000Z",
        provider: "openai",
        model: "model",
        agentId: undefined,
        messageCount: 2,
        title: "hello world",
      },
    ]);
  });

  it("resolves a session by list index", () => {
    const session = makeSession([record("session-1"), record("session-2")]);

    expect(session.resolveSession("2")).toBe("session-2");
  });

  it("resolves a session by unique id prefix", () => {
    const session = makeSession([record("session-aaa"), record("session-bbb")]);

    expect(session.resolveSession("session-b")).toBe("session-bbb");
  });

  it("rejects ambiguous prefixes and unknown sessions", () => {
    const session = makeSession([record("session-aaa"), record("session-aab")]);

    expect(session.resolveSession("session-aa")).toBeUndefined();
    expect(session.resolveSession("missing")).toBeUndefined();
  });
});

describe("SessionManager agent loop", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    store = makeStore();
  });

  const makeSession = (overrides: Record<string, unknown> = {}) => {
    const session = new SessionManager(makeConfig({ autoCompact: false, ...overrides }), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("does not spend a request when the turn is already aborted", async () => {
    const session = makeSession();
    const chat = vi.fn(async () => stopTurn("done"));
    provider.chat = chat;

    const controller = new AbortController();
    const reason = new Error("spawn cancelled");
    controller.abort(reason);

    await expect(session.ask("hi", undefined, { signal: controller.signal })).rejects.toBe(reason);

    // Neither the model nor a tool was asked, and the prompt never entered the
    // history of a session whose turn was over before it began.
    expect(chat).not.toHaveBeenCalled();
    expect(session.history).toEqual([]);
  });

  it("stops between two iterations when the tool aborts the turn", async () => {
    // The iteration that returns the tool call is not empty, so nothing but the
    // abort guard at the top of the loop stands between the tool result and a
    // second request: a cancelled turn must not spend one.
    const session = makeSession();
    const controller = new AbortController();
    const reason = new Error("spawn cancelled");

    session.tools.register({
      name: "abort",
      description: "Aborts the turn",
      parameters: { type: "object" },
      execute: async () => {
        controller.abort(reason);
        return { output: "aborted" };
      },
    });

    const chat = vi.fn().mockResolvedValueOnce({
      turn: {
        text: "",
        toolCalls: [{ id: "call_1", name: "abort", args: {} }],
        finishReason: "toolCalls",
      },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });
    provider.chat = chat;

    await expect(session.ask("run abort", undefined, { signal: controller.signal })).rejects.toBe(
      reason,
    );

    expect(chat).toHaveBeenCalledTimes(1);
    // The tool ran and its result was fed back; what never happened is the
    // second request and the final answer that would have closed the turn.
    expect(session.conversation()).toEqual([{ role: "user", content: "run abort" }]);
  });

  it("persists the partial turn when the provider fails on a later iteration", async () => {
    const session = makeSession();
    const reason = new Error("provider exploded");

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute: async () => ({ output: "tool output" }),
    });
    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_1", name: "echo", args: {} }],
          finishReason: "toolCalls",
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })
      .mockRejectedValueOnce(reason);

    await expect(session.ask("run echo")).rejects.toBe(reason);

    const saved = vi.mocked(store.save).mock.calls.at(-1)?.[0];
    expect(saved?.history).toEqual([
      { role: "user", content: "run echo" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "echo", args: {} }],
      },
      { role: "tool", toolCallId: "call_1", content: "tool output" },
      { role: "system", content: "[turn failed] provider exploded" },
    ]);
    expect(saved?.lastOutcome).toMatchObject({
      status: "incomplete",
      pending: ["provider exploded"],
    });
  });

  it("persists an aborted tool result and the failure event", async () => {
    const session = makeSession();
    const controller = new AbortController();
    const reason = new Error("Turn interrupted by SIGINT");

    session.tools.register({
      name: "abort",
      description: "Aborts the tool call",
      parameters: { type: "object" },
      execute: async () => {
        controller.abort(reason);
        throw reason;
      },
    });
    provider.chat = vi.fn().mockResolvedValueOnce({
      turn: {
        text: "",
        toolCalls: [{ id: "call_1", name: "abort", args: {} }],
        finishReason: "toolCalls",
      },
    });

    await expect(session.ask("run abort", undefined, { signal: controller.signal })).rejects.toBe(
      reason,
    );

    const saved = vi.mocked(store.save).mock.calls.at(-1)?.[0];
    expect(saved?.history).toEqual([
      { role: "user", content: "run abort" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "abort", args: {} }],
      },
      { role: "tool", toolCallId: "call_1", content: "[tool error] Turn interrupted by SIGINT" },
      {
        role: "user",
        content:
          "The following tools failed; retry them or explain precisely what could not be done: abort",
        unprompted: true,
      },
      { role: "system", content: "[turn failed] Turn interrupted by SIGINT" },
    ]);
  });

  it("does not retry an empty turn that was aborted", async () => {
    // An abort can cut the stream right before the first token, which looks
    // exactly like the gateway coming back empty. Retrying that spends a second
    // request on a turn the user already cancelled; the signal is what tells the
    // two apart.
    const session = makeSession();
    const controller = new AbortController();
    const reason = new Error("spawn cancelled");

    const chat = vi.fn(async () => {
      // The model answers nothing because the request was cancelled mid-stream.
      controller.abort(reason);
      return stopTurn("");
    });
    provider.chat = chat;

    const response = await session.ask("hi", undefined, { signal: controller.signal });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(response.text).toBe("Stopped: the model returned an empty response");
  });

  it("hands the turn signal to the tools it runs", async () => {
    // A long-running tool (shell and friends) kills its work by listening to
    // this signal: without it the cancel reaches the model but never the command
    // the model asked for.
    const session = makeSession();
    const controller = new AbortController();
    let seen: AbortSignal | undefined;

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute: async (ctx) => {
        seen = ctx.signal;
        return { output: "ok" };
      },
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_1", name: "echo", args: {} }],
          finishReason: "toolCalls",
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    await session.ask("run echo", undefined, { signal: controller.signal });

    expect(seen).toBe(controller.signal);
  });

  it("does not hand the turn signal to the tool without a cancel", async () => {
    // A turn with no signal still runs its tools: the guard is on the abort, not
    // on the presence of a signal.
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "ok" }));
    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute,
    });
    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_1", name: "echo", args: {} }],
          finishReason: "toolCalls",
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    const response = await session.ask("run echo");

    expect(execute).toHaveBeenCalledTimes(1);
    expect(response.text).toBe("done");
  });

  it("runs tool calls sequentially and feeds results back to the model", async () => {
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "tool output" }));

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_1", name: "echo", args: { value: "hi" } }],
          finishReason: "toolCalls",
        },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })
      .mockResolvedValueOnce(
        stopTurn("done", {
          promptTokens: 5,
          completionTokens: 2,
          totalTokens: 7,
        }),
      );

    const response = await session.ask("run echo");

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: session.sessionId }),
      { value: "hi" },
    );
    expect(provider.chat).toHaveBeenCalledTimes(2);
    expect(response.text).toBe("done");
    expect(response.usage).toEqual({
      promptTokens: 15,
      completionTokens: 7,
      totalTokens: 22,
    });
    expect(session.history).toEqual([
      { role: "user", content: "run echo" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "echo", args: { value: "hi" } }],
      },
      { role: "tool", toolCallId: "call_1", content: "tool output" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("returns an error result when approval denies the command", async () => {
    const session = makeSession({ tools: { approval: "deny" } });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [
            {
              id: "call_1",
              name: "shell",
              args: { command: "rm -rf /" },
            },
          ],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("blocked"));

    await session.ask("delete everything");

    expect(session.history).toContainEqual({
      role: "tool",
      toolCallId: "call_1",
      content: "[tool error] Command refused by policy: rm -rf /",
    });
  });

  it("emits one tool message per call, in order, padding unparsable calls", async () => {
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "ok" }));

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [
            { id: "call_1", name: "echo", args: { value: "hi" } },
            {
              id: "call_2",
              name: "echo",
              args: undefined,
              parseError: "Tool arguments are not valid JSON",
            },
          ],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    await session.ask("run two");

    expect(execute).toHaveBeenCalledTimes(1);
    expect(session.history).toEqual([
      { role: "user", content: "run two" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_1", name: "echo", args: { value: "hi" } },
          {
            id: "call_2",
            name: "echo",
            args: undefined,
            parseError: "Tool arguments are not valid JSON",
          },
        ],
      },
      { role: "tool", toolCallId: "call_1", content: "ok" },
      {
        role: "tool",
        toolCallId: "call_2",
        content: "[tool error] Tool arguments are not valid JSON",
      },
      {
        role: "user",
        content: expect.stringContaining("The following tools failed; retry them"),
        unprompted: true,
      },
      { role: "assistant", content: "done" },
    ]);
  });

  it("stops after maxIterations when the model keeps calling tools", async () => {
    const session = makeSession({ tools: { maxIterations: 2 } });
    const execute = vi.fn(async () => ({ output: "again" }));

    session.tools.register({
      name: "loop",
      description: "Always callable",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi.fn(async () => ({
      turn: {
        text: "",
        toolCalls: [{ id: "call_1", name: "loop", args: {} }],
        finishReason: "toolCalls" as const,
      },
    }));

    const response = await session.ask("spin");

    // Two tool iterations, then the single closing call with tools disabled.
    expect(provider.chat).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(response.text).toContain("Stopped: maximum tool iterations reached");
    expect(response.text).toContain("finish the turn within tools.maxIterations");
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        lastOutcome: expect.objectContaining({ status: "incomplete" }),
      }),
    );
  });

  it("uses the tool-free closing call as the answer at the iteration cap", async () => {
    const session = makeSession({ tools: { maxIterations: 1 } });
    const execute = vi.fn(async () => ({ output: "file written" }));

    session.tools.register({
      name: "writeFile",
      description: "Writes a file",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "now writing the file",
          toolCalls: [{ id: "call_1", name: "writeFile", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    const response = await session.ask("write it");

    expect(provider.chat).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(response.text).toBe("done");
    expect(response.outcome?.status).toBe("incomplete");
  });

  it("falls back to synthetic text when the closing call is empty", async () => {
    const session = makeSession({ tools: { maxIterations: 1 } });
    const execute = vi.fn(async () => ({ output: "file written" }));

    session.tools.register({
      name: "writeFile",
      description: "Writes a file",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "now writing the file",
          toolCalls: [{ id: "call_1", name: "writeFile", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn(""));

    const response = await session.ask("write it");

    expect(response.text).toMatch(/^Stopped:/);
    expect(response.text).toContain("1 tool result was applied");
    expect(response.outcome?.status).toBe("incomplete");
  });

  it("does not execute a tool call whose arguments were truncated", async () => {
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "should not run" }));

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [
            {
              id: "call_1",
              name: "echo",
              args: {},
              rawArgs: '{"value":"unfinished',
            },
          ],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    await session.ask("run");

    expect(execute).not.toHaveBeenCalled();
    expect(session.history).toContainEqual({
      role: "tool",
      toolCallId: "call_1",
      content: "[tool error] Tool arguments are not valid JSON or truncated",
    });
  });

  it("continues a truncated turn once with tools disabled", async () => {
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "should not run" }));

    session.tools.register({
      name: "echo",
      description: "Echo a value",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "partial answer",
          toolCalls: [
            {
              id: "call_1",
              name: "echo",
              args: {},
              rawArgs: '{"value":"ha',
            },
          ],
          finishReason: "length",
        },
      })
      .mockResolvedValueOnce(stopTurn("finished with a smaller scope"));

    const response = await session.ask("go");

    const chat = vi.mocked(provider.chat);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[1][1]?.tools).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    expect(response.text).toBe("finished with a smaller scope");
    expect(response.outcome?.pending).toContain("finish the answer within the output budget");
    expect(session.history).toContainEqual({
      role: "user",
      content: expect.stringContaining("stopped before it could finish"),
      unprompted: true,
    });
    expect(
      session.history.filter((message) => message.role === "assistant").map((m) => m.content),
    ).toEqual(["finished with a smaller scope"]);
  });
});

describe("SessionManager turn outcome", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    store = makeStore();
  });

  const makeSession = () => {
    const session = new SessionManager(makeConfig({ autoCompact: false }), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("reports a completed turn with nothing pending", async () => {
    const session = makeSession();

    provider.chat = vi.fn().mockResolvedValueOnce(stopTurn("all good"));

    const response = await session.ask("go");

    expect(response.outcome).toEqual({ status: "completed", pending: [] });
  });

  it("retries a failed tool once and closes cleanly when the model recovers", async () => {
    const session = makeSession();
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ output: "boom", isError: true })
      .mockResolvedValueOnce({ output: "fixed" });
    session.tools.register({
      name: "broken",
      description: "Fails once",
      parameters: { type: "object" },
      execute,
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_1", name: "broken", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_2", name: "broken", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("recovered"));

    const response = await session.ask("go");

    expect(execute).toHaveBeenCalledTimes(2);
    expect(session.history).toContainEqual({
      role: "user",
      content: expect.stringContaining("The following tools failed; retry them"),
      unprompted: true,
    });
    expect(response.text).toBe("recovered");
    expect(response.outcome).toEqual({ status: "completed", pending: [] });
  });

  it("reports a tool error instead of optimistic text when the retry also fails", async () => {
    const session = makeSession();
    const execute = vi.fn(async () => ({ output: "boom", isError: true }));
    session.tools.register({
      name: "broken",
      description: "Always fails",
      parameters: { type: "object" },
      execute,
    });

    const toolTurn = {
      turn: {
        text: "",
        toolCalls: [{ id: "call_1", name: "broken", args: {} }],
        finishReason: "toolCalls" as const,
      },
    };
    provider.chat = vi
      .fn()
      .mockResolvedValueOnce(toolTurn)
      .mockResolvedValueOnce(toolTurn)
      .mockResolvedValueOnce(stopTurn("everything is done"));

    const response = await session.ask("go");

    expect(execute).toHaveBeenCalledTimes(2);
    expect(response.text).not.toContain("everything is done");
    expect(response.text).toContain("broken");
    expect(response.outcome?.status).toBe("toolError");
    expect(response.outcome?.pending).toEqual(["broken"]);
  });

  it("retries an empty answer instead of closing the turn with it", async () => {
    const session = makeSession();

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce(stopTurn(""))
      .mockResolvedValueOnce(stopTurn("finally"));

    const response = await session.ask("go");

    expect(provider.chat).toHaveBeenCalledTimes(2);
    expect(response.text).toBe("finally");
    // The empty attempt is not persisted: only "go" and the real answer remain.
    const assistant = session.history.filter((message) => message.role === "assistant");
    expect(assistant.map((message) => message.content)).toEqual(["finally"]);
  });

  it("fails the turn when the model stays empty, without persisting the empty message", async () => {
    const session = makeSession();

    provider.chat = vi.fn(async () => stopTurn(""));

    const response = await session.ask("go");

    // The loop retries the empty answer up to maxIterations (8 by default).
    expect(provider.chat.mock.calls.length).toBeGreaterThan(1);
    expect(response.text).toContain("empty response");
    expect(response.outcome?.status).toBe("incomplete");
    expect(response.outcome?.pending).toContain("get a non-empty answer from the model");
    // No assistant message with empty content reached the history.
    expect(session.history.some((message) => message.role === "assistant")).toBe(false);
  });

  it("reports an incomplete turn when the iteration cap is reached", async () => {
    const session = makeSession();

    // The model keeps asking for a tool the registry does not know, so the loop
    // never reaches an answer and hits maxIterations.
    provider.chat = vi.fn().mockResolvedValue({
      turn: {
        text: "",
        toolCalls: [{ id: "call_1", name: "missing", args: {} }],
        finishReason: "toolCalls",
      },
    });

    const response = await session.ask("go");

    expect(response.outcome?.status).toBe("incomplete");
    expect(response.outcome?.pending).toContain("finish the turn within tools.maxIterations");
    expect(response.outcome?.next).toContain("maxIterations");
  });
});

describe("SessionManager turn events", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    store = makeStore();
  });

  const makeSession = () => {
    const session = new SessionManager(makeConfig({ autoCompact: false }), store);
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("forwards tool output tagged with the originating call", async () => {
    const session = makeSession();
    session.tools.register({
      name: "stream",
      description: "Stream output",
      parameters: { type: "object" },
      execute: async (ctx) => {
        ctx.onOutput?.("live chunk");
        return { output: "final output" };
      },
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_9", name: "stream", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    const events: ChatEvent[] = [];
    await session.ask("go", (event) => {
      events.push(event);
    });

    const outputs = events.filter((event) => event.type === "toolOutput");
    expect(outputs).toEqual([
      { type: "toolOutput", id: "call_9", name: "stream", chunk: "live chunk" },
    ]);
  });

  it("runs the turn unchanged when no listener is passed", async () => {
    const session = makeSession();
    session.tools.register({
      name: "stream",
      description: "Stream output",
      parameters: { type: "object" },
      execute: async (ctx) => {
        ctx.onOutput?.("ignored");
        return { output: "final output" };
      },
    });

    provider.chat = vi
      .fn()
      .mockResolvedValueOnce({
        turn: {
          text: "",
          toolCalls: [{ id: "call_9", name: "stream", args: {} }],
          finishReason: "toolCalls",
        },
      })
      .mockResolvedValueOnce(stopTurn("done"));

    const response = await session.ask("go");

    expect(response.text).toBe("done");
  });
});

describe("SessionManager spawn history", () => {
  let provider: OpenAiProvider;
  let store: SessionStore;
  let saved: Record<string, unknown>[];

  beforeEach(() => {
    provider = new OpenAiProvider("https://api.example.com", "key", "model");
    saved = [];
    store = {
      save: vi.fn((record: Record<string, unknown>) => saved.push(record)),
      load: vi.fn(() => null),
      list: vi.fn(() => []),
    } as unknown as SessionStore;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeSession = () => {
    const session = new SessionManager(
      makeConfig({
        autoCompact: false,
        defaultProvider: "openai",
        model: "model",
        providers: { openai: { url: "https://api.example.com", apikey: "key" } },
      }),
      store,
    );
    session.provider = provider;
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  const stubProvider = (text = "child answer") => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getModel").mockImplementation(function (
      this: OpenAiProvider,
    ) {
      return (this as unknown as { model?: string }).model ?? "model";
    });
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockResolvedValue(stopTurn(text));
  };

  it("persists the launched child with its final status", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    const last = saved.at(-1);
    const spawns = last?.spawns as Array<Record<string, unknown>>;
    const stored = spawns.find((entry) => entry.spawnId === handle.spawnId);

    expect(stored).toMatchObject({ agentId: "coder", status: "done" });
    expect(stored?.finishedAt).toBeDefined();
  });

  it("stores a failed child with its error", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockRejectedValue(new Error("provider down"));
    const session = makeSession();

    const handle = session.spawn("coder", "boom");
    await session.waitSpawn(handle.spawnId);

    const spawns = saved.at(-1)?.spawns as Array<Record<string, unknown>>;
    const stored = spawns.find((entry) => entry.spawnId === handle.spawnId);

    expect(stored).toMatchObject({ status: "error" });
    expect(String(stored?.error)).toContain("provider down");
  });

  it("omits the field entirely when nothing was spawned", () => {
    const session = makeSession();
    session.save();

    expect(saved.at(-1)?.spawns).toBeUndefined();
  });
});

describe("SessionManager spawn", () => {
  const spawnConfig = {
    autoCompact: false,
    defaultProvider: "openai",
    model: "model",
    providers: { openai: { url: "https://api.example.com", apikey: "key" } },
  };

  // Stubs the provider the child builds through createProvider, avoiding any
  // real network call. Returns a spy so callers can assert on the chat prompt.
  const stubProvider = (text = "child answer") => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getModel").mockImplementation(function (
      this: OpenAiProvider,
    ) {
      return (this as unknown as { model?: string }).model ?? "model";
    });
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    const chat = vi.spyOn(OpenAiProvider.prototype, "chat").mockResolvedValue(stopTurn(text));
    return chat;
  };

  // The store keeps no copy of what it is handed: the mock receives the very
  // record the manager keeps mutating (history is the same array), so a
  // snapshot taken after the fact reads a newer state. Cloning on every call is
  // what "exactly as SessionStore would write it" means here: a JSON round trip
  // plus the version the store stamps, because a record without it would be
  // migrated as v1 on the next load.
  const recordingStore = (saved: unknown[]) => {
    const store = makeStore();
    store.save = vi.fn((record: unknown) => {
      saved.push(JSON.parse(JSON.stringify({ ...(record as object), version: 4 })));
    }) as unknown as SessionStore["save"];
    return store;
  };

  const makeSession = (overrides: Record<string, unknown> = {}, saved: unknown[] = []) => {
    const session = new SessionManager(
      makeConfig({ ...spawnConfig, ...overrides }),
      recordingStore(saved),
    );
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  // Child results reach the parent when it starts its next turn, so every
  // case that inspects the parent history has to run one. The parent answers
  // on its own stub: the child provider stub is not always installed (a child
  // that fails during initialize never reaches chat).
  const parentTurn = async (session: ReturnType<typeof makeSession>, prompt = "next turn") => {
    session.provider!.chat = vi.fn(async () => stopTurn("parent ok"));
    await session.ask(prompt);
  };

  // The parent system messages that carry a child result.
  const deliveredFor = (session: ReturnType<typeof makeSession>, spawnId: string): string[] =>
    session.history
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .filter((content) => content.includes(`[spawn ${spawnId} `));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("spawns an isolated child session and collects its result", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing", {
      context: "parent context",
    });

    expect(handle).toMatchObject({ agentId: "coder", status: "running" });

    const settled = await session.waitSpawn(handle.spawnId);

    expect(settled).toMatchObject({ status: "done", result: "child answer" });
    expect(session.listSpawns()).toHaveLength(1);
    expect(session.pollSpawn(handle.spawnId)?.status).toBe("done");
  });

  it("prepends the delegated context to the child prompt", async () => {
    const chat = stubProvider("ok");
    const session = makeSession();

    const handle = session.spawn("coder", "the task", { context: "shared ctx" });
    await session.waitSpawn(handle.spawnId);

    const history = chat.mock.calls.at(-1)?.[0] ?? [];
    expect(history).toContainEqual({
      role: "user",
      content: "shared ctx\n\nthe task",
    });
  });

  it("injects the truncated child result into the parent history", async () => {
    stubProvider("child answer");
    const session = makeSession({ sessions: { childResultMaxChars: 5 } });

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await parentTurn(session);

    const [injected] = deliveredFor(session, handle.spawnId);
    expect(injected).toContain("child");
    expect(injected).toContain("…");
  });

  it("injects a system message with error status when the child fails", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockRejectedValue(new Error("provider down"));
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await parentTurn(session);

    expect(deliveredFor(session, handle.spawnId)).toContainEqual(
      expect.stringContaining(`[spawn ${handle.spawnId} · coder · error]`),
    );
  });

  it("keeps the tool calls and partial history of a timed out child", async () => {
    stubProvider("ignored");
    const chat = vi.mocked(OpenAiProvider.prototype.chat);
    chat.mockReset();
    let calls = 0;
    chat.mockImplementation(async (_history, options) => {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (!options?.tools?.length) return stopTurn("textGeneration");
      if (calls < 2) {
        calls += 1;
        const id = `call_${calls}`;
        options?.onEvent?.({ type: "toolCallEnd", id, name: "listDir" });
        return {
          turn: {
            text: "",
            toolCalls: [{ id, name: "listDir", args: { path: "." } }],
            finishReason: "toolCalls" as const,
          },
        };
      }

      return new Promise((_, reject) =>
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason)),
      );
    });

    const workspace = mkdtempSync(join(tmpdir(), "harness-child-log-"));
    const saved: unknown[] = [];
    const session = makeSession(
      {
        sessions: { childTimeoutMs: 120 },
        tools: { workspace, approval: "auto" },
      },
      saved,
    );

    const handle = session.spawn("coder", "do the thing");
    const settled = await session.waitSpawn(handle.spawnId);

    expect(settled?.status).toBe("timedOut");
    expect(settled?.logPath).toBeTruthy();
    expect(settled?.error).toContain(settled!.logPath!);
    expect(settled?.error).toContain("listDir");
    const log = readFileSync(settled!.logPath!, "utf8");
    expect(log).toContain("call_1");
    expect(log).toContain("call_2");
    expect(log).toContain("listDir");

    const childRecord = [...saved]
      .reverse()
      .find(
        (record) =>
          (record as { parentId?: string }).parentId === session.sessionId &&
          Array.isArray((record as { history?: unknown[] }).history),
      ) as { history: Array<{ role: string }> } | undefined;
    expect(childRecord?.history.some((message) => message.role === "tool")).toBe(true);

    const parentRecord = [...saved]
      .reverse()
      .find((record) => (record as { id?: string }).id === session.sessionId);
    const resumed = makeSession({}, saved);
    resumed.store.load = vi.fn(() =>
      JSON.parse(JSON.stringify(parentRecord)),
    ) as unknown as typeof resumed.store.load;
    await expect(resumed.load(session.sessionId)).resolves.toBe(true);
    expect(resumed.childHistory()[0].logPath).toBe(settled?.logPath);
    expect(existsSync(resumed.childHistory()[0].logPath!)).toBe(true);

    await parentTurn(session);
    const [injected] = deliveredFor(session, handle.spawnId);
    expect(injected).toContain(`[spawn ${handle.spawnId} · coder · timedOut]`);
    expect(injected).toContain(settled!.logPath!);

    rmSync(workspace, { recursive: true, force: true });
  });

  // The final message of a child is the answer to the parent: it is the only
  // thing that crosses the session boundary. These cases pin the contract so
  // it cannot regress into a blank system message.
  it("injects the child text as the answer to the parent", async () => {
    stubProvider("the child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await parentTurn(session);

    expect(deliveredFor(session, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nthe child answer`,
    ]);
  });

  it("carries the child's incomplete outcome into the handle and delivery", async () => {
    stubProvider("ignored");
    const chat = vi.mocked(OpenAiProvider.prototype.chat);
    chat.mockReset();
    // The child's own classifier may call chat before the turn: answer the
    // tool-enabled request with a tool call and every other one with the close.
    chat.mockImplementation(async (_history, options) =>
      options?.tools?.length
        ? {
            turn: {
              text: "",
              toolCalls: [{ id: "call_1", name: "listDir", args: { path: "." } }],
              finishReason: "toolCalls" as const,
            },
          }
        : stopTurn("listed the workspace"),
    );
    const saved: unknown[] = [];
    const session = makeSession({ tools: { maxIterations: 1, approval: "auto" } }, saved);

    const handle = session.spawn("coder", "inspect the workspace");
    const settled = await session.waitSpawn(handle.spawnId);

    expect(settled?.status).toBe("done");
    expect(settled?.outcome?.status).toBe("incomplete");
    expect(settled?.outcome?.pending).toContain("finish the turn within tools.maxIterations");

    // Same JSON round trip SessionStore performs on disk.
    const persisted = JSON.parse(
      JSON.stringify(
        [...saved].reverse().find((record) => (record as { id?: string }).id === session.sessionId),
      ),
    );
    const resumed = makeSession({}, saved);
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;
    await expect(resumed.load(session.sessionId)).resolves.toBe(true);
    expect(resumed.childHistory()[0].outcome?.status).toBe("incomplete");

    await parentTurn(session);
    const [injected] = deliveredFor(session, handle.spawnId);

    expect(injected).toContain("Outcome: incomplete.");
    expect(injected).toContain("finish the turn within tools.maxIterations");
  });

  it("marks a child that answered nothing instead of injecting a blank line", async () => {
    stubProvider("");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await parentTurn(session);

    // A child with an empty answer is now a failed turn, not a "done" with no
    // output: the parent is told the child returned nothing to report.
    expect(deliveredFor(session, handle.spawnId)).toEqual([
      [
        `[spawn ${handle.spawnId} · coder · done]`,
        "Outcome: incomplete.",
        "Pending: get a non-empty answer from the model.",
        "Next: Retry the turn; if it persists, check the gateway quota and status.",
        "Stopped: the model returned an empty response",
      ].join("\n"),
    ]);
  });

  // The formatting is inspected directly for the error paths: launching a
  // child that fails would need a live provider, and the contract is the text
  // injected into the parent, not how the child died.
  const handleWith = (overrides: Partial<SpawnHandle> = {}): SpawnHandle => ({
    spawnId: "spawn-1",
    sessionId: "session-1",
    agentId: "coder",
    prompt: "do the thing",
    status: "done",
    startedAt: new Date(0).toISOString(),
    ...overrides,
  });

  const formatter = (session: ReturnType<typeof makeSession>) =>
    (
      session as unknown as {
        formatSpawnResult: (handle: SpawnHandle) => string;
      }
    ).formatSpawnResult.bind(session);

  it("prepends an incomplete outcome before the child report", () => {
    const session = makeSession();

    expect(
      formatter(session)(
        handleWith({
          result: "partial report",
          outcome: {
            status: "incomplete",
            pending: ["finish the turn within tools.maxIterations"],
            next: "Reply with a smaller scope.",
          },
        }),
      ),
    ).toBe(
      [
        "[spawn spawn-1 · coder · done]",
        "Outcome: incomplete.",
        "Pending: finish the turn within tools.maxIterations.",
        "Next: Reply with a smaller scope.",
        "partial report",
      ].join("\n"),
    );
  });

  it("marks a failed child with its error and no answer section", () => {
    const session = makeSession();

      // A failed child now closes its message with the retry hint: it is the only
      // thing the parent can act on after a failure.
    expect(formatter(session)(handleWith({ status: "error", error: "provider down" }))).toBe(
      [
      "[spawn spawn-1 · coder · error] provider down",
      "Puedes relanzarlo con /retry spawn-1: lo lanza el usuario, no lo lances tú. Para acotar el alcance, propón qué dejar fuera y pide ese retry.",
      ].join("\n"),
    );
  });

  it("falls back to unknown error when a failed child carries no message", () => {
    const session = makeSession();

    expect(formatter(session)(handleWith({ status: "error" }))).toBe(
      [
      "[spawn spawn-1 · coder · error] unknown error",
      "Puedes relanzarlo con /retry spawn-1: lo lanza el usuario, no lo lances tú. Para acotar el alcance, propón qué dejar fuera y pide ese retry.",
      ].join("\n"),
    );
  });

  it("caps the child answer to the configured budget", () => {
    const workspace = mkdtempSync(join(tmpdir(), "harness-cap-"));
    const session = makeSession({ sessions: { childResultMaxChars: 3 }, tools: { workspace } });
    const report = "abcdef";
    const path = join(workspace, ".racso-harness", "artifacts", session.sessionId, "spawn-1.md");
    const message = formatter(session)(handleWith({ result: report }));

    // Over the budget: the whole message, wrapper lines included, pinned exactly.
    expect(message).toBe(
      [
        "[spawn spawn-1 · coder · done]",
        `Resumen: ${summarize(report)}`,
        `Informe completo (${report.length} caracteres) en: ${path}`,
        `Ajustado a 3 de ${report.length} caracteres. Este mensaje es un recorte; el fichero es el informe íntegro.`,
        "Es obligatorio leer ese fichero antes de decidir; si no puedes leerlo, dilo y no supongas su contenido.",
        "---",
        "abc…",
      ].join("\n"),
    );
    // The whole report is on disk; the message only carries the cut.
    expect(readFileSync(path, "utf8")).toBe(report);
    rmSync(workspace, { recursive: true, force: true });
  });

  it("delivers spawn events to an external listener", async () => {
    stubProvider("child answer");
    const session = makeSession();
    const events: string[] = [];

    const unsubscribe = session.onSpawnEvent((event) => {
      events.push(`${event.type}:${event.handle.status}`);
    });

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    expect(events).toEqual(["started:running", "settled:done"]);
    unsubscribe();
  });

  it("stops delivering events after unsubscribe", async () => {
    stubProvider("child answer");
    const session = makeSession();
    const seen: string[] = [];

    const unsubscribe = session.onSpawnEvent((event) => {
      seen.push(event.type);
    });
    unsubscribe();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    expect(seen).toEqual([]);
  });

  it("keeps the parent system message when an external listener is present", async () => {
    stubProvider("child answer");
    const session = makeSession();

    // The external listener must be additive: it cannot replace the internal
    // subscription that injects the child result into the parent history.
    session.onSpawnEvent(() => {});

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await parentTurn(session);

    expect(deliveredFor(session, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
    ]);
  });

  it("survives a throwing listener without breaking the child", async () => {
    stubProvider("child answer");
    const session = makeSession();

    session.onSpawnEvent(() => {
      throw new Error("bad consumer");
    });

    const handle = session.spawn("coder", "do the thing");
    const settled = await session.waitSpawn(handle.spawnId);

    expect(settled).toMatchObject({ status: "done" });
  });

  it("rejects spawning when disabled by config", () => {
    const session = makeSession({ sessions: { spawnEnabled: false } });

    expect(() => session.spawn("coder", "x")).toThrow(/disabled/);
  });

  it("pins the shape the UI reads off every child", async () => {
    stubProvider("child answer");
    const session = makeSession();

    session.spawn("coder", "do the thing", { context: "ctx" });
    const [child] = session.listSpawns();

    // The progress strip needs the identity, the status and the two
    // timestamps; anything less and it cannot render a row. The context is on
// the handle too, because a retry inherits it from the original.
    expect(child).toEqual({
      spawnId: expect.stringMatching(/^spawn-/),
      sessionId: session.sessionId,
      agentId: "coder",
      prompt: "do the thing",
context: "ctx",
      status: "running",
      startedAt: expect.any(String),
      logPath: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(child!.startedAt))).toBe(false);
    // Both derived fields arrive with the settlement, never before it.
    expect(child!.summary).toBeUndefined();
    expect(child!.durationMs).toBeUndefined();

    session.cancelSpawn(child!.spawnId);
    await session.waitSpawn(child!.spawnId);
  });

  it("measures the duration and summarizes the answer once the child settles", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    const [child] = session.listSpawns();

    // Recomputed here from the two stamps, not read back from durationMs.
    const expected = Date.parse(child.finishedAt!) - Date.parse(child.startedAt);

    expect(child.status).toBe("done");
    expect(typeof child.durationMs).toBe("number");
    expect(child.durationMs).toBe(expected);
    expect(child.durationMs).toBeGreaterThanOrEqual(0);
    expect(child.durationMs).toBeLessThan(60_000);
    expect(child.summary).toBe("child answer");
  });

  it("measures the duration of a child that failed", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockRejectedValue(new Error("provider down"));
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    const [child] = session.listSpawns();

    const expected = Date.parse(child.finishedAt!) - Date.parse(child.startedAt);

    expect(child.status).toBe("error");
    expect(typeof child.durationMs).toBe("number");
    expect(child.durationMs).toBe(expected);
    expect(child.summary).toBe("provider down");
  });

  it("adds the result and the finish time once the child settles", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    expect(session.listSpawns()[0]).toMatchObject({
      status: "done",
      result: "child answer",
      finishedAt: expect.any(String),
    });
  });

  it("restores the summary and duration of a settled child on resume", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    // Same JSON round trip SessionStore performs on disk.
    const saved = vi.mocked(session.store.save).mock.calls.at(-1)?.[0];
    const persisted = JSON.parse(JSON.stringify(saved));
    const resumed = makeSession();
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;

    await expect(resumed.load("session-1")).resolves.toBe(true);

    const [child] = resumed.childHistory();
    const expected = Date.parse(child.finishedAt!) - Date.parse(child.startedAt);

    expect(child.spawnId).toBe(handle.spawnId);
    expect(child.summary).toBe("child answer");
    expect(child.durationMs).toBe(expected);
    expect(typeof child.durationMs).toBe("number");
  });

  it("leaves the summary and duration undefined for a record written before them", async () => {
    stubProvider();
    const session = makeSession();
    const legacy = handleWith({
      spawnId: "spawn-legacy",
      status: "done",
      finishedAt: new Date(1_000).toISOString(),
      result: "done before the fields existed",
    });

    session.store.load = vi.fn(() => ({
      id: "session-1",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      provider: "openai",
      model: "model",
      agentId: "default",
      history: [],
      spawns: [legacy],
    })) as unknown as typeof session.store.load;

    await expect(session.load("session-1")).resolves.toBe(true);

    // Absent, not NaN nor an empty string.
    expect(session.childHistory()[0].summary).toBeUndefined();
    expect(session.childHistory()[0].durationMs).toBeUndefined();
  });

  it("keeps the children of a resumed session as read-only history", async () => {
    stubProvider();
    const session = makeSession();
    const persisted = [
      handleWith({
        spawnId: "spawn-old",
        status: "done",
        finishedAt: new Date(1_000).toISOString(),
        result: "done before the restart",
      }),
      handleWith({
        spawnId: "spawn-older",
        status: "error",
        startedAt: new Date(-1_000).toISOString(),
        finishedAt: new Date(0).toISOString(),
        error: "provider down",
      }),
    ];

    session.store.load = vi.fn(() => ({
      id: "session-1",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      provider: "openai",
      model: "model",
      agentId: "default",
      history: [],
      spawns: persisted,
    })) as unknown as typeof session.store.load;

    await expect(session.load("session-1")).resolves.toBe(true);

    // The persisted transcript survives (launch order, final status) but the
    // live view stays empty: those children cannot be polled or cancelled.
    expect(session.childHistory()).toEqual(persisted);
    expect(session.listSpawns()).toEqual([]);
    expect(session.pollSpawn("spawn-old")).toBeUndefined();
  });

  it("hands out a copy of the child history, not its own array", async () => {
    stubProvider("child answer");
    const session = makeSession();

    session.spawn("coder", "do the thing");
    session.childHistory().pop();

    expect(session.childHistory()).toHaveLength(1);
  });

  // The CLI needs to know whether a delegate already came back before it
  // starts reason about the parent conversation, so the list of children whose
  // result has not reached a parent turn is part of the contract.
  it("reports a settled child until the parent runs the turn that delivers it", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    const pending = session.pendingSpawns();
    expect(pending.map((entry) => entry.spawnId)).toEqual([handle.spawnId]);
    expect(session.history.filter((message) => message.role === "system")).toEqual([]);

    await parentTurn(session);

    expect(session.pendingSpawns()).toEqual([]);
    const injected = session.history.filter(
      (message) =>
        message.role === "system" && message.content.includes(`[spawn ${handle.spawnId} `),
    );
    expect(injected).toEqual([
      {
        role: "system",
        content: `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
      },
    ]);
  });

  // A turn that throws after the flush (provider error, abort, tool exception)
  // never reaches the save at the end of ask(), so delivery has to persist by
  // itself or a restart would drop the child result already marked as read.
  it("persists the delivered child result even when the turn then fails", async () => {
    stubProvider("child answer");
    const records: Array<Record<string, unknown>> = [];
    const storeWithHistory = {
      save: vi.fn((record: Record<string, unknown>) =>
        records.push(JSON.parse(JSON.stringify(record))),
      ),
      load: vi.fn(() => null),
      list: vi.fn(() => []),
    } as unknown as SessionStore;
    const session = new SessionManager(
      makeConfig({ ...spawnConfig, autoCompact: false }),
      storeWithHistory,
    );
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    expect(session.pendingSpawns().map((entry) => entry.spawnId)).toEqual([handle.spawnId]);

    session.provider.chat = vi.fn(async () => {
      throw new Error("provider down");
    });
    await expect(session.ask("what did the child say?")).rejects.toThrow("provider down");

    // Read back from the persisted record, not the in-memory history.
    expect(session.pendingSpawns()).toEqual([]);
    const persisted = records.at(-1);
    const stored = (persisted?.history as Array<{ role: string; content: string }>).filter(
      (message) =>
        message.role === "system" && message.content.includes(`[spawn ${handle.spawnId} `),
    );
    expect(stored).toEqual([
      {
        role: "system",
        content: `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
      },
    ]);
  });

  it("delivers two settled children in settlement order", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(async (history) => {
      const prompt = history.at(-1)?.content ?? "";
      // The slow child settles after the fast one, so launch order and
      // settlement order differ and cannot pass by accident.
      if (prompt.includes("slow")) await new Promise((resolve) => setTimeout(resolve, 20));
      return stopTurn(prompt.includes("slow") ? "slow answer" : "fast answer");
    });
    const session = makeSession();

    const slow = session.spawn("coder", "slow task");
    const fast = session.spawn("coder", "fast task");
    await session.waitSpawn(fast.spawnId);
    await session.waitSpawn(slow.spawnId);

    expect(session.pendingSpawns().map((entry) => entry.result)).toEqual([
      "fast answer",
      "slow answer",
    ]);

    await parentTurn(session);

    expect(
      session.history
        .filter((message) => message.role === "system")
        .map((message) => message.content.match(/^\[spawn [^ ]+/)?.[0]),
    ).toEqual([`[spawn ${fast.spawnId}`, `[spawn ${slow.spawnId}`]);
    expect(session.pendingSpawns()).toEqual([]);
  });

  it("does not report a running child as pending", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    // Never resolves: the child stays running for the whole case.
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(() => new Promise(() => {}));
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");

    expect(session.pollSpawn(handle.spawnId)?.status).toBe("running");
    expect(session.pendingSpawns()).toEqual([]);
  });

  it("hands out a copy of the pending children, not its own array", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    session.pendingSpawns().length = 0;

    expect(session.pendingSpawns().map((entry) => entry.spawnId)).toEqual([handle.spawnId]);
  });

  // A settle without a parent turn leaves the result queued and the session
  // persisted. /resume used to drop that queue, losing the child in silence
  // while childHistory still listed it.
  it("queues a settled child that was never delivered when the session is resumed", async () => {
    stubProvider("child answer");
    const saved: unknown[] = [];
    const session = makeSession({}, saved);

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    const persisted = saved.at(-1) as Record<string, unknown>;

    const resumed = makeSession({}, saved);
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;
    await expect(resumed.load("session-1")).resolves.toBe(true);

    expect(resumed.pendingSpawns().map((entry) => entry.spawnId)).toEqual([handle.spawnId]);

    await parentTurn(resumed, "what did the child say?");

    expect(deliveredFor(resumed, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
    ]);
    expect(resumed.pendingSpawns()).toEqual([]);

    // Persist and resume once more: the result delivered above must not be
    // handed to the parent a second time.
    const resaved = saved.at(-1) as Record<string, unknown>;
    const third = makeSession();
    third.store.load = vi.fn(() => resaved) as unknown as typeof third.store.load;
    await expect(third.load("session-1")).resolves.toBe(true);

    expect(third.pendingSpawns()).toEqual([]);
    expect(deliveredFor(third, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
    ]);
  });

  it("does not queue a child already delivered before the resume", async () => {
    // A transport that answers both the child and the parent: the parent turn
    // is the one asking for "next turn".
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(async (history) =>
      history.some((message) => message.content === "next turn")
        ? stopTurn("parent ok")
        : stopTurn("child answer"),
    );
    const saved: unknown[] = [];
    const session = makeSession({}, saved);
    // A real session starts with its persona at history[0], and load() rewrites
    // that slot when the record carries an agentId: without it the child result,
    // which would be the first message, is the one overwritten instead.
    session["applySystemPrompt"]();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    await session.ask("next turn");

    // The snapshot is taken when store.save is called (see recordingStore), so
    // it holds this record and not a later mutation of it.
    const persisted = saved.at(-1) as Record<string, unknown>;

    const resumed = makeSession();
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;
    await expect(resumed.load("session-1")).resolves.toBe(true);

    expect(resumed.pendingSpawns()).toEqual([]);
    expect(deliveredFor(resumed, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
    ]);

    const restored = resumed.history.length;
    await parentTurn(resumed);

    expect(resumed.history.length).toBe(restored + 2);
    expect(deliveredFor(resumed, handle.spawnId)).toEqual([
      `[spawn ${handle.spawnId} · coder · done]\nchild answer`,
    ]);
  });

  it("does not queue a child that was still running when the process died", async () => {
    stubProvider();
    const session = makeSession();
    const running = handleWith({
      spawnId: "spawn-running",
      status: "running",
      startedAt: new Date(0).toISOString(),
    });

    session.store.load = vi.fn(() => ({
      id: "session-1",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      provider: "openai",
      model: "model",
      agentId: "default",
      history: [],
      spawns: [running],
    })) as unknown as typeof session.store.load;

    await expect(session.load("session-1")).resolves.toBe(true);

    expect(session.pendingSpawns()).toEqual([]);
    session.provider!.chat = vi.fn(async () => stopTurn("parent ok"));
    await session.ask("next turn");

    expect(deliveredFor(session, "spawn-running")).toEqual([]);
  });

  it("delivers two settled children in settlement order", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(async (history) => {
      const prompt = history.at(-1)?.content ?? "";
      // The slow child settles after the fast one, so launch order and
      // settlement order differ and cannot pass by accident.
      if (prompt.includes("slow")) await new Promise((resolve) => setTimeout(resolve, 20));
      return stopTurn(prompt.includes("slow") ? "slow answer" : "fast answer");
    });
    const session = makeSession();

    const slow = session.spawn("coder", "slow task");
    const fast = session.spawn("coder", "fast task");
    await session.waitSpawn(fast.spawnId);
    await session.waitSpawn(slow.spawnId);

    expect(session.pendingSpawns().map((entry) => entry.result)).toEqual([
      "fast answer",
      "slow answer",
    ]);

    await parentTurn(session);

    expect(
      session.history
        .filter((message) => message.role === "system")
        .map((message) => message.content.match(/^\[spawn [^ ]+/)?.[0]),
    ).toEqual([`[spawn ${fast.spawnId}`, `[spawn ${slow.spawnId}`]);
    expect(session.pendingSpawns()).toEqual([]);
  });

  it("does not report a running child as pending", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    // Never resolves: the child stays running for the whole case.
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(() => new Promise(() => {}));
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");

    expect(session.pollSpawn(handle.spawnId)?.status).toBe("running");
    expect(session.pendingSpawns()).toEqual([]);
  });

  it("hands out a copy of the pending children, not its own array", async () => {
    stubProvider("child answer");
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);

    session.pendingSpawns().length = 0;

    expect(session.pendingSpawns().map((entry) => entry.spawnId)).toEqual([handle.spawnId]);
  });

  it("returns undefined/empty results when nothing was spawned", async () => {
    const session = makeSession();

    expect(session.pollSpawn("missing")).toBeUndefined();
    expect(session.listSpawns()).toEqual([]);
    await expect(session.waitSpawn("missing")).resolves.toBeUndefined();
    await expect(session.collectSpawns()).resolves.toEqual([]);
  });

  it("cancels a live child and settles its handle as cancelled", async () => {
    // The child never answers on its own: only the abort ends its run, so a
    // handle that settles as cancelled proves the signal reached the provider.
    let seen: AbortSignal | undefined;
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(
      (_history, options) =>
        new Promise((_resolve, reject) => {
          seen = options?.signal;
          options?.signal?.addEventListener("abort", () => reject(options.signal!.reason));
        }),
    );
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await vi.waitFor(() => expect(seen).toBeDefined());

    expect(session.cancelSpawn(handle.spawnId)).toBe(true);

    const settled = await session.waitSpawn(handle.spawnId);

    expect(settled).toMatchObject({
      status: "cancelled",
      summary: CANCELLED_SUMMARY,
      error: undefined,
    });
    expect(settled?.finishedAt).toBeDefined();
    expect(settled?.cancelRequestedAt).toBeDefined();
  });

  it("rejects a cancel for an unknown, a settled or a childless session", async () => {
    stubProvider("child answer");
    const session = makeSession();

    expect(session.cancelSpawn("spawn-unknown")).toBe(false);
    // No spawn manager yet: a session without children must not throw.
    expect(session.cancelSpawn("spawn-unknown")).toBe(false);

    const done = session.spawn("coder", "do the thing");
    await session.waitSpawn(done.spawnId);

    // Reject every later call, not just the next one: the child asks
    // classification first, and a single rejection would be swallowed.
    vi.spyOn(OpenAiProvider.prototype, "chat").mockRejectedValue(new Error("boom"));
    const failed = session.spawn("coder", "break please");
    await session.waitSpawn(failed.spawnId);
    expect(session.pollSpawn(failed.spawnId)?.status).toBe("error");

    expect(session.cancelSpawn(done.spawnId)).toBe(false);
    expect(session.cancelSpawn(failed.spawnId)).toBe(false);
    expect(session.pollSpawn(done.spawnId)?.status).toBe("done");
    expect(session.pollSpawn(failed.spawnId)?.status).toBe("error");
  });

  it("never delivers a cancelled child to the parent turn", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    // A transport that answers the parent and hangs on the child: the child is
    // ended by the cancel, the parent by its own stub below.
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(async (history) =>
      history.some((message) => message.content === "next turn")
        ? stopTurn("parent ok")
        : new Promise(() => {}),
    );
    const session = makeSession();

    const handle = session.spawn("coder", "do the thing");
    await vi.waitFor(() => expect(session.listSpawns()).toHaveLength(1));
    expect(session.cancelSpawn(handle.spawnId)).toBe(true);
    await session.waitSpawn(handle.spawnId);

    expect(session.pendingSpawns()).toEqual([]);

    await parentTurn(session);

    expect(deliveredFor(session, handle.spawnId)).toEqual([]);
    expect(session.childHistory()).toEqual([
      expect.objectContaining({ spawnId: handle.spawnId, status: "cancelled" }),
    ]);
  });

  it("keeps a cancelled child as cancelled across a resume", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(
      (_history, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal!.reason));
        }),
    );
    const saved: unknown[] = [];
    const session = makeSession({}, saved);
    // A real session starts with its persona at history[0], and load() rewrites
    // that slot when the record carries an agentId.
    session["applySystemPrompt"]();

    const handle = session.spawn("coder", "do the thing");
    await vi.waitFor(() => expect(session.listSpawns()).toHaveLength(1));
    expect(session.cancelSpawn(handle.spawnId)).toBe(true);
    await session.waitSpawn(handle.spawnId);

    const persisted = saved.at(-1) as Record<string, unknown>;

    const resumed = makeSession();
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;
    await expect(resumed.load("session-1")).resolves.toBe(true);

    expect(resumed.childHistory()).toEqual([
      expect.objectContaining({
        spawnId: handle.spawnId,
        status: "cancelled",
        summary: CANCELLED_SUMMARY,
      }),
    ]);
    expect(resumed.childHistory()[0].cancelRequestedAt).toBeDefined();
    expect(resumed.childHistory()[0].finishedAt).toBeDefined();
    expect(resumed.pendingSpawns()).toEqual([]);

    await parentTurn(resumed);

    expect(deliveredFor(resumed, handle.spawnId)).toEqual([]);
  });

  it("renders a cancelled child from its summary instead of a placeholder", () => {
    const session = makeSession();

    expect(
      formatter(session)(handleWith({ status: "cancelled", summary: CANCELLED_SUMMARY })),
    ).toBe(`[spawn spawn-1 · coder · cancelled] ${CANCELLED_SUMMARY}`);
  });

  it("delivers a done child of a parent that also cancelled one", async () => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    // One prompt finishes and the other never does: only the cancel ends the
    // hanging child, so a done/cancelled pair under the same parent is real.
    vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(async (history) => {
      const prompt = history.at(-1)?.content ?? "";
      if (prompt.includes("finish")) return stopTurn("done answer");

      return new Promise(() => {});
    });
    const session = makeSession();

    const cancelled = session.spawn("coder", "hang forever");
    const done = session.spawn("coder", "finish please");
    await vi.waitFor(() => expect(session.listSpawns()).toHaveLength(2));

    expect(session.cancelSpawn(cancelled.spawnId)).toBe(true);
    await session.waitSpawn(cancelled.spawnId);
    await session.waitSpawn(done.spawnId);

    expect(session.pendingSpawns().map((entry) => entry.spawnId)).toEqual([done.spawnId]);
    expect(session.childHistory().map((entry) => [entry.spawnId, entry.status])).toEqual([
      [cancelled.spawnId, "cancelled"],
      [done.spawnId, "done"],
    ]);
  });
});

// Report artifacts: a child report longer than the delivery budget is not
// delivered as a silent cut. The whole text lands in a file the parent can
// read, and the message says where it is, how long it is and how much was kept.
describe("SessionManager retry", () => {
 const retryConfig = {
   autoCompact: false,
   defaultProvider: "openai",
   model: "model",
   providers: { openai: { url: "https://api.example.com", apikey: "key" } },
 };

 // Child turns and the failure injection share one stub: a case that needs a
 // failed child rejects on initialize, so the same spy serves both.
 const stubProvider = (text = "child answer") => {
   vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
   vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
   vi.spyOn(OpenAiProvider.prototype, "getModel").mockImplementation(function (
     this: OpenAiProvider,
   ) {
     return (this as unknown as { model?: string }).model ?? "model";
   });
   vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
   return vi.spyOn(OpenAiProvider.prototype, "chat").mockResolvedValue(stopTurn(text));
 };

 const makeStore = (saved: unknown[] = []) => {
   const store = {
     save: vi.fn((record: unknown) => {
       saved.push(JSON.parse(JSON.stringify({ ...(record as object), version: 4 })));
     }),
     load: vi.fn(() => null),
     list: vi.fn(() => []),
   };
   return store as unknown as SessionStore;
 };

 const makeSession = (overrides: Record<string, unknown> = {}, saved: unknown[] = []) => {
   const session = new SessionManager(
     makeConfig({ ...retryConfig, ...overrides }),
     makeStore(saved),
   );
   session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
   session.providerName = "openai";
   session.model = "model";
   return session;
 };

 const parentTurn = async (session: ReturnType<typeof makeSession>, prompt = "next turn") => {
   session.provider!.chat = vi.fn(async () => stopTurn("parent ok"));
   await session.ask(prompt);
 };

 // A child that runs long enough to be cancelled while it is still running.
 const stubHangingProvider = () => {
   vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
   vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
   vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
   return vi.spyOn(OpenAiProvider.prototype, "chat").mockImplementation(
     (history, options) =>
       new Promise((_resolve, reject) => {
         options?.signal?.addEventListener("abort", () => reject(options.signal!.reason));
         // The prompt is read so the spy registers the call before the abort.
         void history;
       }),
   );
 };

 afterEach(() => {
   vi.restoreAllMocks();
 });

 // Guidance is orientation, not context: it goes FIRST so the child reads its
 // own task last, and the three blocks are separated by a blank line.
 it("prepends the guidance before the context and the prompt", async () => {
   const chat = stubProvider("ok");
   const session = makeSession();

   const handle = session.spawn("coder", "the task", {
     context: "shared ctx",
     guidance: "resume from step 2",
   });
   await session.waitSpawn(handle.spawnId);

   const history = chat.mock.calls.at(-1)?.[0] ?? [];
   expect(history).toContainEqual({
     role: "user",
     content: "resume from step 2\n\nshared ctx\n\nthe task",
   });
 });

 // A guidance of only spaces is absent, not an empty paragraph: composing it
 // would leave a stray blank line above the context.
 it("omits a blank guidance", async () => {
   const chat = stubProvider("ok");
   const session = makeSession();

   const handle = session.spawn("coder", "the task", {
     context: "shared ctx",
     guidance: " ",
   });
   await session.waitSpawn(handle.spawnId);

   const history = chat.mock.calls.at(-1)?.[0] ?? [];
   expect(history).toContainEqual({ role: "user", content: "shared ctx\n\nthe task" });
 });

 // The retry is a NEW child with the same task: same agent, same prompt, and
 // a link back to the one it replaces. The original is left alone.
 it("retries a timed out child with the inherited prompt and agent", async () => {
   stubProvider("child answer");
   const session = makeSession();

   const original = session.spawn("coder", "do the thing");
   await session.waitSpawn(original.spawnId);

   // Force the timeout status the retry is meant for, instead of waiting out
   // a real budget: what is under test is the relaunch, not the timer.
   const timedOut = { ...session.childHistory()[0], status: "timedOut" as const };
session.spawnHistory = session
.childHistory()
.map((entry) => (entry.spawnId === timedOut.spawnId ? timedOut : entry));

   const retry = session.retrySpawn(original.spawnId);

   expect(retry).toMatchObject({
     agentId: "coder",
     prompt: "do the thing",
     retriedFrom: original.spawnId,
     status: "running",
   });

   const settled = await session.waitSpawn(retry.spawnId);
   expect(settled?.status).toBe("done");

   // The original keeps its own status: a retry never rewrites history.
   const stored = session.childHistory().find((h) => h.spawnId === original.spawnId);
   expect(stored?.status).toBe("timedOut");
 });

it("refuses a running and a cancelled child", async () => {
stubHangingProvider();
const session = makeSession();

const running = session.spawn("coder", "hang forever");
const idsBefore = session.childHistory().map((entry) => entry.spawnId);

expect(() => session.retrySpawn(running.spawnId)).toThrow(
`Only a timed out or failed child can be retried: ${running.spawnId} is running`,
);
expect(session.childHistory().map((entry) => entry.spawnId)).toEqual(idsBefore);

session.cancelSpawn(running.spawnId);
await session.waitSpawn(running.spawnId);

expect(() => session.retrySpawn(running.spawnId)).toThrow(
`Only a timed out or failed child can be retried: ${running.spawnId} is cancelled`,
);
// Neither refusal launched anything: the history is still the same children,
// which comparing ids says and comparing only the length would not.
expect(session.childHistory().map((entry) => entry.spawnId)).toEqual(idsBefore);
});

 it("refuses an unknown spawn id", () => {
   const session = makeSession();

   expect(() => session.retrySpawn("spawn-missing")).toThrow("Unknown spawn: spawn-missing");
   expect(session.childHistory()).toEqual([]);
 });

 // The prompt is the whole reason a retry survives a restart: it is not
 // rebuilt from anything the caller passes, it is read back from the record.
 it("retries a timed out child restored from a previous run", async () => {
   stubProvider("child answer");
   const session = makeSession();

   session.store.load = vi.fn(() => ({
     id: "session-1",
     createdAt: new Date(0).toISOString(),
     updatedAt: new Date(0).toISOString(),
     provider: "openai",
     model: "model",
     agentId: "default",
     history: [],
     spawns: [
       {
         spawnId: "spawn-old",
         sessionId: "session-1",
         agentId: "coder",
         prompt: "implement the persisted plan",
         status: "timedOut" as const,
         startedAt: new Date(0).toISOString(),
         finishedAt: new Date(1).toISOString(),
         error: "Spawn timed out",
       },
     ],
   })) as unknown as typeof session.store.load;

   await expect(session.load("session-1")).resolves.toBe(true);

   const retry = session.retrySpawn("spawn-old");

   expect(retry).toMatchObject({
     agentId: "coder",
     prompt: "implement the persisted plan",
     retriedFrom: "spawn-old",
   });

   await session.waitSpawn(retry.spawnId);
   expect(session.childHistory().map((h) => h.spawnId)).toContain(retry.spawnId);
 });

// A child is relaunched once. The picker hides a child that was already
// retried, but an explicit /retry <spawnId> goes straight to the manager, so
// the refusal lives here: a second retry would put two children on the same
// work and the history has to stay at one retry.
it("refuses a child that already has a retry", async () => {
 stubProvider("child answer");
 const session = makeSession();

 const original = session.spawn("coder", "do the thing");
 await session.waitSpawn(original.spawnId);

 const timedOut = { ...session.childHistory()[0], status: "timedOut" as const };
 session.spawnHistory = session
 .childHistory()
 .map((entry) => (entry.spawnId === timedOut.spawnId ? timedOut : entry));

 const retry = session.retrySpawn(original.spawnId);
 await session.waitSpawn(retry.spawnId);
 const idsAfterRetry = session.childHistory().map((entry) => entry.spawnId);

 expect(() => session.retrySpawn(original.spawnId)).toThrow(
 `Spawn already has a retry in the history: ${original.spawnId} was relaunched as ${retry.spawnId}`,
 );
 // Nothing was launched: the history is still the original plus its one retry.
 expect(session.childHistory().map((entry) => entry.spawnId)).toEqual(idsAfterRetry);
 expect(idsAfterRetry).toHaveLength(2);
});

// One retry per child, not one retry per task: retrying the retry is the
// legitimate next step of a chain, and the guard has to name the retry that
// exists so the caller knows which id to retry when the chain fails again.
it("retries a retry without blocking the chain", async () => {
stubProvider("child answer");
const session = makeSession();

const a = session.spawn("coder", "do the thing");
await session.waitSpawn(a.spawnId);

session.spawnHistory = session
.childHistory()
.map((entry) => (entry.spawnId === a.spawnId ? { ...entry, status: "timedOut" as const } : entry));

const b = session.retrySpawn(a.spawnId);
await session.waitSpawn(b.spawnId);

session.spawnHistory = session
.childHistory()
.map((entry) => (entry.spawnId === b.spawnId ? { ...entry, status: "timedOut" as const } : entry));

// Retrying the retry must work: the chain is a and its retries, not a loop.
const c = session.retrySpawn(b.spawnId);
await session.waitSpawn(c.spawnId);

expect(b.retriedFrom).toBe(a.spawnId);
expect(c.retriedFrom).toBe(b.spawnId);
expect(session.childHistory().map((entry) => entry.spawnId)).toEqual([
a.spawnId,
b.spawnId,
c.spawnId,
]);

// The guard fires per child and names the retry that already exists.
expect(() => session.retrySpawn(a.spawnId)).toThrow(
`Spawn already has a retry in the history: ${a.spawnId} was relaunched as ${b.spawnId}`,
);
expect(() => session.retrySpawn(b.spawnId)).toThrow(
`Spawn already has a retry in the history: ${b.spawnId} was relaunched as ${c.spawnId}`,
);
});

// A blank guidance is absent, not an override: an empty string coming from an
// unset config must not switch the standard orientation off and leave the
// retry with no orientation at all.
it("falls back to the standard guidance when the retry guidance is blank", async () => {
 const chat = stubProvider("child answer");
 const session = makeSession();

 const original = session.spawn("coder", "do the thing");
 await session.waitSpawn(original.spawnId);

 const timedOut = { ...session.childHistory()[0], status: "timedOut" as const };
 session.spawnHistory = session
 .childHistory()
 .map((entry) => (entry.spawnId === timedOut.spawnId ? timedOut : entry));

 const retry = session.retrySpawn(original.spawnId, { guidance: " " });
 await session.waitSpawn(retry.spawnId);

 const settled = session.childHistory().find((entry) => entry.spawnId === retry.spawnId);
 expect(settled?.guidance).toBe(DEFAULT_RETRY_GUIDANCE(timedOut));
 // And it really reached the child, ahead of its own task.
 const history = chat.mock.calls.at(-1)?.[0] ?? [];
 expect(history).toContainEqual({
 role: "user",
 content: `${DEFAULT_RETRY_GUIDANCE(timedOut)}\n\ndo the thing`,
 });
});

// The hint is the only thing the parent can act on after a failure, and a
// done or cancelled child must not advertise a retry that does not exist.
it("adds the retry hint to a failed child message", async () => {
const session = makeSession();
const format = (
session as unknown as { formatSpawnResult: (handle: SpawnHandle) => string }
).formatSpawnResult.bind(session);

const base = {
sessionId: "session-1",
agentId: "coder",
prompt: "do the thing",
startedAt: new Date(0).toISOString(),
};

const failed = format({ ...base, spawnId: "spawn-1", status: "error", error: "provider down" });
expect(failed).toBe(
[
"[spawn spawn-1 · coder · error] provider down",
retryHint({ ...base, spawnId: "spawn-1", status: "error" }),
].join("\n"),
);

const timedOut = format({
...base,
spawnId: "spawn-2",
status: "timedOut",
error: "Spawn timed out",
});
expect(timedOut).toBe(
[
"[spawn spawn-2 · coder · timedOut] Spawn timed out",
retryHint({ ...base, spawnId: "spawn-2", status: "timedOut" }),
].join("\n"),
);

// Done and cancelled are pinned byte for byte: they must keep their original
// shape, with no hint and no extra blank line.
const done = format({ ...base, spawnId: "spawn-3", status: "done", result: "ok" });
expect(done).toBe(["[spawn spawn-3 · coder · done]", "ok"].join("\n"));

const cancelled = format({
...base,
spawnId: "spawn-4",
status: "cancelled",
summary: CANCELLED_SUMMARY,
});
expect(cancelled).toBe(`[spawn spawn-4 · coder · cancelled] ${CANCELLED_SUMMARY}`);
});

// The prompt the child really received: composing is what the runner does, so
// the assertion is on the history the provider was called with.
// The prompt is the user message of the child's FIRST turn: later turns carry
// no user message of their own, so the last call is not where to look.
const receivedPrompt = (chat: { mock: { calls: unknown[][] } }): unknown => {
if (!chat.mock.calls.length) throw new Error("the child never reached the provider");
const history = (chat.mock.calls.at(-1)?.[0] ?? []) as Array<{ role: string; content: string }>;
return history.filter((message) => message.role === "user").at(0)?.content;
};

// Every block is optional and independent: a missing or blank one is absent
// from the composition, never an empty paragraph, so no combination leaves a
// stray "\n\n" behind.
it("composes the child prompt from every combination", async () => {
const cases = [
{ options: {}, expected: "do the thing" },
{ options: { guidance: "where" }, expected: "where\n\ndo the thing" },
{ options: { context: "what" }, expected: "what\n\ndo the thing" },
{ options: { guidance: "where", context: "what" }, expected: "where\n\nwhat\n\ndo the thing" },
{ options: { guidance: "\n \n", context: "" }, expected: "do the thing" },
];

for (const { options, expected } of cases) {
const chat = stubProvider("ok");
const session = makeSession();
const handle = session.spawn("coder", "do the thing", options);
await session.waitSpawn(handle.spawnId);

expect(receivedPrompt(chat)).toBe(expected);
vi.restoreAllMocks();
}
});

// The default orientation is a default, not a fixed text: a caller that knows
// better hands its own guidance and the original text never reaches the child.
it("lets the caller override the default guidance", async () => {
const chat = stubProvider("ok");
const session = makeSession();
const original = session.spawn("coder", "do the thing");
await session.waitSpawn(original.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) => ({ ...entry, status: "timedOut" as const }));

const retry = session.retrySpawn(original.spawnId, { guidance: "X" });
await session.waitSpawn(retry.spawnId);

expect(receivedPrompt(chat)).toBe("X\n\ndo the thing");
expect(receivedPrompt(chat)).not.toContain("Este es un reintento");
});

// A retry is the same task, so it inherits the context the original was
// launched with; only an explicit override replaces it. Each retry stands on
// its own original: a child is relaunched once, so the override needs a second
// failed child to be exercised.
it("inherits the context of the original child", async () => {
// A fresh stub per retry: each child call opens its own provider, so the
// latest chat spy is the one that saw the prompt of the latest retry.
stubProvider("ok");
const session = makeSession();
const original = session.spawn("coder", "do the thing", { context: "shared ctx" });
await session.waitSpawn(original.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) => ({ ...entry, status: "timedOut" as const }));

const chat = stubProvider("ok");
const inherited = session.retrySpawn(original.spawnId);
await session.waitSpawn(inherited.spawnId);
// The default guidance is built from what the retry sees: the settled
// original with its log, so the expected text is derived, not copied.
const guidance = DEFAULT_RETRY_GUIDANCE(
session.childHistory().find((entry) => entry.spawnId === original.spawnId)!,
);

expect(receivedPrompt(chat)).toBe(`${guidance}\n\nshared ctx\n\ndo the thing`);

// A second failed child to override the context of: the first one already
// has its retry.
const other = session.spawn("coder", "do the thing", { context: "shared ctx" });
await session.waitSpawn(other.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) =>
entry.spawnId === other.spawnId ? { ...entry, status: "timedOut" as const } : entry,
);

const overrideChat = stubProvider("ok");
const overridden = session.retrySpawn(other.spawnId, { context: "new ctx" });
await session.waitSpawn(overridden.spawnId);
// Derived from the child this retry stands on, so the expectation follows
// whichever original was relaunched.
const otherGuidance = DEFAULT_RETRY_GUIDANCE(
session.childHistory().find((entry) => entry.spawnId === other.spawnId)!,
);

expect(receivedPrompt(overrideChat)).toBe(`${otherGuidance}\n\nnew ctx\n\ndo the thing`);
expect(receivedPrompt(overrideChat)).not.toContain("shared ctx");
});

// A retry of a retry stands on the first retry, not on the original: the
// chain is what tells the child where the last attempt left off.
it("chains a retry of a retry", async () => {
const chat = stubProvider("ok");
const session = makeSession();
const original = session.spawn("coder", "do the thing");
await session.waitSpawn(original.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) => ({ ...entry, status: "timedOut" as const }));

const first = session.retrySpawn(original.spawnId);
await session.waitSpawn(first.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) => (entry.spawnId === first.spawnId ? { ...entry, status: "timedOut" as const } : entry));

const second = session.retrySpawn(first.spawnId);
await session.waitSpawn(second.spawnId);

expect(second.retriedFrom).toBe(first.spawnId);
expect(receivedPrompt(chat)).toContain(`Este es un reintento del hijo ${first.spawnId}`);
expect(receivedPrompt(chat)).not.toContain(`reintento del hijo ${original.spawnId}`);
});

// A disabled session refuses the retry before launching anything, with the
// same message spawn() uses: retrying is spawning, so it obeys the same gate.
it("refuses the retry when spawning is disabled", async () => {
stubProvider("ok");
const session = makeSession();
const original = session.spawn("coder", "do the thing");
await session.waitSpawn(original.spawnId);
const timedOut = { ...session.childHistory()[0], status: "timedOut" as const };
session.spawnHistory = session
.childHistory()
.map((entry) => (entry.spawnId === timedOut.spawnId ? timedOut : entry));
const idsBefore = session.childHistory().map((entry) => entry.spawnId);

session.config = makeConfig({ ...retryConfig, sessions: { spawnEnabled: false } });

expect(() => session.retrySpawn(original.spawnId)).toThrow(
"Spawning is disabled (sessions.spawnEnabled = false)",
);
expect(session.childHistory().map((entry) => entry.spawnId)).toEqual(idsBefore);
});

// A done child needs nothing and a running one has not finished: both refuse
// without launching, which the ids prove and a length check would not.
it("does not launch anything when the status is not retryable", async () => {
const chat = stubProvider("ok");
const session = makeSession();
const original = session.spawn("coder", "do the thing");
await session.waitSpawn(original.spawnId);
const idsBefore = session.childHistory().map((entry) => entry.spawnId);
const callsBefore = chat.mock.calls.length;

expect(() => session.retrySpawn(original.spawnId)).toThrow(
`Only a timed out or failed child can be retried: ${original.spawnId} is done`,
);
expect(session.childHistory().map((entry) => entry.spawnId)).toEqual(idsBefore);
expect(chat.mock.calls.length).toBe(callsBefore);
});


 // A retry is a child like any other for delivery: each one hands its report
 // to the parent exactly once, however many times it was retried.
 it("delivers the retry child report on its own, once", async () => {
   stubProvider("child answer");
   const session = makeSession();

   const original = session.spawn("coder", "do the thing");
   await session.waitSpawn(original.spawnId);
session.spawnHistory = session
.childHistory()
.map((entry) => ({ ...entry, status: "timedOut" as const }));

   const first = session.retrySpawn(original.spawnId);
   await session.waitSpawn(first.spawnId);
   session.spawnHistory = session.childHistory().map((entry) =>
     entry.spawnId === first.spawnId ? { ...entry, status: "timedOut" as const } : entry,
   );

   const second = session.retrySpawn(first.spawnId);
   await session.waitSpawn(second.spawnId);

   await parentTurn(session);

   const delivered = session.history
     .filter((message) => message.role === "system")
     .map((message) => message.content)
     .filter((content) => content.startsWith("[spawn "));

   expect(delivered).toHaveLength(3);
   expect(delivered.filter((text) => text.includes(`[spawn ${second.spawnId} `))).toHaveLength(
     1,
   );
 });
});

describe("SessionManager spawn report artifacts", () => {
  const workspace = mkdtempSync(join(tmpdir(), "harness-artifacts-"));

  // The store keeps no copy of what it is handed, so a snapshot taken after the
  // fact would read a newer state. Cloning on every save is what "exactly as
  // SessionStore would write it" means here.
  const recordingStore = (saved: unknown[]) => {
    const store = makeStore();
    store.save = vi.fn((record: unknown) => {
      saved.push(JSON.parse(JSON.stringify({ ...(record as object), version: 4 })));
    }) as unknown as SessionStore["save"];
    return store;
  };
  const artifactConfig = {
    autoCompact: false,
    defaultProvider: "openai",
    model: "model",
    providers: { openai: { url: "https://api.example.com", apikey: "key" } },
    tools: { workspace },
  };
  // 4360 characters is the case that motivated the change: a reviewer report cut
  // mid-sentence at the default 2000 character budget.
  const longReport = "Hallazgo con severidad y file:line. ".repeat(115);
  const artifactPath = (session: ReturnType<typeof makeSession>, spawnId: string) =>
    join(workspace, ".racso-harness", "artifacts", session.sessionId, `${spawnId}.md`);

  // Every literal the message wraps the body with, so a bound can be derived
  // from the parts that really compose it instead of from a magic number.
  const notice = (max: number, total: number) => `Ajustado a ${max} de ${total} caracteres.`;
  const fullReportLine = (total: number, path: string) =>
    `Informe completo (${total} caracteres) en: ${path}`;
  const ARTIFACT_INSTRUCTION =
    "Es obligatorio leer ese fichero antes de decidir; si no puedes leerlo, dilo y no supongas su contenido.";
  const summaryMaxChars = 120;

  // A child that answers without any real network call, for the cases that go
  // through spawn() instead of formatting a handle by hand.
  const stubChild = (text = "child answer") => {
    vi.spyOn(OpenAiProvider.prototype, "initialize").mockResolvedValue();
    vi.spyOn(OpenAiProvider.prototype, "setModel").mockReturnValue(true);
    vi.spyOn(OpenAiProvider.prototype, "getModel").mockImplementation(function (
      this: OpenAiProvider,
    ) {
      return (this as unknown as { model?: string }).model ?? "model";
    });
    vi.spyOn(OpenAiProvider.prototype, "getContextWindow").mockReturnValue(1000);
    vi.spyOn(OpenAiProvider.prototype, "chat").mockResolvedValue(stopTurn(text));
  };

  const makeSession = (
    overrides: Record<string, unknown> = {},
    saved: Array<Record<string, unknown>> = [],
  ) => {
    const store = recordingStore(saved);
    const session = new SessionManager(makeConfig({ ...artifactConfig, ...overrides }), store);
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  // Child results reach the parent when it starts its next turn.
  const parentTurn = async (session: ReturnType<typeof makeSession>) => {
    session.provider!.chat = vi.fn(async () => stopTurn("parent ok"));
    await session.ask("next turn");
  };

  const deliveredFor = (session: ReturnType<typeof makeSession>, spawnId: string): string[] =>
    session.history
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .filter((content) => content.includes(`[spawn ${spawnId} `));

  const handleWith = (overrides: Partial<SpawnHandle> = {}): SpawnHandle => ({
    spawnId: "spawn-1",
    sessionId: "session-1",
    agentId: "coder",
    prompt: "do the thing",
    status: "done",
    startedAt: new Date(0).toISOString(),
    ...overrides,
  });

  // The formatter is protected, so the tests reach it through the one instance
  // that owns the wording. Every other assertion goes through the public API.
  const formatter = (session: ReturnType<typeof makeSession>) =>
    (
      session as unknown as {
        formatSpawnResult: (handle: SpawnHandle) => string;
      }
    ).formatSpawnResult.bind(session);

  const artifactsDir = join(workspace, ".racso-harness");

  // Builds the message the delivery produces for one report, and the path its
  // artifact occupies, so a test can assert the whole text exactly.
  const expectedMessage = (options: {
    spawnId: string;
    sessionId: string;
    report: string;
    max: number;
    header: string;
    path: string;
  }) => {
    return [
      options.header,
      `Resumen: ${summarize(options.report)}`,
      fullReportLine(options.report.length, options.path),
      `${notice(options.max, options.report.length)} Este mensaje es un recorte; el fichero es el informe íntegro.`,
      ARTIFACT_INSTRUCTION,
      "---",
      `${options.report.slice(0, options.max)}…`,
    ].join("\n");
  };

  beforeEach(() => {
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  it("writes the full child report to an artifact file and gives the parent its path", () => {
    const session = makeSession();
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);
    const path = artifactPath(session, handle.spawnId);

    expect(longReport.length).toBeGreaterThan(2000);
    expect(message).toContain(fullReportLine(longReport.length, path));
    expect(readFileSync(path, "utf8")).toBe(longReport);
  });

  // The budget bounds the BODY. The wrapper is the header, the summary line,
  // the path, the notice line and the instruction, and only the path term
  // grows with the workspace, which is why it is measured, not guessed.
  const wrapperCost = (path: string, total: number, max: number, header: string) =>
    [
      header,
      `Resumen: ${summarize(longReport)}`,
      fullReportLine(total, path),
      `${notice(max, total)} Este mensaje es un recorte; el fichero es el informe íntegro.`,
      ARTIFACT_INSTRUCTION,
      "---",
    ].join("\n").length + 1; // the newline joining the wrapper to the body

  it("bounds the parent message to the body budget plus the cost of its wrapper", () => {
    const session = makeSession({ sessions: { childResultMaxChars: 200 } });
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);
    const path = artifactPath(session, handle.spawnId);
    const header = `[spawn ${handle.spawnId} · ${handle.agentId} · done]`;
    const body = 200 + 1; // the budget plus the ellipsis

    expect(message.length).toBe(body + wrapperCost(path, longReport.length, 200, header));
    // Only the four variable parts are left: nothing else is unbounded.
    expect(message.length).toBeLessThanOrEqual(
      body + wrapperCost(path, longReport.length, 200, header) + 0,
    );
    expect(summarize(longReport)!.length).toBeLessThanOrEqual(summaryMaxChars);
  });

  it("accounts for the path when the workspace is deep, so the wrapper is the path term", () => {
    // A workspace root as deep as a real home directory, where the path alone
    // costs more than the body budget.
    const deep = mkdtempSync(join(tmpdir(), "harness-deep-"));
    const nested = join(deep, ...Array.from({ length: 8 }, (_, i) => `level-${i}`));
    mkdirSync(nested, { recursive: true });
    const session = makeSession({
      sessions: { childResultMaxChars: 50 },
      tools: { workspace: nested },
    });
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);
    const path = join(
      nested,
      ".racso-harness",
      "artifacts",
      session.sessionId,
      `${handle.spawnId}.md`,
    );
    const header = `[spawn ${handle.spawnId} · coder · done]`;

    expect(path.length).toBeGreaterThan(50);
    expect(message.length).toBe(51 + wrapperCost(path, longReport.length, 50, header));
    expect(readFileSync(path, "utf8")).toBe(longReport);
    rmSync(deep, { recursive: true, force: true });
  });

  it("the artifact path holds the whole report, not the truncated body", () => {
    const session = makeSession();
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);
    const stored = readFileSync(artifactPath(session, handle.spawnId), "utf8");

    expect(stored).toBe(longReport);
    expect(stored).not.toBe(message);
    expect(stored.length).toBeGreaterThan(message.length);
  });

  it("pins the whole message, wrapper lines included", () => {
    const session = makeSession({ sessions: { childResultMaxChars: 50 } });
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const path = artifactPath(session, handle.spawnId);
    const message = formatter(session)(handle);

    expect(message).toBe(
      expectedMessage({
        spawnId: handle.spawnId,
        sessionId: session.sessionId,
        report: longReport,
        max: 50,
        header: `[spawn ${handle.spawnId} · coder · done]`,
        path,
      }),
    );
    expect(message).toContain(`Ajustado a 50 de ${longReport.length} caracteres.`);
    expect(message).toContain("el fichero es el informe íntegro");
  });

  // The artifact path is derived from two ids that end up as path segments: a
  // crafted one must never place the file outside the session directory.
  it("refuses a session id or a spawn id that is not a single path segment", () => {
    const session = makeSession();
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const escapeAttempts = [
      { spawnId: "../../before" },
      { spawnId: "nested/child" },
      // A sessionId cannot be chosen by the caller, but the guard covers both.
      { sessionId: "../sibling" },
    ];

    for (const attempt of escapeAttempts) {
      const crafted = { ...handle, ...attempt };
      const id = attempt.spawnId ?? attempt.sessionId!;
      session.sessionId = attempt.sessionId ? session.sessionId : session.sessionId;
      // The id that fails is the one on the path, so the session id has to be
      // swapped on the manager to exercise that branch.
      const target = attempt.sessionId ? makeSession() : session;
      if (attempt.sessionId) target.sessionId = attempt.sessionId;
      target["sessionId"] = attempt.sessionId ?? session.sessionId;

      expect(() => formatter(target)(crafted)).not.toThrow();
      expect(formatter(target)(crafted)).not.toContain("Informe completo (");
      expect(formatter(target)(crafted)).toContain(notice(2000, longReport.length));
      expect(join(workspace, "before.md")).not.toSatisfy((p: string) => existsSync(p));
      expect(join(workspace, "sibling")).not.toSatisfy((p: string) => existsSync(p));
      expect(id.length).toBeGreaterThan(0);
    }
  });

  it("does not announce a path when the artifact cannot be written", () => {
    // A regular file where the harness directory should be makes mkdir fail,
    // which is the write failure the message has to survive. Survivors of the
    // same run read the artifact the previous case wrote, so the assertion is
    // on memory, not on the presence of an artifact.
    const blocked = mkdtempSync(join(tmpdir(), "harness-blocked-"));
    writeFileSync(join(blocked, ".racso-harness"), "not a directory");
    const session = makeSession({ tools: { workspace: blocked } });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const message = formatter(session)(
      handleWith({ sessionId: session.sessionId, result: longReport }),
    );

    expect(warn).toHaveBeenCalled();
    expect(message).not.toContain("Es obligatorio");
    expect(message).not.toContain(".racso-harness");
    expect(message).toContain(`Ajustado a 2000 de ${longReport.length} caracteres.`);
    expect(message.endsWith(`---\n${longReport.slice(0, 2000)}…`)).toBe(true);
    rmSync(blocked, { recursive: true, force: true });
  });

  // A relative tools.workspace has to mean the same directory here and in the
  // jail the tools resolve against, otherwise the path published is not the
  // file the parent will read.
  it("resolves a relative workspace before publishing the artifact path", () => {
    const relative = nodePath.relative(process.cwd(), workspace);
    const session = makeSession({ tools: { workspace: relative } });
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);
    const absolute = artifactPath(session, handle.spawnId);

    expect(relative.startsWith("..")).toBe(true);
    expect(resolveInWorkspace(relative, absolute)).toBe(absolute);
    expect(message).toContain(fullReportLine(longReport.length, absolute));
    expect(readFileSync(absolute, "utf8")).toBe(longReport);
  });

  // A symlinked directory inside the workspace can send the write elsewhere:
  // the published path must be one resolveInWorkspace accepts.
  it("writes nothing outside the workspace when the artifact escapes by symlink", () => {
    // The artifacts directory is a link that leaves the workspace: the report must
    // not be created on the other side of it, and no path may be announced.
    const outside = mkdtempSync(join(tmpdir(), "harness-outside-"));
    const jailed = mkdtempSync(join(tmpdir(), "harness-jailed-"));
    mkdirSync(join(jailed, ".racso-harness"), { recursive: true });
    symlinkSync(outside, join(jailed, ".racso-harness", "artifacts"), "dir");
    const session = makeSession({ tools: { workspace: jailed } });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);

    try {
      // Nothing was written on the other side of the link.
      expect(readdirSync(outside)).toEqual([]);
      expect(existsSync(join(outside, session.sessionId, `${handle.spawnId}.md`))).toBe(false);
      // The operator learns the artifact was dropped, and no path is published.
      expect(warn).toHaveBeenCalled();
      expect(message).not.toContain("Informe completo (");
      expect(message).not.toContain(outside);
      expect(message).toContain(notice(2000, longReport.length));
    } finally {
      warn.mockRestore();
      rmSync(outside, { recursive: true, force: true });
      rmSync(jailed, { recursive: true, force: true });
    }
  });

  it("writes nothing outside the workspace when the artifact escapes by symlink and the session directory is missing", () => {
    // The whole harness directory is a link that leaves the workspace, and the
    // per-session directory does not exist yet: mkdir would create it on the
    // other side of the link, which is the case a prefix comparison misses.
    const outside = mkdtempSync(join(tmpdir(), "harness-outside-missing-"));
    const jailed = mkdtempSync(join(tmpdir(), "harness-jailed-missing-"));
    symlinkSync(outside, join(jailed, ".racso-harness"), "dir");
    const session = makeSession({ tools: { workspace: jailed } });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);

    try {
      expect(existsSync(join(outside, session.sessionId))).toBe(false);
      expect(readdirSync(outside)).toEqual([]);
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain("resolves outside the workspace");
      expect(message).not.toContain("Informe completo (");
      expect(message).not.toContain(outside);
      expect(message).toContain(notice(2000, longReport.length));
    } finally {
      warn.mockRestore();
      rmSync(outside, { recursive: true, force: true });
      rmSync(jailed, { recursive: true, force: true });
    }
  });

  it("does not write through a symlink planted at the artifact file itself", () => {
    // The directory is honest, but <spawnId>.md is a link pointing outside: a
    // plain write would follow it and leave the report beyond the jail.
    const outside = mkdtempSync(join(tmpdir(), "harness-file-outside-"));
    const jailed = mkdtempSync(join(tmpdir(), "harness-file-jailed-"));
    const session = makeSession({ tools: { workspace: jailed } });
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const dir = join(jailed, ".racso-harness", "artifacts", session.sessionId);

    mkdirSync(dir, { recursive: true });
    const escaped = join(outside, "target.md");
    symlinkSync(escaped, join(dir, `${handle.spawnId}.md`));

    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const message = formatter(session)(handle);

    try {
      // The link was replaced by a real file, and nothing reached the target.
      expect(existsSync(escaped)).toBe(false);
      expect(readFileSync(join(dir, `${handle.spawnId}.md`), "utf8")).toBe(longReport);
      expect(message).toContain("Informe completo (");
    } finally {
      warn.mockRestore();
      rmSync(outside, { recursive: true, force: true });
      rmSync(jailed, { recursive: true, force: true });
    }
  });

  it("degrades without a path when writing the artifact throws", () => {
    // The pre-check passes and the write itself fails: the harness directory is
    // a regular file, so mkdirSync throws and the catch branch runs.
    const blocked = mkdtempSync(join(tmpdir(), "harness-writefail-"));
    writeFileSync(join(blocked, ".racso-harness"), "not a directory");
    const session = makeSession({ tools: { workspace: blocked } });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const handle = handleWith({ sessionId: session.sessionId, result: longReport });
    const message = formatter(session)(handle);

    try {
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        `Could not write the report artifact of ${handle.spawnId}:`,
      );
      expect(message).not.toContain("Informe completo (");
      expect(message).toContain(notice(2000, longReport.length));
      expect(message.endsWith(`---\n${longReport.slice(0, 2000)}…`)).toBe(true);
    } finally {
      warn.mockRestore();
      rmSync(blocked, { recursive: true, force: true });
    }
  });

  it("a report that fits is delivered unchanged, writes no artifact and warns nobody", () => {
    const session = makeSession();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const handle = handleWith({ sessionId: session.sessionId, result: "short report" });

    expect(formatter(session)(handle)).toBe(
      `[spawn ${handle.spawnId} · coder · done]\nshort report`,
    );
    expect(existsSync(artifactPath(session, handle.spawnId))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  // A real resume: the second manager rehydrates spawns/undelivered from the
  // store, so the case proves the queue, the delivery and the artifact survive
  // a restart instead of formatting an already-delivered handle by hand.
  it("delivers the artifact once per settle and rewrites it on resume", async () => {
    stubChild("child answer");
    const saved: Array<Record<string, unknown>> = [];
    const session = makeSession({ sessions: { childResultMaxChars: 5 } }, saved);
    const handle = session.spawn("coder", "do the thing");
    await session.waitSpawn(handle.spawnId);
    const path = artifactPath(session, handle.spawnId);

    // Settled but not delivered: the artifact is written lazily at delivery, so
    // it does not exist yet, and the record the resume reads still carries the
    // report.
    const persisted = saved.at(-1)!;
    expect(existsSync(path)).toBe(false);
    expect((persisted.spawns as SpawnHandle[])[0]?.result).toBe("child answer");

    const resumed = makeSession({ sessions: { childResultMaxChars: 5 } }, saved);
    resumed.store.load = vi.fn(() => persisted) as unknown as typeof resumed.store.load;
    await expect(resumed.load(session.sessionId)).resolves.toBe(true);

    // The child comes back queued, still undocumented.
    expect(
      resumed.pendingSpawns().map((entry) => ({ id: entry.spawnId, status: entry.status })),
    ).toEqual([{ id: handle.spawnId, status: "done" }]);

    await parentTurn(resumed);

    // The file holds the report once, not the report appended to itself.
    const stored = readFileSync(path, "utf8");
    expect(stored).toBe("child answer");
    expect(stored.length).toBe("child answer".length);
    expect(stored).not.toBe("child answerchild answer");
    // Exactly one system message for that child, and it points at the file.
    const delivered = deliveredFor(resumed, handle.spawnId);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(fullReportLine("child answer".length, path));
    expect(resumed.pendingSpawns()).toEqual([]);

    // A second settle of the same child with a different report REPLACES the
    // file: the write is unconditional, so no previous bytes survive.
    const again = makeSession({ sessions: { childResultMaxChars: 5 } }, saved);
    again.store.load = vi.fn(() => saved.at(-1)!) as unknown as typeof again.store.load;
    await expect(again.load(session.sessionId)).resolves.toBe(true);
    expect(deliveredFor(again, handle.spawnId)).toHaveLength(1);

    const renamed = "second report";
    const resettled = { ...again.childHistory()[0], result: renamed, status: "done" as const };
    again["spawnHistory"] = [resettled];
    again["undelivered"] = [resettled];
    await parentTurn(again);

    const replaced = readFileSync(path, "utf8");
    expect(replaced).toBe(renamed);
    expect(replaced).not.toContain("child answer");
    expect(replaced.length).toBe(renamed.length);
  });

  // resultChars is written at settlement, so it is part of the persisted
  // record and survives the round trip: the assertion reads a handle obtained
  // from a manager that only knows what the store gave it.
  it("marks the handle with resultChars only when the report exceeded the cap", async () => {
    stubChild("child answer");
    const saved: Array<Record<string, unknown>> = [];
    const capped = makeSession({ sessions: { childResultMaxChars: 5 } }, saved);
    const narrow = capped.spawn("coder", "do the thing");
    await capped.waitSpawn(narrow.spawnId);
    await parentTurn(capped);

    // "child answer" is 12 characters, over a budget of 5.
    expect(capped.childHistory()[0]?.resultChars).toBe("child answer".length);

    const reloaded = makeSession({ sessions: { childResultMaxChars: 5 } }, saved);
    reloaded.store.load = vi.fn(() => saved.at(-1)!) as unknown as typeof reloaded.store.load;
    await expect(reloaded.load(capped.sessionId)).resolves.toBe(true);

    expect(reloaded.childHistory()[0]?.resultChars).toBe("child answer".length);

    const roomy = makeSession({ sessions: { childResultMaxChars: 500 } }, []);
    const fits = roomy.spawn("coder", "do the thing");
    await roomy.waitSpawn(fits.spawnId);
    await parentTurn(roomy);

    expect(roomy.childHistory()[0]?.resultChars).toBeUndefined();
    // Never inferred from the text: the whole report is there and unmarked.
    expect(roomy.childHistory()[0]?.result).toBe("child answer");
  });

  it("falls back to the default budget when the config does not set one", async () => {
    // Settlement and the formatter must agree on the budget: with no configured
    // value both fall back to the same default, or a child is delivered
    // truncated while its handle claims nothing was cut.
    const report = "x".repeat(3000);

    stubChild(report);
    const session = makeSession({ sessions: undefined }, []);
    const spawned = session.spawn("coder", "do the thing");
    await session.waitSpawn(spawned.spawnId);

    const path = artifactPath(session, spawned.spawnId);
    expect(session.childHistory()[0]?.resultChars).toBe(3000);
    await parentTurn(session);

    expect(deliveredFor(session, spawned.spawnId)[0]).toContain(fullReportLine(3000, path));
    expect(readFileSync(path, "utf8")).toBe(report);
  });

  it("does not mark a whitespace-only report as truncated", async () => {
    // The cap (30) sits BETWEEN the placeholder "(no output)" (11) and the raw
    // report (40), so measuring the raw text marks a report that was never cut.
    stubChild();
    const session = makeSession({ sessions: { childResultMaxChars: 30 } });
    const blanks = " ".repeat(40);
    const spawned = session.spawn("coder", "do the thing");

    await session.waitSpawn(spawned.spawnId);

    const manager = (
      session as unknown as {
        spawns: { runner: unknown; jobs: Map<string, unknown>; run(job: unknown): Promise<void> };
      }
    ).spawns;
    manager.runner = async () => ({ text: blanks });

    const job = {
      spawnId: spawned.spawnId,
      sessionId: session.sessionId,
      agentId: "coder",
      prompt: "do the thing",
      status: "done",
      startedAt: new Date(0).toISOString(),
      controller: new AbortController(),
    };

    manager.jobs.set(spawned.spawnId, job);
    await manager.run(job);

    const settled = session.childHistory().find((entry) => entry.spawnId === spawned.spawnId);
    expect(settled?.result).toBe(blanks);
    expect(settled?.resultChars).toBeUndefined();

    await parentTurn(session);

    // The whole placeholder is delivered: nothing was cut and no artifact exists.
    expect(deliveredFor(session, spawned.spawnId)).toEqual([
      `[spawn ${spawned.spawnId} · coder · done]\n(no output)`,
    ]);
    expect(existsSync(artifactPath(session, spawned.spawnId))).toBe(false);
  });

it("a child error longer than the cap also leaves an artifact", () => {
const session = makeSession();
const error = "provider exploded ".repeat(200);
const handle = handleWith({ sessionId: session.sessionId, status: "error", error });
const message = formatter(session)(handle);
const path = artifactPath(session, handle.spawnId);

expect(message.startsWith(`[spawn ${handle.spawnId} · coder · error]\n`)).toBe(true);
expect(message).toContain(fullReportLine(error.length, path));
expect(readFileSync(path, "utf8")).toBe(error);
// The hint closes the message of the artifact branch too, exactly once: this
// is the case a deleted push would leave green without any assertion.
expect(message.split("\n").at(-1)).toBe(
retryHint({ sessionId: session.sessionId, agentId: "coder", prompt: "do the thing", startedAt: new Date(0).toISOString(), spawnId: handle.spawnId, status: "error" }),
);
expect((message.match(/Puedes relanzarlo con \/retry /g) ?? []).length).toBe(1);
});

// The hint is pushed LAST once the log lines are in, so it closes the message:
// a parent reading the end of the delivery finds the one line it can act on.
it("places the retry hint after the log of a timed out child", () => {
const session = makeSession();
const handle = handleWith({
sessionId: session.sessionId,
status: "timedOut",
error: "Spawn timed out",
logPath: join(workspace, "spawn-1.log"),
});
const message = formatter(session)(handle);
const hint = retryHint({ ...handle, status: "timedOut" });

expect(message).toBe(
[
`[spawn ${handle.spawnId} · coder · timedOut] Spawn timed out`,
`Log del hijo: ${handle.logPath}`,
ARTIFACT_INSTRUCTION,
hint,
].join("\n"),
);
});

it("keeps the retry hint in the artifact branch, exactly once", () => {
const session = makeSession({ sessions: { childResultMaxChars: 200 } });
const error = "provider exploded ".repeat(200);
const handle = handleWith({ sessionId: session.sessionId, status: "error", error });
const message = formatter(session)(handle);
const hint = retryHint({ ...handle, status: "error" });

expect(error.length).toBeGreaterThan(200);
expect(message.endsWith(`\n${hint}`)).toBe(true);
expect((message.match(/Puedes relanzarlo con \/retry /g) ?? []).length).toBe(1);
});

it("done and cancelled messages stay byte for byte", () => {
const session = makeSession();
const handle = handleWith({ sessionId: session.sessionId, result: "all good" });

expect(formatter(session)(handle)).toBe(`[spawn ${handle.spawnId} · coder · done]\nall good`);

const cancelled = handleWith({
sessionId: session.sessionId,
status: "cancelled",
summary: CANCELLED_SUMMARY,
});
expect(formatter(session)(cancelled)).toBe(
`[spawn ${cancelled.spawnId} · coder · cancelled] ${CANCELLED_SUMMARY}`,
);
});
});

// The UI repaints the transcript from core, so what counts as conversation
// has to be filtered here and not in each caller.
// The UI repaints the transcript from core, so what counts as conversation
// has to be filtered here and not in each caller.
describe("SessionManager conversation", () => {
  const makeSession = () => {
    const session = new SessionManager(makeConfig({ autoCompact: false }), makeStore());
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";
    return session;
  };

  it("keeps user and assistant messages and drops system and tool ones", () => {
    const session = makeSession();
    session.history = [
      { role: "system", content: "you are a reviewer" },
      { role: "user", content: "first" },
      { role: "assistant", content: "answer one" },
      { role: "tool", content: "file contents", toolCallId: "call-1" },
      { role: "assistant", content: "answer two" },
    ];

    expect(session.conversation()).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "answer one" },
      { role: "assistant", content: "answer two" },
    ]);
  });

  it("omits assistant turns that carry only tool calls", () => {
    const session = makeSession();
    session.history = [
      { role: "user", content: "do it" },
      { role: "assistant", content: "" },
      { role: "assistant", content: "   \n  " },
      { role: "assistant", content: "done" },
    ];

    expect(session.conversation()).toEqual([
      { role: "user", content: "do it" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("trims the content and drops entries left empty", () => {
    const session = makeSession();
    session.history = [
      { role: "user", content: "   " },
      { role: "user", content: "  real question  " },
    ];

    expect(session.conversation()).toEqual([{ role: "user", content: "real question" }]);
  });

  it("returns an empty list for a record without history", () => {
    const session = makeSession();

    expect(session.conversation()).toEqual([]);
  });

  it("keeps the oldest message first", () => {
    const session = makeSession();
    session.history = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
      { role: "assistant", content: "four" },
    ];

    expect(session.conversation().map((entry) => entry.content)).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
  });

  it("hands out a copy, so mutating it never touches the history", () => {
    const session = makeSession();
    session.history = [{ role: "user", content: "keep me" }];

    const conversation = session.conversation();
    conversation.pop();
    conversation.push({ role: "assistant", content: "invented" });

    expect(session.history).toEqual([{ role: "user", content: "keep me" }]);
    expect(session.conversation()).toEqual([{ role: "user", content: "keep me" }]);
  });
});

// A turn the session started on its own (an automatic continuation after a
// child settled) is kept in the history for the model but hidden from the UI,
// and the same flag decides whether it can title the session.
describe("SessionManager unprompted turns", () => {
  const makeSession = (withProvider = true) => {
    const session = new SessionManager(makeConfig({ autoCompact: false }), makeStore());
    if (withProvider) {
      session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
      session.providerName = "openai";
      session.model = "model";
    }
    return session;
  };

  it("keeps an unprompted turn in the history but leaves it out of conversation()", () => {
    const session = makeSession(false);
    session.history = [
      { role: "user", content: "fix the bug" },
      { role: "assistant", content: "fixing it" },
      { role: "user", content: "Continue with the work left by the children", unprompted: true },
      { role: "assistant", content: "nothing left to do" },
    ];

    // The model still sees the turn: dropping it would change the context.
    expect(session.history[2]).toEqual({
      role: "user",
      content: "Continue with the work left by the children",
      unprompted: true,
    });
    expect(session.conversation()).toEqual([
      { role: "user", content: "fix the bug" },
      { role: "assistant", content: "fixing it" },
      { role: "assistant", content: "nothing left to do" },
    ]);
  });

  it("shows a regular turn that follows an unprompted one", () => {
    const session = makeSession(false);
    session.history = [
      { role: "user", content: "Continue with the work left by the children", unprompted: true },
      { role: "assistant", content: "nothing left to do" },
      { role: "user", content: "now write the report" },
    ];

    expect(session.conversation()).toEqual([
      { role: "assistant", content: "nothing left to do" },
      { role: "user", content: "now write the report" },
    ]);
  });

  it("marks the turn ask() runs with unprompted in the history", async () => {
    const session = makeSession();
    session.provider!.chat = vi.fn(async () => stopTurn("answer"));

    await session.ask("Continue with the work left by the children", undefined, {
      unprompted: true,
    });

    expect(session.history).toEqual([
      {
        role: "user",
        content: "Continue with the work left by the children",
        unprompted: true,
      },
      { role: "assistant", content: "answer" },
    ]);
    expect(session.conversation()).toEqual([{ role: "assistant", content: "answer" }]);
  });

  it("stores a regular ask() turn without the flag", async () => {
    const session = makeSession();
    session.provider!.chat = vi.fn(async () => stopTurn("answer"));

    await session.ask("what changed?");

    expect(session.history[0]).toEqual({ role: "user", content: "what changed?" });
    expect(session.conversation()).toEqual([
      { role: "user", content: "what changed?" },
      { role: "assistant", content: "answer" },
    ]);
  });

  it("sends an image-only model straight to image generation", async () => {
    const session = makeSession();
    session.provider!.getModel = () => "image-model";
    session.provider!.listModels = () => [
      {
        name: "image-model",
        id: "image-model",
        capabilities: {
          vision: false,
          video: false,
          reasoning: false,
          streaming: false,
          image_generation: true,
          image_edit: false,
        },
      },
    ];
    session.model = "image-model";
    const generateImage = vi.fn(async () => ({
      text: "image ready",
      images: [{ url: "https://example.com/image.png" }],
    }));
 session.provider!.generateImage = generateImage;
 // The route has to skip the chat loop entirely, not run it and then also
 // generate: a chat spy proves which path was taken.
 const chat = vi.spyOn(session.provider!, "chat");

 const response = await session.ask("draw a cat");

 expect(chat).not.toHaveBeenCalled();
 expect(generateImage).toHaveBeenCalledWith("draw a cat");
    expect(response.images).toEqual([{ url: "https://example.com/image.png" }]);
    expect(session.history).toEqual([{ role: "user", content: "draw a cat" }]);
    expect(session.conversation()).toEqual([{ role: "user", content: "draw a cat" }]);
  });

  it("offers generate_image to a chat model with the capability and returns its images", async () => {
    const session = makeSession();
    session.provider!.listModels = () => [
      {
        name: "model",
        id: "model",
        capabilities: {
          vision: true,
          video: false,
          reasoning: false,
          streaming: true,
          image_generation: true,
          image_edit: false,
        },
      },
    ];
    const generateImage = vi.fn(async () => ({
      text: "Image generated",
      images: [{ url: "https://example.com/cat.png" }],
    }));
    session.provider!.generateImage = generateImage;

    const seenTools: string[][] = [];
    session.provider!.chat = vi.fn(async (_history, options) => {
      seenTools.push((options?.tools ?? []).map((tool) => tool.name));
      return seenTools.length === 1
        ? {
            turn: {
              text: "",
              toolCalls: [{ id: "call_1", name: "generate_image", args: { prompt: "a cat" } }],
              finishReason: "toolCalls" as const,
            },
          }
        : stopTurn("here it is");
    });

    const response = await session.ask("draw a cat");

    expect(seenTools[0]).toContain("generate_image");
    expect(generateImage).toHaveBeenCalledWith("a cat");
    expect(response.images).toEqual([{ url: "https://example.com/cat.png" }]);
    expect(response.text).toBe("here it is");
    expect(session.history).toContainEqual({
      role: "tool",
      toolCallId: "call_1",
      content: "Image generated",
    });
 // The images travel in the response only: the turn keeps the tool text.
 expect(JSON.stringify(session.history)).not.toContain("example.com/cat.png");
  });

  it("sends an image-only model through the chat loop when imageGeneration is off", async () => {
 // A badly labelled catalog would otherwise trap the session: the override
 // has to win over the capability flags.
 const session = new SessionManager(
 makeConfig({ autoCompact: false, tools: { imageGeneration: "off" } }),
 makeStore(),
 );
 session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
 session.providerName = "openai";
 session.model = "image-model";
 session.provider.getModel = () => "image-model";
 session.provider.listModels = () => [
 {
 name: "image-model",
 id: "image-model",
 capabilities: {
 vision: false,
 video: false,
 reasoning: false,
 streaming: false,
 image_generation: true,
 image_edit: false,
 },
 },
 ];
 const generateImage = vi.fn(async () => ({ text: "image ready", images: [] }));
 session.provider.generateImage = generateImage;

 const seenTools: string[][] = [];
 session.provider.chat = vi.fn(async (_history, options) => {
 seenTools.push((options?.tools ?? []).map((tool) => tool.name));
 return stopTurn("plain answer");
 });

 const response = await session.ask("draw a cat");

 expect(generateImage).not.toHaveBeenCalled();
 expect(seenTools[0]).not.toContain("generate_image");
 expect(response.text).toBe("plain answer");
 expect(session.history).toEqual([
 { role: "user", content: "draw a cat" },
 { role: "assistant", content: "plain answer" },
 ]);
 });

 it("does not offer generate_image when the chat model lacks the capability", async () => {
    const session = makeSession();
    session.provider!.listModels = () => [
      {
        name: "model",
        id: "model",
        capabilities: {
          vision: false,
          video: false,
          reasoning: false,
          streaming: true,
          image_generation: false,
          image_edit: false,
        },
      },
    ];

    const seenTools: string[][] = [];
    session.provider!.chat = vi.fn(async (_history, options) => {
      seenTools.push((options?.tools ?? []).map((tool) => tool.name));
      return stopTurn("plain answer");
    });

    const response = await session.ask("draw a cat");

    expect(seenTools[0]).not.toContain("generate_image");
    expect(response.images).toBeUndefined();
  });

  it("does not generate an image and returns an error result when approval denies generate_image", async () => {
// tools.approval: "deny" has to reach the tool's own gate: without it the paid
// request would go through with no way to stop it but dropping the capability.
const session = new SessionManager(
makeConfig({ autoCompact: false, tools: { approval: "deny" } }),
makeStore(),
);
session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
session.providerName = "openai";
session.model = "model";
session.provider.listModels = () => [
{
name: "model",
id: "model",
capabilities: {
vision: true,
video: false,
reasoning: false,
streaming: true,
image_generation: true,
image_edit: false,
},
},
];
const generateImage = vi.fn(async () => ({
text: "Image generated",
images: [{ url: "https://example.com/cat.png" }],
}));
session.provider.generateImage = generateImage;

let calls = 0;
session.provider.chat = vi.fn(async () => {
calls += 1;
return calls === 1
? {
turn: {
text: "",
toolCalls: [{ id: "call_1", name: "generate_image", args: { prompt: "a cat" } }],
finishReason: "toolCalls" as const,
},
}
: stopTurn("could not draw it");
});

const response = await session.ask("draw a cat");

expect(generateImage).not.toHaveBeenCalled();
// The rejection reaches the model as a tool result, not just as a silent no-op.
const toolMessage = session.history.find(
(message) => message.role === "tool" && message.toolCallId === "call_1",
);
expect(toolMessage).toBeDefined();
// "[tool error] " is the carrier of isError once the result is flattened
// into history: without it the model would read the rejection as a success.
expect(toolMessage?.content).toBe("[tool error] Image generation rejected by the user");
expect(response.images).toBeUndefined();
});

it("returns an error result when generate_image is called without a prompt", async () => {
const session = makeSession();
session.provider!.listModels = () => [
{
name: "model",
id: "model",
capabilities: {
vision: true,
video: false,
reasoning: false,
streaming: true,
image_generation: true,
image_edit: false,
},
},
];
const generateImage = vi.fn(async () => ({
text: "Image generated",
images: [{ url: "https://example.com/cat.png" }],
}));
session.provider!.generateImage = generateImage;

session.provider!.chat = vi.fn(async () => ({
turn: {
text: "",
toolCalls: [{ id: "call_1", name: "generate_image", args: {} }],
finishReason: "toolCalls" as const,
},
}));

await session.ask("draw a cat");

// The tool throws on bad args: the registry turns that into a tool result the
// model can read and correct, it does not abort the turn.
expect(generateImage).not.toHaveBeenCalled();
const toolMessage = session.history.find(
(message) => message.role === "tool" && message.toolCallId === "call_1",
);
expect(toolMessage).toBeDefined();
expect(toolMessage?.content).toBe(
"[tool error] generate_image expects a non-empty 'prompt' string",
);
});

it("treats a model with unknown capabilities as chat", async () => {
const session = makeSession();
session.provider!.listModels = () => {
throw new Error("Models not initialized");
};
const generateImage = vi.fn(async () => ({ text: "image ready", images: [] }));
session.provider!.generateImage = generateImage;
const chat = vi.fn(async () => stopTurn("plain answer"));
session.provider!.chat = chat;

// The cause is no longer swallowed: a catalog that fails is logged before
// degrading, so a broken listModels() is diagnosable.
const debug = vi.spyOn(logger, "debug");
const response = await session.ask("draw a cat");

expect(chat).toHaveBeenCalledTimes(1);
expect(generateImage).not.toHaveBeenCalled();
expect(response.text).toBe("plain answer");
expect(debug).toHaveBeenCalledWith(
expect.objectContaining({ err: expect.any(Error) }),
expect.stringContaining("capabilities"),
);
});

it("treats a model missing from the catalog as chat", async () => {
// A different branch from the failed catalog: listModels() works, it just does
// not list the active model, so the lookup misses without going through catch.
const session = makeSession();
session.provider!.listModels = () => [
{
name: "other",
id: "other",
capabilities: {
vision: true,
video: false,
reasoning: false,
streaming: true,
image_generation: true,
image_edit: false,
},
},
];
const generateImage = vi.fn(async () => ({ text: "image ready", images: [] }));
session.provider!.generateImage = generateImage;
const chat = vi.fn(async () => stopTurn("plain answer"));
session.provider!.chat = chat;

const response = await session.ask("draw a cat");

expect(chat).toHaveBeenCalledTimes(1);
expect(generateImage).not.toHaveBeenCalled();
expect(response.text).toBe("plain answer");
});

it("titles the session after the first real user turn, not the continuation", () => {
    const store = makeStore();
    store.list = vi.fn(() => [
      {
        id: "session-1",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-02T00:00:00.000Z",
        provider: "openai",
        model: "model",
        history: [
          {
            role: "user" as const,
            content: "Continue with the work left by the children",
            unprompted: true as const,
          },
          { role: "assistant" as const, content: "nothing left to do" },
          { role: "user" as const, content: "real question" },
        ],
      },
    ]) as unknown as SessionStore["list"];
    const session = new SessionManager(makeConfig(), store);
    session.provider = new OpenAiProvider("https://api.example.com", "key", "model");
    session.providerName = "openai";
    session.model = "model";

    expect(session.listSessions()[0].title).toBe("real question");
  });
});

describe("SessionManager working directory", () => {
  const makeSession = (overrides: Record<string, unknown> = {}) =>
    new SessionManager(makeConfig({ autoCompact: false, ...overrides }), makeStore());

  it("announces the process directory in a new session", () => {
    const session = makeSession();
    session["applySystemPrompt"]();

    const system = session.history[0];

    expect(system.role).toBe("system");
    expect(system.content).toContain(`Working directory: ${process.cwd()}`);
  });

  it("prefers the configured workspace over the process directory", () => {
    const workspace = mkdtempSync(join(tmpdir(), "harness-workspace-"));
    const session = makeSession({ tools: { workspace } });
    session["applySystemPrompt"]();

    const system = session.history[0];

    expect(system.content).toContain(`Working directory: ${workspace}`);
    expect(system.content).not.toContain(`Working directory: ${process.cwd()}`);
    rmSync(workspace, { recursive: true, force: true });
  });

  it("does not duplicate the prompt when re-applied", () => {
    const session = makeSession();
    session["applySystemPrompt"]();
    const rest = [
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "ok" },
    ];
    session.history.push(...rest);
    session["applySystemPrompt"](true);

    const systemMessages = session.history.filter((message) => message.role === "system");

    expect(systemMessages).toHaveLength(1);
    expect(session.history[0].role).toBe("system");
    const lines = String(session.history[0].content).split("\n");
    expect(lines.filter((line) => line.startsWith("Working directory:"))).toHaveLength(1);
  });
});

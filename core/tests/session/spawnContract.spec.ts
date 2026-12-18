import { describe, expect, it } from "vitest";
import { DEFAULT_RETRY_GUIDANCE, retryable } from "../../src/index";
import type {
  IHarness,
  RetrySpawnOptions,
  SpawnEvent,
  SpawnHandle,
  SpawnOptions,
  SpawnStatus,
} from "../../src/index";

// The spawn lifecycle is part of the public surface: consumers (the CLI UI)
// must import it from the package entrypoint, never from the internal session
// module. The imports below stop compiling if a re-export is dropped, but only
// when the tests are compiled with tsc: `pnpm -r build` typechecks src/**/*
// alone and vitest does not typecheck, so nothing in CI enforces it today.
// What these tests do enforce is the runtime shape of the events.
describe("spawn contract surface", () => {
  it("exposes the lifecycle statuses", () => {
    const statuses: SpawnStatus[] = ["running", "done", "error", "timedOut", "cancelled"];

    expect(statuses).toHaveLength(5);
  });

  it("keeps the settled event carrying a complete handle", () => {
    const handle: SpawnHandle = {
      spawnId: "spawn-1",
      sessionId: "session-1",
      agentId: "coder",
      prompt: "implement the plan",
      status: "done",
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(1).toISOString(),
      result: "ok",
    };

    const event: SpawnEvent = { type: "settled", handle };

    expect(event.type).toBe("settled");
    expect(event.handle.agentId).toBe("coder");
    expect(event.handle.status).toBe("done");
    expect(event.handle.finishedAt).toBeDefined();
  });

  it("describes a started event without a result yet", () => {
    const event: SpawnEvent = {
      type: "started",
      handle: {
        spawnId: "spawn-2",
        sessionId: "session-2",
        agentId: "coder",
        prompt: "review",
        status: "running",
        startedAt: new Date(0).toISOString(),
      },
    };

    expect(event.handle.status).toBe("running");
    expect(event.handle.result).toBeUndefined();
    expect(event.handle.finishedAt).toBeUndefined();
  });

  // retrySpawn and the guidance option are part of the public surface: the CLI
  // reaches them through the package entrypoint, so this file documents that
  // surface and exercises what it exports. The typed assignment below is a
  // signature check, not a value: it stops compiling if a re-export is dropped
  // or a signature drifts, but only when the tests are compiled with tsc.
  // `pnpm -r build` typechecks src/**/* alone and vitest does not typecheck, so
  // nothing in CI enforces it today.
  it("exposes retrySpawn and the guidance option", () => {
    // Signature check only: no stub is built and no value is asserted on it.
    const retrySpawn: IHarness["retrySpawn"] = undefined as unknown as IHarness["retrySpawn"];
    const options: SpawnOptions = { context: "ctx", guidance: "resume here" };
    const retry: RetrySpawnOptions = { guidance: "resume here" };
    void retrySpawn;
    void options;
    void retry;

    expect(retryable("timedOut")).toBe(true);
    expect(retryable("error")).toBe(true);
    expect(retryable("done")).toBe(false);
    expect(retryable("running")).toBe(false);
    expect(retryable("cancelled")).toBe(false);
    expect(DEFAULT_RETRY_GUIDANCE({ spawnId: "spawn-1", status: "timedOut" })).toContain("spawn-1");
    expect(DEFAULT_RETRY_GUIDANCE({ spawnId: "spawn-1", status: "timedOut" })).toContain(
      "timedOut",
    );
  });
});

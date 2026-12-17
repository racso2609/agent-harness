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
// module. These tests fail to typecheck if the re-exports are dropped, and fail
// at runtime if the event shape drifts.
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
  // reaches them through the package entrypoint. This case fails to typecheck if
  // either re-export is dropped, which is the whole point of the file.
  it("exposes retrySpawn and the guidance option", () => {
    // Typed through the interface, so a wrong signature breaks the build here
    // and not in the CLI that calls it.
    const retrySpawn: IHarness["retrySpawn"] = (spawnId, options) => ({
      spawnId,
      sessionId: "session-1",
      agentId: "coder",
      prompt: "implement the plan",
      status: "running",
      startedAt: new Date(0).toISOString(),
      guidance: options?.guidance,
    });
    const options: SpawnOptions = { context: "ctx", guidance: "resume here" };
    const retry: RetrySpawnOptions = { guidance: "resume here" };
    const handle = retrySpawn("spawn-2", retry);

    expect(handle.guidance).toBe("resume here");
    expect(options.guidance).toBe("resume here");
    expect(DEFAULT_RETRY_GUIDANCE({ spawnId: "spawn-1", status: "timedOut" })).toContain("spawn-1");
    expect(retryable("timedOut")).toBe(true);
    expect(retryable("done")).toBe(false);
  });
});

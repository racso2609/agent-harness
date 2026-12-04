import { describe, expect, it } from "vitest";
import {
  formatSpawnOutcome,
  formatTurnOutcome,
  MAX_OUTCOME_CHARS,
  oneLine,
} from "../../src/ui/outcome";

const handle = (overrides: Record<string, unknown> = {}) => ({
  spawnId: "spawn-1",
  agentId: "coder",
  status: "done",
  ...overrides,
});

describe("oneLine", () => {
  it("collapses newlines and repeated spaces into one line", () => {
    expect(oneLine("first\n\nsecond third\tfourth")).toBe("first second third fourth");
  });

  it("truncates a long text with an ellipsis", () => {
    const text = "a".repeat(MAX_OUTCOME_CHARS + 50);
    const result = oneLine(text);

    expect(result).toHaveLength(MAX_OUTCOME_CHARS + 1);
    expect(result.endsWith("…")).toBe(true);
  });

  it("leaves a short text untouched", () => {
    expect(oneLine("short")).toBe("short");
  });
});

describe("formatSpawnOutcome", () => {
  it("reports the result of a done child", () => {
    expect(formatSpawnOutcome(handle({ result: "all tests pass" }))).toBe(
      "spawn spawn-1 done (coder): all tests pass",
    );
  });

  it("truncates a long result to one readable line", () => {
    const result = formatSpawnOutcome(handle({ result: "x".repeat(500) }));

    expect(result).toContain("…");
    expect(result.length).toBeLessThan(MAX_OUTCOME_CHARS + 60);
    expect(result).not.toContain("\n");
  });

  it("collapses newlines in the result", () => {
    expect(formatSpawnOutcome(handle({ result: "line one\nline two" }))).toBe(
      "spawn spawn-1 done (coder): line one line two",
    );
  });

  it("says so when a done child produced no output", () => {
    expect(formatSpawnOutcome(handle({ result: "" }))).toBe(
      "spawn spawn-1 done (coder): (no output)",
    );
    expect(formatSpawnOutcome(handle({ result: " \n " }))).toBe(
      "spawn spawn-1 done (coder): (no output)",
    );
    expect(formatSpawnOutcome(handle())).toBe("spawn spawn-1 done (coder): (no output)");
  });

  it("reports the error of a failed child", () => {
    expect(formatSpawnOutcome(handle({ status: "error", error: "provider down" }))).toBe(
      "spawn spawn-1 error (coder): provider down",
    );
  });

  it("reports a timed out child with its error", () => {
    expect(formatSpawnOutcome(handle({ status: "timedOut", error: "Spawn timed out" }))).toBe(
      "spawn spawn-1 timedOut (coder): Spawn timed out",
    );
  });

  it("falls back to unknown error when the child failed silently", () => {
    expect(formatSpawnOutcome(handle({ status: "error" }))).toBe(
      "spawn spawn-1 error (coder): unknown error",
    );
    expect(formatSpawnOutcome(handle({ status: "error", error: " " }))).toBe(
      "spawn spawn-1 error (coder): unknown error",
    );
  });
});

describe("formatTurnOutcome", () => {
  it("says nothing when the turn completed", () => {
    expect(formatTurnOutcome({ status: "completed", pending: [] })).toBe("");
  });

  it("says nothing without an outcome", () => {
    expect(formatTurnOutcome(undefined)).toBe("");
  });

  it("says nothing when completed with an empty pending list", () => {
    expect(formatTurnOutcome({ status: "completed", pending: [], next: "ignored" })).toBe("");
  });

  it("reports a tool error with its pending tools and next step", () => {
    const text = formatTurnOutcome({
      status: "toolError",
      pending: ["shell", "read_file"],
      next: "Review the failing tool output and retry.",
    });

    expect(text).toBe(
      "turn failed · pending: shell, read_file · next: Review the failing tool output and retry.",
    );
  });

  it("reports an incomplete turn with its pending work and next step", () => {
    const text = formatTurnOutcome({
      status: "incomplete",
      pending: ["summarize"],
      next: "Review the failing tool output and retry.",
    });

    expect(text).toBe(
      "turn incomplete · pending: summarize · next: Review the failing tool output and retry.",
    );
  });

  it("omits the next step when the outcome has none", () => {
    const text = formatTurnOutcome({ status: "toolError", pending: ["shell"] });

    expect(text).toBe("turn failed · pending: shell");
  });
});

describe("formatTurnOutcome while the session continues alone", () => {
  it("says the session goes on when another turn is queued", () => {
    const text = formatTurnOutcome(
      { status: "incomplete", pending: ["summarize"], next: "Review the child report." },
      true,
    );

    expect(text).toBe(
      "turn incomplete · pending: summarize · next: Review the child report. · session continues on its own",
    );
  });

  it("keeps the silence of a completed automatic turn", () => {
    // The answer already tells what happened and the next turn closes in its
    // place: the notice would only repeat it.
    expect(formatTurnOutcome({ status: "completed", pending: [] }, true)).toBe("");
  });

  it("closes the last turn of the chain like any other turn", () => {
    // Nothing is queued after it, so announcing the session goes on would be a
    // lie. This text is the same one an intermediate turn produces, only
    // without CONTINUING_ALONE_NOTICE: the difference is the notice, not
    // the format.
    const text = formatTurnOutcome(
      { status: "incomplete", pending: ["summarize"], next: "Review the child report." },
      false,
    );

    expect(text).toBe("turn incomplete · pending: summarize · next: Review the child report.");
  });

  it("says the session goes on after a failed turn too", () => {
    // The notice is not tied to the incomplete status: it follows `more`.
    const text = formatTurnOutcome({ status: "toolError", pending: ["shell"] }, true);

    expect(text).toBe("turn failed · pending: shell · session continues on its own");
  });
});

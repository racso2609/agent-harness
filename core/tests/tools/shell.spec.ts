import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ShellTool } from "../../src/tools/shell";
import type { ApprovalDecision, ToolContext } from "../../src/tools/Tool";

const dirs: string[] = [];

const makeWorkspace = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-shell-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const makeContext = (
  decision: ApprovalDecision = "allow",
  onOutput?: (chunk: string) => void,
): ToolContext => ({
  cwd: process.cwd(),
  sessionId: "session",
  approve: async () => decision,
  onOutput,
});

describe("ShellTool", () => {
  it("runs a command and returns stdout and the exit code", async () => {
    const tool = new ShellTool();

    const result = await tool.execute(makeContext(), {
      command: "echo hello",
    });

    expect(result.isError).toBe(false);
    expect(result.output).toContain("exitCode: 0");
    expect(result.output).toContain("hello");
  });

  it("does not execute when approval is denied", async () => {
    const tool = new ShellTool();

    const result = await tool.execute(makeContext("deny"), {
      command: "echo hello",
    });

    expect(result).toEqual({
      output: "Command rejected by the user",
      isError: true,
    });
  });

  it("rejects missing commands", async () => {
    const tool = new ShellTool();

    await expect(tool.execute(makeContext(), {})).rejects.toThrow(
      "shell expects a non-empty 'command' string",
    );
  });
});

describe("ShellTool limits", () => {
  it("keeps the tail of the output and writes the full log", async () => {
    const cwd = makeWorkspace();
    const tool = new ShellTool({ maxOutputBytes: 1024 });

    const result = await tool.execute(
      { ...makeContext(), cwd },
      { command: `node -e "process.stdout.write('a'.repeat(65536) + 'TAIL')"` },
    );

    expect(result.isError).toBe(false);
    expect(result.output).toContain("TAIL");
    expect(result.output).toContain("[output truncated]");
    expect(result.logPath).toEqual(expect.any(String));
    const log = fs.readFileSync(result.logPath!, "utf8");
    expect(log).toHaveLength(65_540);
    expect(log.endsWith("TAIL")).toBe(true);
  });

  it("reports an explicit abort as cancelled, not timed out", async () => {
    const cwd = makeWorkspace();
    const tool = new ShellTool({ timeoutMs: 5_000, killGraceMs: 20 });
    const controller = new AbortController();

    const pending = tool.execute(
      { ...makeContext(), cwd, signal: controller.signal },
      { command: "sleep 5" },
    );
    setTimeout(() => controller.abort(), 30);
    const result = await pending;

    expect(result.reason).toBe("cancelled");
    expect(result.isError).toBe(true);
    expect(result.output).toContain("Command cancelled");
    expect(result.output).not.toContain("Command timed out");
  });

  it("reports a timeout with its own reason", async () => {
    const cwd = makeWorkspace();
    const tool = new ShellTool({ timeoutMs: 50, killGraceMs: 20 });

    const result = await tool.execute({ ...makeContext(), cwd }, { command: "sleep 5" });

    expect(result.reason).toBe("timeout");
    expect(result.isError).toBe(true);
    expect(result.output).toContain("Command timed out after 50ms");
  });
});

describe("ShellTool live output", () => {
  it("streams the command output through onOutput", async () => {
    const chunks: string[] = [];
    const tool = new ShellTool({ outputThrottleMs: 0 });

    await tool.execute(
      makeContext("allow", (chunk) => chunks.push(chunk)),
      {
        command: "printf 'alpha\\nbeta\\n'",
      },
    );

    const streamed = chunks.join("");
    expect(streamed).toContain("alpha");
    expect(streamed).toContain("beta");
  });

  it("works without onOutput and keeps the buffered result", async () => {
    const tool = new ShellTool({ outputThrottleMs: 0 });

    const result = await tool.execute(makeContext(), {
      command: "printf 'gamma\\n'",
    });

    expect(result.isError).toBe(false);
    expect(result.output).toContain("gamma");
  });

  it("does not truncate the streamed chunks", async () => {
    const chunks: string[] = [];
    // The result is capped at 16 bytes, but the live stream is not.
    const tool = new ShellTool({ outputThrottleMs: 0, maxOutputBytes: 16 });

    const result = await tool.execute(
      makeContext("allow", (chunk) => chunks.push(chunk)),
      { command: "printf '0123456789abcdefghij\\n'" },
    );

    expect(result.output).toContain("[output truncated]");
    expect(chunks.join("")).toContain("abcdefghij");
  });

  it("coalesces chunks within the throttle window", async () => {
    const chunks: string[] = [];
    // A long window means everything lands in the single flush at exit.
    const tool = new ShellTool({ outputThrottleMs: 60_000 });

    await tool.execute(
      makeContext("allow", (chunk) => chunks.push(chunk)),
      {
        command: "printf 'one\\ntwo\\n'",
      },
    );

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain("one");
    expect(chunks[0]).toContain("two");
  });
});

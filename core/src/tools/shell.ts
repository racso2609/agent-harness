import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import nodePath from "node:path";
import { killProcessTree, KILL_GRACE_MS } from "@/mcp/killTree";
import { HARNESS_DIR_NAME } from "./paths";
import { classifyCommand, isDeniedCommand } from "./shellPolicy";
import type { Tool, ToolContext, ToolResult } from "./Tool";

interface ShellOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  // Grace period between SIGTERM and SIGKILL.
  killGraceMs?: number;
  // Minimum gap between live output chunks. 0 disables throttling.
  outputThrottleMs?: number;
}

// Picks the shell to spawn: the user's login shell when it looks usable,
// otherwise `bash` from the PATH (POSIX fallback). Commands run as
// `shell -lc "<command>"`, so any POSIX shell works.
const resolveShell = (): string => {
  const configured = process.env.SHELL;
  if (configured && configured.trim()) return configured;
  return process.platform === "win32" ? "bash" : "/bin/bash";
};

// Only pass variables that are safe/useful for commands. Keeps provider
// credentials (API keys, tokens) out of child processes.
const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "USER",
  "LOGNAME",
];

const safeEnv = (): NodeJS.ProcessEnv => {
  const entries = SAFE_ENV_KEYS.flatMap((key) => {
    const value = process.env[key];
    return value ? [[key, value] as const] : [];
  });

  return Object.fromEntries(entries);
};

class ShellTool implements Tool {
  name = "shell";
  description = "Run a shell command in the workspace and return its stdout, stderr and exit code.";
  parameters = {
    type: "object" as const,
    properties: {
      command: {
        type: "string" as const,
        description: "Shell command to execute.",
      },
    },
    required: ["command"],
    additionalProperties: false,
  };

  protected timeoutMs: number;
  protected maxOutputBytes: number;
  protected killGraceMs: number;
  protected outputThrottleMs: number;

  constructor(options: ShellOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxOutputBytes = Math.max(1, options.maxOutputBytes ?? 32_768);
    this.killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
    this.outputThrottleMs = options.outputThrottleMs ?? 100;
  }

  async execute(ctx: ToolContext, args: unknown): Promise<ToolResult> {
    const input = args as { command?: unknown } | null | undefined;
    if (typeof input?.command !== "string" || !input.command.trim()) {
      throw new Error("shell expects a non-empty 'command' string");
    }

    const command = input.command;
    if (isDeniedCommand(command)) {
      return {
        output: `Command refused by policy: ${command}`,
        isError: true,
      };
    }

    const decision = await ctx.approve({
      tool: this.name,
      kind: classifyCommand(command),
      subject: command,
    });
    if (decision === "deny") {
      return { output: "Command rejected by the user", isError: true };
    }

    return this.run(ctx, command);
  }

  protected run(ctx: ToolContext, command: string): Promise<ToolResult> {
    return new Promise((resolve) => {
      const logPath = this.logPath(ctx, randomUUID());
      let logStream: fs.WriteStream | undefined;
      try {
        fs.mkdirSync(nodePath.dirname(logPath), { recursive: true });
        logStream = fs.createWriteStream(logPath, { flags: "w" });
        logStream.on("error", () => {
          logStream = undefined;
        });
      } catch {
        logStream = undefined;
      }

      const child = spawn(resolveShell(), ["-lc", command], {
        cwd: ctx.cwd,
        env: safeEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        // Run in its own process group so the whole tree can be killed.
        // Not available on win32, where kill(-pid) is a no-op.
        detached: process.platform !== "win32",
      });

      let stdout = "";
      let stderr = "";
      let truncated = false;
      let timedOut = false;
      let cancelled = false;
      let settled = false;
      let killStarted = false;

      // Live stream to the UI. Chunks are coalesced per window so a chatty
      // command does not flood the renderer; the final result still carries the
      // (possibly truncated) full output.
      let pending = "";
      let lastEmit = 0;
      const emitOutput = (chunk: string) => {
        if (!ctx.onOutput || !chunk) return;

        pending += chunk;

        const now = Date.now();
        if (now - lastEmit < this.outputThrottleMs) return;

        lastEmit = now;
        const payload = pending;
        pending = "";
        ctx.onOutput(payload);
      };

      // Flushes whatever is still buffered when the command ends.
      const flushOutput = () => {
        if (!ctx.onOutput || !pending) return;

        const payload = pending;
        pending = "";
        ctx.onOutput(payload);
      };

      const writeLog = (chunk: string) => {
        logStream?.write(chunk);
      };

      const append = (current: string, chunk: string) => {
        if (!chunk) return current;

        if (chunk.length >= this.maxOutputBytes) {
          truncated = true;
          return chunk.slice(chunk.length - this.maxOutputBytes);
        }

        const combined = current + chunk;
        if (combined.length > this.maxOutputBytes) {
          truncated = true;
          return combined.slice(combined.length - this.maxOutputBytes);
        }

        return combined;
      };

      const kill = () => {
        if (!child.pid || killStarted) return;

        killStarted = true;
        void killProcessTree(child.pid, undefined, this.killGraceMs);
      };

      const onAbort = () => {
        cancelled = true;
        kill();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, this.timeoutMs);

      ctx.signal?.addEventListener("abort", onAbort);
      if (ctx.signal?.aborted) onAbort();

      const finish = (result: ToolResult) => {
        flushOutput();
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);

        const finalResult = logStream ? { ...result, logPath } : result;
        let done = false;
        const settle = () => {
          if (done) return;
          done = true;
          resolve(finalResult);
        };

        if (logStream) {
          logStream.once("error", settle);
          logStream.end(settle);
        } else {
          settle();
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout = append(stdout, text);
        writeLog(text);
        emitOutput(text);
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stderr = append(stderr, text);
        writeLog(text);
        emitOutput(text);
      });

      child.on("error", (err) => {
        finish({ output: `Failed to start command: ${err.message}`, isError: true });
      });

      child.on("close", (code, signal) => {
        const reason = timedOut ? "timeout" : cancelled ? "cancelled" : "exit";
        const parts: string[] = [];

        if (reason === "timeout") {
          parts.push(`Command timed out after ${this.timeoutMs}ms`);
        } else if (reason === "cancelled") {
          parts.push("Command cancelled");
        }

        parts.push(`exitCode: ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}`);
        if (stdout) parts.push(`stdout:\n${stdout}`);
        if (stderr) parts.push(`stderr:\n${stderr}`);
        if (truncated) {
          parts.push("[output truncated]");
          if (logStream) parts.push(`Full log: ${logPath}`);
        }

        finish({
          output: parts.join("\n"),
          isError: reason !== "exit" || (code ?? 1) !== 0,
          reason,
        });
      });
    });
  }

  protected logPath(ctx: ToolContext, id: string): string {
    const session = ctx.sessionId.replace(/[^A-Za-z0-9._-]/g, "_") || "session";
    return nodePath.join(ctx.cwd, HARNESS_DIR_NAME, "artifacts", session, `shell-${id}.log`);
  }
}

export { ShellTool };
export type { ShellOptions };

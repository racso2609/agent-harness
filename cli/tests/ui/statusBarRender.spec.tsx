// The status bar is one row, always (R6).
//
// `STATUS_ROWS` charges the transcript one row for the bar. Ink does not clip
// text, it wraps it, so a bar longer than the terminal took a second row and
// pushed the transcript out of shape. These mount the real App and count the
// rows the bar really paints.

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { render } from "ink";
import { App, type TuiLine, type TuiState } from "../../src/ui/tui/App";
import { STATUS_ROWS } from "../../src/ui/tui/viewport";
import { formatStatusBar } from "../../src/ui/statusBar";
import { resolveTheme } from "../../src/ui/tui/theme";

const fakeStdin = () => {
  const stream = new PassThrough() as PassThrough & Record<string, unknown>;
  stream.isTTY = true;
  stream.setRawMode = () => {};
  stream.ref = () => {};
  stream.unref = () => {};
  return stream;
};

const fakeStdout = (rows: number, columns: number) => {
  const chunks: string[] = [];
  const stream = new PassThrough() as PassThrough & Record<string, unknown>;
  stream.isTTY = true;
  stream.rows = rows;
  stream.columns = columns;
  const write = stream.write.bind(stream);
  stream.write = ((chunk: string) => {
    chunks.push(chunk);
    return write(chunk);
  }) as typeof stream.write;
  return { stream, chunks };
};

// Last complete frame, ANSI-stripped. Mouse reports go first: the "<" of a
// report is the code point the borders are drawn with.
const frameOf = (chunks: string[]): string => {
  const raw = chunks.join("").replace(/\u001b\[<\d+;\d+;\d+[Mm]/g, "");
  const erase = raw.lastIndexOf("\u001b[2K");
  const last = erase === -1 ? raw : raw.slice(erase + "\u001b[2K".length);

  return last.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
};

const mount = (lines: TuiLine[], rows: number, columns: number, status: TuiState["status"]) => {
  const stdin = fakeStdin();
  const { stream: stdout, chunks } = fakeStdout(rows, columns);
  const state: TuiState = {
    lines,
    status,
    spawns: [],
    history: [],
    theme: resolveTheme(),
    expanded: new Set<number>(),
  };
  const instance = render(
    <App
      state={state}
      onSubmit={() => {}}
      onExit={() => {}}
      onDecision={() => {}}
      onToggle={() => {}}
      onToggleAll={() => {}}
    />,
    {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );

  return {
    stdin,
    frame: () => frameOf(chunks),
    unmount: () => instance.unmount(),
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

// Every field set and long: the worst bar the snapshot can produce.
const BUSY: TuiState["status"] = {
  sessionId: "session-c2ba4fa1-d2fe-4a7b-9c3d-001122334455",
  provider: "openai-compatible",
  model: "gpt-very-long-model-name",
  agent: "reviewer-of-many-things",
  tokens: 1_234_567,
  costUsd: 12.3456,
  contextTokens: 512_000,
  contextWindow: 1_000_000,
  contextUsage: 0.98,
  autoCompact: true,
  autoCompactThreshold: 60,
};

// The input box is the last *boxed* panel, so the bar is the single non-blank
// row under its bottom border. A bar that wrapped would leave its continuation
// under that border line too, which is what the assertions count.
const barRows = (frame: string): string[] => {
  const lines = frame.split("\n");
  let bottom = -1;

  for (let index = 0; index < lines.length; index++) {
    if (lines[index]!.includes("╰")) bottom = index;
  }

  return lines.slice(bottom + 1).filter((line) => line.trim().length > 0);
};

describe("the status bar", () => {
  it("never takes more than the row it is charged for", async () => {
    // The bar built from BUSY is far wider than the terminal, so an unwrapped bar
    // is impossible here: the point is that it does not overflow its row.
    expect(formatStatusBar(BUSY).length).toBeGreaterThan(40);

    const app = mount([{ role: "notice", text: "hello" }], 24, 40, BUSY);

    await settle();
    const frame = app.frame();
    app.unmount();

    const bar = barRows(frame);

    // One bar row, and nothing wrapped under it.
    expect(bar).toHaveLength(STATUS_ROWS);
    // The whole frame still fits the terminal: a wrapped bar would add a row and
    // push the last line out of it.
    expect(frame.split("\n").filter((line) => line.length > 0)).toHaveLength(24);
    for (const row of frame.split("\n")) expect(row.length).toBeLessThanOrEqual(40);
  });

  it("cuts the bar to the columns instead of wrapping it", async () => {
    // Truncating with an ellipsis is what keeps it on ONE row; a bar that simply
    // overflowed would be wrapped by ink and take a second row. On a narrow
    // terminal the bar is a prefix of the full line, so the cut must be visible.
    const full = formatStatusBar(BUSY);
    const app = mount([{ role: "notice", text: "hello" }], 24, 40, BUSY);

    await settle();
    const frame = app.frame();
    app.unmount();

    const bar = barRows(frame);

    expect(bar).toHaveLength(STATUS_ROWS);
    expect(bar[0]!.length).toBeLessThanOrEqual(40);
    expect(bar[0]!.trim()).toMatch(/…$/);
    expect(full.startsWith(bar[0]!.trim().slice(0, -1))).toBe(true);
  });

  it("keeps one row on a terminal wide enough for the whole bar", async () => {
    const app = mount([{ role: "notice", text: "hello" }], 24, 120, BUSY);

    await settle();
    const frame = app.frame();
    app.unmount();

    const bar = barRows(frame);

    expect(bar).toHaveLength(STATUS_ROWS);
    expect(bar[0]).toContain("c2ba4fa1");
  });

  it("keeps one row when the snapshot has nothing to say", async () => {
    // The bar falls back to "ready", which still costs its one row.
    const app = mount([{ role: "notice", text: "hello" }], 24, 40, {});

    await settle();
    const frame = app.frame();
    app.unmount();

    expect(barRows(frame)).toHaveLength(STATUS_ROWS);
  });
});

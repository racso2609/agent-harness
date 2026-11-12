// The scroll model has its own pure tests; these mount the real App on ink and
// assert what the pane paints. Two bugs lived only here: Yoga shrinking rows
// when the content overflowed (lines vanished and overlapped) and the first row
// of the window being painted from its top instead of from the cut point. A
// pure test cannot see either, because they are facts about the render.
//
// The second group pins the "slice" behaviour of the window (R1: the rows below
// the bottom of the window are cut too), the foot of a long answer (R2) and
// ctrl+e (R5). They assert the expected behaviour, so a red one is a bug report:
// never relax them to make them pass.

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { render } from "ink";
import { App, type TuiLine, type TuiState } from "../../src/ui/tui/App";
import { MarkdownStream, type StreamDocument } from "../../src/ui/tui/markdown";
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

// ANSI-stripped text of the most recent complete frame. Counting on a "ready"
// after the last one does not work: the TUI also writes its mouse-mode
// sequences on mount and ink flushes them as their own chunks, so how many
// "ready" segments there are is not a fact about the frame. What is stable is
// the transcript panel itself: the frame is the last panel, borders included.
const frameOf = (chunks: string[]): string => {
  // SGR mouse reports go first, and before anything is stripped: the "<" of a
  // report such as ESC [ <64;10;10M is code point U+256D, the same one the
  // borders are drawn with, so a report left in the text passes for a border.
  const raw = chunks.join("").replace(/\u001b\[<\d+;\d+;\d+[Mm]/g, "");
  // Ink does not repaint the screen, it erases a line at a time and writes only
  // what changed, so the output holds every frame the app ever painted and the
  // last complete one begins at the last erase. Counting "ready" segments does
  // not work here: the mouse-mode sequences written on mount are flushed as
  // chunks of their own and change how many segments there are.
  const erase = raw.lastIndexOf("\u001b[2K");
  const last = erase === -1 ? raw : raw.slice(erase + "\u001b[2K".length);

  return last.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
};

const notices = (labels: string[]): TuiLine[] =>
  labels.map((text) => ({ role: "notice" as const, text }));

const mount = (lines: TuiLine[], rows = 20, columns = 30) => {
  const stdin = fakeStdin();
  const { stream: stdout, chunks } = fakeStdout(rows, columns);
  const state: TuiState = {
    lines,
    status: {},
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

// One wheel notch up, as a terminal reports it under `?1006`, and ctrl+e as ink
// hands it to `useInput`.
const WHEEL_UP = "\u001b[<64;10;10M";
const CTRL_E = "\u0005";

describe("the transcript pane", () => {
  it("keeps the newest lines of a tall entry visible at the bottom", async () => {
    const rows = Array.from({ length: 12 }, (_, index) => `row${String(index).padStart(2, "0")}`);
    const app = mount([{ role: "user", text: rows.join("\n") }, ...notices(["tail"])]);

    await settle();
    const frame = app.frame();
    app.unmount();

    // The pane is six rows; the bottom must show the end of the entry, not its
    // first lines, which is what a shrink/clip from the top would paint.
    expect(frame).toContain("row11");
    expect(frame).not.toContain("row00");
    expect(frame).not.toContain("row01");
  });

  it("clips the top of a tall entry instead of overlapping the row below", async () => {
    const rows = Array.from({ length: 12 }, (_, index) => `row${String(index).padStart(2, "0")}`);
    const app = mount([{ role: "user", text: rows.join("\n") }, ...notices(["a", "b"])]);

    await settle();
    // Scroll up until the window starts inside the tall entry.
    for (let i = 0; i < 4; i++) app.stdin.write("\u001b[A");
    await settle();
    const frame = app.frame();
    app.unmount();

    const lines = frame.split("\n").filter((line) => line.includes("│"));
    // No painted row may carry two entries: that is the Yoga shrink overlap.
    for (const line of lines) {
      expect(line).not.toMatch(/row\d\d.*[a-z]/i);
    }
    // The visible window moved, so the first lines are gone.
    expect(frame).not.toContain("row00");
  });

  it("moves three lines per wheel notch and leaves the draft empty", async () => {
    const labels = Array.from({ length: 40 }, (_, index) => `r${String(index).padStart(2, "0")}`);
    const app = mount(notices(labels));

    await settle();
    expect(app.frame()).toContain("r39");

    app.stdin.write("\u001b[<64;10;10M");
    await settle();
    const frame = app.frame();
    app.unmount();

    expect(frame).not.toContain("r39");
    expect(frame).toContain("r35");
    // A mouse report must not leak into the input box as typed text.
    expect(frame).not.toContain("64;10");
  });
});

describe("the transcript window", () => {
  // R1. The window is a slice of the transcript, so a tall entry can be seen from
  // its middle: the rows above the top of the window are cut, and so are the rows
  // below its bottom. Only `cutTop` was ever applied, so the pane painted the end
  // of the entry and pushed everything below out of the viewport.
  it("paints the requested slice, not the end of the entry in it", async () => {
const rows = Array.from({ length: 40 }, (_, index) => `row${String(index).padStart(2, "0")}`);
const app = mount([{ role: "user", text: rows.join("\n") }, ...notices(["tail"])]);

await settle();
// Measured geometry: the pane is ten rows and the transcript measures 42 lines
// (the 40 rows, the notice and its gap), so the largest scroll offset is 32.
// Six notches of three lines plus two single-line arrows give offset 20, which
// puts the window on row12..row21: the middle of the entry, far from both ends.
for (let i = 0; i < 6; i++) app.stdin.write(WHEEL_UP);
for (let i = 0; i < 2; i++) app.stdin.write("\u001b[A");
await settle();
const frame = app.frame();
app.unmount();

// The requested slice is exactly what is painted.
expect(frame).toContain("row12");
expect(frame).toContain("row21");
// The head of the entry is above the window. Painting it means `cutTop` was
// ignored and the pane started the entry from its first line.
expect(frame).not.toContain("row00");
expect(frame).not.toContain("row11");
// The tail of the entry is below the window. Painting it means `cutBottom` was
// ignored, which is the defect this case was written for: the pane painted the
// end of the entry and pushed everything below it out of the viewport.
expect(frame).not.toContain("row23");
expect(frame).not.toContain("row39");
// The short entry below is outside the window too.
expect(frame).not.toContain("tail");
});

// R1 at the other end of the cut. Home maps to `{ kind: "top" }`, i.e. offset
// 32; there the window is the head of the entry, so the assertion mirrors the
// one above: the slice's own rows are painted and the entry's foot is not.
it("paints the head of the entry at the top limit, not its foot", async () => {
const rows = Array.from({ length: 40 }, (_, index) => `row${String(index).padStart(2, "0")}`);
const app = mount([{ role: "user", text: rows.join("\n") }, ...notices(["tail"])]);

await settle();
app.stdin.write("\u001b[H");
await settle();
const frame = app.frame();
app.unmount();

expect(frame).toContain("row00");
expect(frame).toContain("row09");
expect(frame).not.toContain("row10");
expect(frame).not.toContain("row39");
expect(frame).not.toContain("tail");
});

// R2. A long answer must be readable to its end. The window is kept in sync with
  // the measurement, so the answer cannot be clipped at its foot.
  it("shows the last word of a long, wrapping answer", async () => {
    // Words chosen so the paragraph has to wrap on word boundaries: no word is a
    // prefix of another, so a cut word cannot pass for the final one.
    const dict = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo",
      "foxtrot",
      "golf",
      "hotel",
      "india",
      "juliet",
      "kilo",
      "lima",
      "mike",
      "november",
      "oscar",
      "papa",
      "quebec",
      "romeo",
      "sierra",
      "tango",
      "uniform",
      "victor",
      "whiskey",
      "xray",
      "yankee",
      "zulu",
    ];
    const paragraph = (seed: number, count: number) =>
      Array.from({ length: count }, (_, index) => dict[(seed + index * 5) % dict.length]!).join(
        " ",
      );
    const FINAL_WORD = "TEND";

    const stream = new MarkdownStream();
    for (let index = 0; index < 6; index++) stream.push(`${paragraph(index * 3, 16)}\n\n`);
    stream.push(`last line closes with ${FINAL_WORD}\n\n`);
    const doc: StreamDocument = stream.finish();

    // 60 columns leave 50 for the text, which wraps these paragraphs several times.
    const app = mount(
      [
        { role: "user", text: "please summarise the conversation" },
        { role: "answer", doc },
      ],
      24,
      60,
    );

    await settle();
    const frame = app.frame();
    app.unmount();

    expect(frame).toContain(FINAL_WORD);
    for (const row of frame.split("\n")) expect(row.length).toBeLessThanOrEqual(60);
  });

  it("shows the last line after a long code block", async () => {
    const code = Array.from(
      { length: 40 },
      (_, index) => `const value${index} = compute(${index});`,
    );
    const stream = new MarkdownStream();
    stream.push("Here is the code:\n\n```ts\n");
    stream.push(`${code.join("\n")}\n`);
    stream.push("```\n\n");
    const FINAL_WORD = "TEND";
    stream.push(`done with ${FINAL_WORD}`);
    const doc = stream.finish();

    const app = mount(
      [
        { role: "user", text: "show me the code" },
        { role: "answer", doc },
      ],
      24,
      60,
    );

    await settle();
    const frame = app.frame();
    app.unmount();

    // The closing paragraph is the newest thing in the transcript, so it must be
    // the thing in sight.
    expect(frame).toContain(FINAL_WORD);
    expect(frame).toContain("value39");
    for (const row of frame.split("\n")) expect(row.length).toBeLessThanOrEqual(60);
  });

  it("paints a short answer followed by notices in full", async () => {
    const stream = new MarkdownStream();
    stream.push("All good.\n\n");
    const doc = stream.finish();

    const app = mount(
      [
        { role: "user", text: "is it done?" },
        { role: "answer", doc },
        ...notices(["turn finished", "spawned child-1"]),
      ],
      24,
      60,
    );

    await settle();
    const frame = app.frame();
    app.unmount();

    expect(frame).toContain("All good.");
    expect(frame).toContain("turn finished");
    expect(frame).toContain("spawned child-1");
    for (const row of frame.split("\n")) expect(row.length).toBeLessThanOrEqual(60);
  });

  // R5. ctrl+e is the "back to the bottom" key of every pager; the pane has to
  // react to it the way a pager does.
  it("returns to the bottom of the transcript on ctrl+e", async () => {
    const labels = Array.from({ length: 40 }, (_, index) => `r${String(index).padStart(2, "0")}`);
    const app = mount(notices(labels));

    await settle();
    app.stdin.write(WHEEL_UP);
    app.stdin.write(WHEEL_UP);
    await settle();
    app.stdin.write(CTRL_E);
    await settle();
    const frame = app.frame();
    app.unmount();

    expect(frame).toContain("r39");
  });
});

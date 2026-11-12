// Measurement and painting must agree (R3).
//
// The pane reserves a number of rows for an entry and then paints it. When the
// two disagree the reservation is larger than what is painted, so scrolling
// drifts and a long answer gets clipped at its foot. The invariant is the whole
// point of this file, so no number is copied from the current behaviour: what is
// compared is the rows the measurement reserves against the rows the painting
// criterion produces.
//
// The painting criterion is the word wrap of `layout.ts` (`wrapText`): a
// paragraph is painted word by word, so a hard, character-by-character split
// reserves fewer rows than it draws on every line that ends mid-word.
// `layout.ts` also resolves the same rows for the pane (`blockRows`), which is
// what the render actually turns into `<Text>` nodes.

import { describe, expect, it } from "vitest";
import { blockRows, wrapText } from "../../src/ui/tui/layout";
import { MarkdownStream } from "../../src/ui/tui/markdown";
import { measureEntries, heightOfText } from "../../src/ui/tui/scroll";

// Words whose natural width sits just above the widths under test, so wrapping
// happens on word boundaries (the interesting case) and not on one hard-split
// word.
const DICTIONARY = [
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

// A paragraph of at most `length` characters, cut on a word boundary so the
// text reads like prose and every gap is a single space.
const paragraph = (length: number): string => {
  let text = "";

  for (let index = 0; index < 64; index++) {
    const word = DICTIONARY[index % DICTIONARY.length]!;
    const next = text ? `${text} ${word}` : word;

    if (next.length > length) break;
    text = next;
  }

  return text;
};

const WIDTHS = Array.from({ length: 31 }, (_, index) => 10 + index);
const LENGTHS = Array.from({ length: 61 }, (_, index) => 20 + index);

// Only the pairs that really wrap: two answers of "one row because it fits"
// would agree whatever the measurement did.
const WRAPPING = WIDTHS.flatMap((width) =>
  LENGTHS.filter((length) => paragraph(length).length > width).map((length) => ({ width, length })),
);

interface Entry {
  role: "notice";
  text: string;
}

const context = (width: number) => ({
  width,
  running: false,
  expanded: new Set<number>(),
  textOf: (line: Entry) => line.text,
});

describe("measurement against painting", () => {
  it("reserves exactly the rows the word-wrap criterion paints", () => {
    // Collected so a failure names the widths that disagree instead of stopping at
    // the first one.
    const mismatches = WRAPPING.flatMap(({ width, length }) => {
      const text = paragraph(length);
      const measured = heightOfText(text, width);
      const painted = wrapText(text, width).length;

      return measured === painted
        ? []
        : [`${JSON.stringify(text)} @${width}: measured ${measured}, painted ${painted}`];
    });

    expect(WRAPPING.length).toBeGreaterThan(100);
    expect(mismatches).toEqual([]);
  });

  it("reserves the rows `blockRows` resolves for the same paragraph", () => {
    const mismatches = WRAPPING.flatMap(({ width, length }) => {
      const text = paragraph(length);
      const block = { kind: "paragraph" as const, spans: [{ text }] };
      const painted = blockRows(block, "answer", width).rows.length;
      const measured = heightOfText(text, width);

      return measured === painted
        ? []
        : [`${JSON.stringify(text)} @${width}: measured ${measured}, painted ${painted}`];
    });

    expect(mismatches).toEqual([]);
  });

  // The same invariant on the documents the app really measures: an answer is
  // flattened to plain text and wrapped, while the render paints one row per
  // `blockRows` row. A paragraph that has to wrap must count the same rows both
  // ways.
  it("reserves the rows an answer really paints", () => {
    const widths = [20, 27, 33, 40, 50, 61, 72, 80, 99];

    for (const width of widths) {
      for (const count of [3, 6, 10, 18, 30]) {
        const stream = new MarkdownStream();

        for (let index = 0; index < count; index++) {
          stream.push(`${paragraph(20 + ((index * 17) % 60))}\n\n`);
        }

        const { blocks } = stream.finish();
        // One flat string per block, joined the way the measurement walks an answer.
        const text = blocks.map((block) => blockRows(block, "answer", width).flat).join("\n");
        const painted = blocks.reduce(
          (sum, block) => sum + blockRows(block, "answer", width).rows.length,
          0,
        );

        expect(heightOfText(text, width)).toBe(painted);
      }
    }
  });

  it("measures a whole transcript the same way it wraps each entry", () => {
    for (const width of WIDTHS) {
      const lines: Entry[] = LENGTHS.slice(0, 12).map((length) => ({
        role: "notice" as const,
        text: paragraph(length),
      }));

      const { heights } = measureEntries(lines, context(width));

      for (const [index, line] of lines.entries()) {
        // The first entry of a transcript is flush; every other one carries the gap.
        const gap = index === 0 ? 0 : 1;
        const painted = Math.max(1, gap + wrapText(line.text, width).length);

        expect(heights[index]).toBe(painted);
      }
    }
  });

  it("reserves one row for an empty entry, which it paints as one row", () => {
    for (const width of WIDTHS) {
      expect(heightOfText("", width)).toBe(Math.max(1, wrapText("", width).length));
    }
  });
});

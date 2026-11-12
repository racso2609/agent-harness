// Width-aware layout for markdown blocks.
//
// Markdown has no idea how wide the terminal is, so a table with many columns
// or a long line would push the pane out of shape. These helpers compute what
// fits and cut cleanly, keeping the rules pure and testable.
//
// The same helpers also answer how many rows a block takes, and that answer is
// the one the scroll model charges to the pane. Measuring a block and painting
// it must not be two different pieces of arithmetic: when they were, the pane
// reserved fewer rows than it painted and the last line fell off the bottom.

import type { Block } from "./markdown";
import { GLYPH, type Role } from "./theme";

// Minimum width a column may keep before it gets truncated.
export const MIN_COLUMN_WIDTH = 3;

// Columns a list item reserves before its text: the bullet or ordinal plus the
// space after it ("• ", "12. ").
const bullet = (marker: string): string => `${marker === "-" ? "•" : marker} `;
// Columns a nested item is indented by, per depth level.
export const LIST_INDENT = 2;
// Columns a code block is indented by.
export const CODE_INDENT = 2;
// Columns the rule borrows. A rule is decoration, so it may stop short of the
// pane; it never wraps into a second row.
export const RULE_WIDTH = 40;

export interface FitColumn {
width: number;
// True when the column had to be narrowed.
truncated: boolean;
}

// Shrinks the widest columns first until the total fits the available width.
// Every column keeps at least MIN_COLUMN_WIDTH and one character of padding
// per side, plus the separators, so the grid stays readable.
export const fitColumns = (natural: number[], available: number): FitColumn[] => {
if (!natural.length) return [];

// Cells are rendered as "│ " + cell + " │ ", so the fixed cost is 3 per column
// plus one closing separator.
const separators = 3 * natural.length + 1;
const budget = Math.max(MIN_COLUMN_WIDTH * natural.length, available - separators);

const widths = natural.map((width) => Math.max(MIN_COLUMN_WIDTH, width));

let total = widths.reduce((sum, width) => sum + width, 0);

while (total > budget) {
// Narrow the widest column that is still above the floor.
let target = -1;

for (let index = 0; index < widths.length; index++) {
if (widths[index]! <= MIN_COLUMN_WIDTH) continue;
if (target === -1 || widths[index]! > widths[target]!) target = index;
}

if (target === -1) break;

widths[target] = widths[target]! - 1;
total--;
}

return widths.map((width, index) => ({
width,
truncated: width < natural[index]!,
}));
};

// Cuts a cell to fit its column, marking the cut with an ellipsis character.
export const truncateCell = (text: string, width: number): string => {
if (text.length <= width) return text;
if (width <= 1) return text.slice(0, width);

return `${text.slice(0, width - 1)}…`;
};

// Text cut into hard pieces of at most `width` columns, on the newlines the
// text itself carries and on nothing else. Both the word wrapper and the row
// count walk these pieces, so a long word is hard-split by both at the same
// place and the count cannot drift from the paint.
const hardPieces = (text: string, width: number): string[] => {
const safeWidth = Math.max(1, width);
const pieces: string[] = [];

for (const raw of text.split("\n")) {
if (raw.length === 0) {
pieces.push("");
continue;
}

for (let i = 0; i < raw.length; i += safeWidth) pieces.push(raw.slice(i, i + safeWidth));
}

return pieces;
};

// Wraps text to the given width on word boundaries when possible.
//
// Word wrapping is greedy: it opens a line with the first word and appends
// words while they fit. Nothing wider than the width ever makes it into a line,
// which is what lets `wrapText(...).length` be trusted as a row count: no line
// it returns can wrap again on its own.
export const wrapText = (text: string, width: number): string[] => {
const safeWidth = Math.max(1, width);
const lines: string[] = [];

for (const piece of hardPieces(text, safeWidth)) {
let current = "";

for (const word of piece.split(" ")) {
if (!word) continue;

if (!current) {
current = word;
continue;
}

if (current.length + 1 + word.length <= safeWidth) {
current = `${current} ${word}`;
continue;
}

lines.push(current);
current = word;
}

// A single word longer than the width is hard-split.
while (current.length > safeWidth) {
lines.push(current.slice(0, safeWidth));
current = current.slice(safeWidth);
}

lines.push(current);
}

return lines;
};

// Visual rows a chunk of text occupies at a given width. It is `wrapText`
// itself and not an estimate of it, so every row counted here is a row
// `wrapText` would draw.
export const countWrappedLines = (text: string, width: number): number =>
wrapText(text, width).length;

// Prefix a role paints before its text. The paint and the row count read it
// from the same place on purpose: `⏵ ` is two columns wide, and a count that
// ignored it charged one row less to every line that filled the width exactly.
export const roleGlyph = (role: Role): string => GLYPH[role] ?? "";

const spansText = (spans: { text: string }[]): string => spans.map((span) => span.text).join("");

// Inline spans cut to a plain-text width without splitting an escape sequence
// or a surrogate pair. The cut is counted in code points, which is what a
// terminal draws one column per, so a cell never comes out one column too wide.
export const truncateByColumn = (spans: { text: string }[], width: number): string => {
const chars = Array.from(spansText(spans));

return chars.length <= width ? chars.join("") : chars.slice(0, Math.max(0, width)).join("");
};

// One block of the transcript, resolved to what the pane draws: the visual rows
// it paints and the same content as one flat string.
//
// `rows` is what the render turns into `<Text>` nodes, one per visual row, so
// every glyph, bullet and indent the pane paints travels through here. `flat`
// is the block at another width, with block boundaries kept, so a block that
// has to be cut (`scroll.ts`) counts the rows the full block would paint.
export interface BlockRows {
rows: string[];
flat: string;
}

// Splits a paragraph into rows, the punctuation glyph of its role painted on
// the first one.
//
// The glyph is pure decoration -- a bullet on the line that opens the entry, not
// a column of the text -- so it does not change how the text wraps: the rows are
// the wrap of the text itself, whatever `roleGlyph` returns. That keeps the
// count and the paint in agreement by construction, because there is only one
// wrap and the glyph rides on a row that already exists.
export const paragraphRows = (text: string, glyph: string, width: number): string[] => {
const rows = wrapText(text, width);

return rows.map((row, index) => (index === 0 ? `${glyph}${row}` : row));
};

// Rows of one block of the answer, at `width` columns. Pure and independent of
// ink: the renderer maps these strings to `<Text>` and the measurement wraps
// `flat`, so both see the same rows.
export const blockRows = (block: Block, role: Role, width: number): BlockRows => {
const glyph = role === "reasoning" ? roleGlyph("reasoning") : "";

switch (block.kind) {
case "code":
return {
rows: block.lines.map((line) => line.replace(/\s+$/, "") || " "),
flat: block.lines.join("\n"),
};

case "rule":
// A rule may stop short of the pane; it must never wrap into a second row.
return { rows: ["─".repeat(Math.min(RULE_WIDTH, Math.max(1, width)))], flat: "───" };

case "list": {
const rows = block.items.flatMap((item) => {
const prefix = `${" ".repeat(item.depth * LIST_INDENT)}${bullet(item.marker)}`;
const room = Math.max(1, width - prefix.length);
const wrapped = wrapText(spansText(item.spans), room);

return wrapped.map((row, index) => (index === 0 ? `${prefix}${row}` : `${" ".repeat(prefix.length)}${row}`));
});
const flat = block.items
.map((item) => `${" ".repeat(item.depth * LIST_INDENT)}${bullet(item.marker)}${spansText(item.spans)}`)
.join("\n");

return { rows, flat };
}

case "table": {
// Columns are fitted to the terminal and every cell is ellipsised to its
// column, so the grid is exactly as wide as `fitColumns` promised and one
// row per grid line.
const natural = block.header.map((cell, index) =>
Math.max(spansText(cell).length, ...block.rows.map((row) => spansText(row[index] ?? []).length)),
);
const columns = fitColumns(natural, width);
const rule = (left: string, mid: string, right: string) =>
left + columns.map((column) => "─".repeat(column.width + 2)).join(mid) + right;
const row = (cells: { text: string }[][]) =>
`│ ${cells
.map((cell, index) => {
const columnWidth = columns[index]?.width ?? MIN_COLUMN_WIDTH;
const text = truncateByColumn(cell, columnWidth);
const gap = Math.max(0, columnWidth - Array.from(text).length);
const align = block.align[index] ?? "left";
const left = align === "right" ? gap : align === "center" ? Math.floor(gap / 2) : 0;

return `${" ".repeat(left)}${text}${" ".repeat(gap - left)}`;
})
.join(" │ ")} │`;

return {
rows: [
rule("┌", "┬", "┐"),
row(block.header),
rule("├", "┼", "┤"),
...block.rows.map(row),
rule("└", "┴", "┘"),
],
flat: [block.header, ...block.rows].map((cells) => cells.map(spansText).join(" | ")).join("\n"),
};
}

case "heading":
// A heading is bold, which already sets it apart: no glyph, so it wraps in
// exactly the columns it is given.
return {
rows: block.spans.length ? wrapText(spansText(block.spans), width) : [" "],
flat: spansText(block.spans),
};

case "quote":
case "paragraph":
default: {
const text = block.kind === "quote" ? `> ${spansText(block.spans)}` : spansText(block.spans);

return { rows: paragraphRows(text, glyph, width), flat: text };
}
}
};

// Rows a whole document occupies, flat text of each block returned as well so a
// caller that has to cut a block knows how many rows the full one takes.
export const documentRows = (document: { blocks: Block[]; open: string }, role: Role, width: number) => {
const parts = document.blocks.map((block) => blockRows(block, role, width));
const open = document.open ? blockRows({ kind: "paragraph", spans: [{ text: document.open }] }, role, width) : null;

return {
rows: [...parts.flatMap((part) => part.rows), ...(open?.rows ?? [])],
flat: [...parts.map((part) => part.flat), ...(open ? [open.flat] : [])].join("\n"),
};
};

// Blank lines the transcript keeps between entries. Vertical rhythm is a
// layout constant, not a theme decision, so it lives here with the other
// width-aware helpers.
export const GAP = 1;

// Air above the entry at `absoluteIndex`: its position in the whole transcript,
// not in the visible window. The first entry starts flush so the pane never
// opens with a blank line; every later entry gets GAP lines, even when the
// window starts partway down the transcript. An empty transcript needs no
// special case: there is no entry to pad.
// Separation inside an entry is markdown's job, not this helper's.
export const gapBefore = (absoluteIndex: number): number => (absoluteIndex <= 0 ? 0 : GAP);

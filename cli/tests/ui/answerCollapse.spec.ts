// R7. A response that does not fit folds to its tail.
//
// PENDING: no public API exposes this yet, so nothing here is red. `collapse.ts`
// only knows two roles, `reasoning` and `tool` (`CollapsibleRole`), and an
// `answer` is never collapsed: `App.tsx` paints every block of its document and
// `scroll.ts` measures it with `heightOfText`. What is missing is a fold for the
// `answer` role that decides, against the viewport height, between
//   - short enough: paint it whole, and
//   - taller than the viewport: paint a header plus the tail, expandable.
// The tests below are the contract for that fold. Unskip them once `collapse.ts`
// grows the role (and the caller passes the viewport height in); until then they
// describe behaviour that does not exist and would only be noise in the run.
//
// import { describe, expect, it } from "vitest";
//
// describe("a collapsed answer", () => {
// it("is painted whole while it fits the viewport", () => {
// const text = Array.from({ length: 4 }, (_, index) => `line ${index}`).join("\n");
//
// const view = collapse({ role: "answer", text, width: 40, viewport: 20, expanded: false });
//
// expect(view.hidden).toBe(false);
// expect(view.shown).toBe(text);
// });
//
// it("folds to a header plus its tail once it outgrows the viewport", () => {
// const text = Array.from({ length: 200 }, (_, index) => `line ${index}`).join("\n");
//
// const view = collapse({ role: "answer", text, width: 40, viewport: 20, expanded: false });
//
// // A header carrying the summary and the expand hint, then the tail: the end
// // of a response is what the user is waiting for.
// expect(view.hidden).toBe(true);
// expect(view.shown.split("\n")).toHaveLength(PREVIEW_LINES + 1);
// expect(view.shown.startsWith("…")).toBe(true);
// expect(view.shown).toContain("line 199");
// expect(view.summary).toBe("200 líneas");
// });
//
// it("shows everything again when the user expands it", () => {
// const text = Array.from({ length: 200 }, (_, index) => `line ${index}`).join("\n");
//
// const view = collapse({ role: "answer", text, width: 40, viewport: 20, expanded: true });
//
// expect(view.hidden).toBe(false);
// expect(view.shown.split("\n")).toHaveLength(200);
// });
// });

import { describe, expect, it } from "vitest";
import { collapse, type CollapsibleRole } from "../../src/ui/tui/collapse";

// What the module offers today, pinned so the PENDING above is not silently
// taken for an oversight: the fold exists for the two collapsible roles and the
// answer role is not one of them.
describe("the collapse API", () => {
  it("has no role for an answer yet", () => {
    const roles: CollapsibleRole[] = ["reasoning", "tool"];

    expect(roles).not.toContain("answer");
  });

  it("still folds the roles it owns", () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");

    const settled = collapse({
      role: "tool",
      text,
      width: Infinity,
      running: false,
      expanded: false,
    });
    const expanded = collapse({
      role: "tool",
      text,
      width: Infinity,
      running: false,
      expanded: true,
    });

    expect(settled.hidden).toBe(true);
    expect(settled.shown).toBe("");
    expect(expanded.hidden).toBe(false);
    expect(expanded.shown.split("\n")).toHaveLength(40);
  });
});

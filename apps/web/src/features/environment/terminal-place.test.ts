import type { LayoutNode, LayoutSnapshot } from "@sigo/layout/contract";
import { expect, test } from "vitest";

import { readFocusedPane, terminalPlace } from "./terminal-place.ts";

const pane = (id: string, terminal: string): LayoutNode => ({
  id,
  type: "block",
  content: { terminal },
});
const document: LayoutSnapshot = {
  spaces: [
    { id: "alpha", name: "alpha", tabs: [{ id: "one", root: pane("p1", "t1") }] },
    {
      id: "beta",
      name: "beta",
      tabs: [
        { id: "two", root: pane("p2", "t2") },
        {
          id: "split",
          root: { id: "row", type: "row", children: [pane("p3", "t3"), pane("p4", "t4")] },
        },
        { id: "again", root: pane("p5", "t4") },
      ],
    },
  ],
};

test("a terminal is in the first tab that shows it, also beside others", () => {
  expect(terminalPlace(document, "t4")).toEqual({
    space: "beta",
    layoutTab: "split",
    pane: { id: "p4", terminalId: "t4" },
  });
  expect(terminalPlace(document, "t9")).toBeUndefined();
  expect(terminalPlace(null, "t1")).toBeUndefined();
});

test("history state of another shape has no focused pane", () => {
  const focused = { id: "p4", terminalId: "t4" };
  expect(readFocusedPane({ focusedPane: focused })).toEqual(focused);
  expect(readFocusedPane({ focusedPane: { id: "file" } })).toEqual({ id: "file" });
  for (const state of [undefined, {}, { focusedPane: "p4" }, { focusedPane: { id: 4 } }])
    expect(readFocusedPane(state)).toBeUndefined();
});

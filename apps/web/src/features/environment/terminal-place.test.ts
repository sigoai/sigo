import type { LayoutNode, LayoutSnapshot } from "@sigo/layout/contract";
import { expect, test } from "vitest";

import {
  markSpaceShown,
  readFocusedPane,
  readPeekedTerminal,
  terminalPlace,
  terminalPlaceLink,
} from "./terminal-place.ts";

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

test("a terminal without a pane peeks over the last Space of its core", () => {
  const reference = { environmentId: "e", coreId: "c", terminalId: "t9" };
  const link = () => terminalPlaceLink(reference, document, undefined);
  expect(link()).toMatchObject({
    params: { environmentId: "e", coreId: "c", spaceId: "alpha" },
    state: { peekedTerminal: "t9" },
  });
  markSpaceShown("e", "other", "alpha");
  markSpaceShown("e", "c", "beta");
  expect(link()).toMatchObject({ params: { environmentId: "e", coreId: "c", spaceId: "beta" } });
  markSpaceShown("e", "c", "closed since");
  expect(link()).toMatchObject({ params: { environmentId: "e", coreId: "c", spaceId: "alpha" } });
  expect(terminalPlaceLink({ ...reference, terminalId: "t3" }, document, undefined)).toMatchObject({
    params: { environmentId: "e", coreId: "c", spaceId: "beta" },
    search: { tab: "split" },
    state: { focusedPane: { id: "p3", terminalId: "t3" } },
  });
  expect(terminalPlaceLink(reference, { spaces: [] }, undefined)).toBeUndefined();
});

test("history state of another shape has no peek", () => {
  expect(readPeekedTerminal({ peekedTerminal: "t9" })).toBe("t9");
  for (const state of [undefined, {}, { peekedTerminal: "" }, { peekedTerminal: 9 }])
    expect(readPeekedTerminal(state)).toBeUndefined();
});

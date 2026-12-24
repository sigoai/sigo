// @vitest-environment node
import { expect, test } from "vitest";

import { splitTabs, tabDropIndex, tabItems, type TabItem } from "./tab-strip-model.ts";

const pane = (terminal: string) => ({ id: `p-${terminal}`, type: "block", content: { terminal } });

test("a tab is named by its person, else by the agent in it, else by its program", () => {
  const program = (key: string, name: string, agent: boolean) => ({ key, name, agent });
  const items = tabItems(
    {
      id: "s",
      tabs: [
        { id: "a", name: "Release", root: pane("t1") },
        {
          id: "b",
          root: { id: "split", type: "row", children: [pane("t1"), pane("t2")] },
        },
        { id: "c", root: pane("t1") },
      ],
    },
    [
      { terminalId: "t1", title: "~/sigo", program: program("zsh", "zsh", false) },
      { terminalId: "t2", title: "Fix login", program: program("claude", "Claude Code", true) },
    ],
    "b",
  );
  expect(items.map(({ title, agent, front }) => [title, agent, front])).toEqual([
    ["Release", null, false],
    ["Fix login", "claude", true],
    ["zsh", null, false],
  ]);
});

test("the most urgent agent marks its tab, and the one in front only while it works", () => {
  const split = (id: string, ...terminals: string[]) => ({
    id,
    root: { id: `${id}-row`, type: "row", children: terminals.map(pane) },
  });
  const space = { id: "s", tabs: [split("a", "t1", "t2"), split("b", "t3"), split("c", "t4")] };
  const agents = new Map([
    ["t1", "active"],
    ["t2", "attention"],
    ["t3", "done"],
    ["t4", "idle"],
  ] as const);
  const marks = (front: string) => tabItems(space, [], front, agents).map(({ mark }) => mark);
  expect(marks("c")).toEqual(["attention", "done", undefined]);
  expect(marks("a")).toEqual([undefined, "done", undefined]);
  expect(marks("b")).toEqual(["attention", undefined, undefined]);
  const working = tabItems(space, [], "a", new Map([["t1", "active"]]));
  expect(working[0]?.mark).toBe("active");
});

test("the tab in front takes the last place when it would be out of view", () => {
  const tabs = Array.from({ length: 6 }, (_, index): TabItem => ({
    tabId: `t${index}`,
    title: "",
    name: undefined,
    agent: null,
    terminals: [],
    front: index === 4,
    mark: undefined,
  }));
  const ids = (items: readonly TabItem[]) => items.map(({ tabId }) => tabId);
  const { shown, hidden } = splitTabs(tabs, 116 + 3 * 134);
  expect(ids(shown)).toEqual(["t0", "t1", "t4"]);
  expect(ids(hidden)).toEqual(["t2", "t3", "t5"]);
  expect(splitTabs(tabs, 2_000).hidden).toEqual([]);
  expect(ids(splitTabs(tabs, 0).shown)).toEqual(["t4"]);
});

test("a dragged tab goes to the side of the tab where it is let go", () => {
  const tabs = ["a", "b", "c", "d"].map((tabId) => ({ tabId }));
  expect(tabDropIndex(tabs, "a", "c", true)).toBe(2);
  expect(tabDropIndex(tabs, "a", "c", false)).toBe(1);
  expect(tabDropIndex(tabs, "d", "b", false)).toBe(1);
  expect(tabDropIndex(tabs, "a", "b", false)).toBeUndefined();
  expect(tabDropIndex(tabs, "a", "gone", true)).toBeUndefined();
});

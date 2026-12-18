import { itemRefKey, type PaletteItem } from "@sigo/commands";
import type { LayoutNode, LayoutSpace } from "@sigo/layout/contract";
import { describe, expect, it } from "vitest";

import { spaceTabSections, withTabShortcuts, type SpaceTabsSource } from "./palette-inside.ts";

const pane = (terminal: string): LayoutNode => ({
  id: `pane-${terminal}`,
  type: "block",
  content: { terminal },
});

function item(address: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem {
  return {
    ref: { kind: "terminal", environmentId: "env-a", coreId: "core-1", address },
    title,
    subtitle: "MacBook Pro · sigo",
    searchTerms: ["MacBook Pro", "sigo"],
    primaryCommand: "open-terminal",
    alternateCommand: "open-terminal-right-pane",
    enterable: false,
    ...extra,
  };
}

const space: LayoutSpace = {
  id: "sp-1",
  name: "sigo",
  tabs: [
    {
      id: "tab-1",
      name: "main",
      root: { id: "row-1", type: "row", children: [pane("t1"), pane("t2")] },
    },
    { id: "tab-2", name: null, root: pane("t3") },
    { id: "tab-3", name: "logs", root: pane("t-finished") },
  ],
};

function source(extra: Partial<SpaceTabsSource> = {}): SpaceTabsSource {
  const items = [
    item("t1", "claude — SIGO-13 wrap-up", { accessories: { agentState: "Needs you" } }),
    item("t2", "codex — review", { accessories: { agentState: "In progress" } }),
    item("t3", "pnpm dev"),
  ];
  return {
    environmentId: "env-a",
    coreId: "core-1",
    space,
    terminals: [
      { terminalId: "t1", title: "claude" },
      { terminalId: "t2", title: "codex" },
      {
        terminalId: "t3",
        title: "pnpm dev",
        cwd: "/Users/me/repos/github/sigoai/sigo",
        program: { key: "node", name: "node", agent: false },
      },
    ],
    items: new Map(items.map((entry) => [itemRefKey(entry.ref), entry])),
    home: "/Users/me",
    offline: false,
    ...extra,
  };
}

function rows(sections: ReturnType<typeof spaceTabSections>) {
  return sections.map(({ label, items }) => [
    label,
    items.map(({ title, subtitle }) => [title, subtitle]),
  ]);
}

describe("spaceTabSections", () => {
  it("groups the Space's terminals by tab with the agent state or working directory as subtitle (DeskPalette inside)", () => {
    expect(rows(spaceTabSections(source()))).toEqual([
      [
        "Tab 1 · main",
        [
          ["claude — SIGO-13 wrap-up", "Needs you"],
          ["codex — review", "In progress"],
        ],
      ],
      ["Tab 2 · node", [["pnpm dev", "~/repos/github/sigoai/sigo"]]],
      ["Tab 3 · logs", []],
    ]);
  });

  it("keeps the terminal item's Commands, so Enter focuses it and Cmd+Enter opens it in the right pane", () => {
    const [first] = spaceTabSections(source());
    expect(first?.items[0]).toMatchObject({
      ref: { kind: "terminal", environmentId: "env-a", coreId: "core-1", address: "t1" },
      primaryCommand: "open-terminal",
      alternateCommand: "open-terminal-right-pane",
    });
  });

  it("says Offline on every row of an offline computer's Space", () => {
    const [, second] = spaceTabSections(source({ offline: true }));
    expect(second?.items.map(({ subtitle }) => subtitle)).toEqual([
      "~/repos/github/sigoai/sigo · Offline",
    ]);
  });
});

describe("withTabShortcuts", () => {
  const sections = Array.from({ length: 10 }, (_, index) => ({
    label: `Tab ${index + 1}`,
    items: [],
  }));
  const shortcutOf = (tab: number) => (tab === 3 ? undefined : `⌘${tab}`);

  it("shows Select tab 1 to 9 on the current Space's tabs, skipping unbound ones", () => {
    expect(withTabShortcuts(sections, true, shortcutOf).map(({ shortcut }) => shortcut)).toEqual([
      ["⌘1"],
      ["⌘2"],
      undefined,
      ["⌘4"],
      ["⌘5"],
      ["⌘6"],
      ["⌘7"],
      ["⌘8"],
      ["⌘9"],
      undefined,
    ]);
  });

  it("shows no tab shortcut inside another Space, where it would select a tab of the current Space", () => {
    expect(withTabShortcuts(sections, false, shortcutOf).every(({ shortcut }) => !shortcut)).toBe(
      true,
    );
  });
});

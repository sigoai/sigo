import { expect, test } from "nsh/test";
import type { AgentAvailabilityVm, TabItemSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../../ui/index.ts";
import { createMenu } from "./tab-strip-menus.ts";
import {
  filterTabs,
  layoutTabStrip,
  TAB_MAX_WIDTH,
  TAB_MIN_WIDTH,
  tabDropIndex,
  tabListSummary,
  tabMark,
} from "./tab-strip-model.ts";

function tab(
  id: string,
  {
    programKey = null,
    isAgent = false,
    agentState = null,
    ...more
  }: Partial<TabItemSliceVm & TabItemSliceVm["program"]> = {},
): TabItemSliceVm {
  return {
    id,
    title: id,
    explicitName: null,
    terminalIds: [],
    active: false,
    available: true,
    program: { programKey, isAgent, agentState },
    unread: false,
    ...more,
  };
}

const ids = (tabs: readonly { readonly id: string }[]) => tabs.map((item) => item.id).join("");

test("layoutTabStrip compresses tabs before overflowing into horizontal scroll", () => {
  expect(layoutTabStrip(4, Number.POSITIVE_INFINITY, true)).toEqual({
    overflowing: false,
    words: true,
    trackMaxWidth: undefined,
    tabMinWidth: 0,
    tabMaxWidth: TAB_MAX_WIDTH,
  });

  // 4 tabs fit cleanly in a wide strip without overflow, keeping drag space free.
  const fits = layoutTabStrip(4, 1154, true);
  expect(fits.overflowing).toBe(false);
  expect(fits.words).toBe(true);
  expect(fits.tabMinWidth).toBe(0);
  expect(fits.tabMaxWidth).toBeGreaterThanOrEqual(TAB_MIN_WIDTH);
  expect(fits.tabMaxWidth).toBeLessThanOrEqual(TAB_MAX_WIDTH);

  // 10 tabs overflow into fixed-width horizontally scrollable tabs.
  const many = layoutTabStrip(10, 1154, true);
  expect(many.overflowing).toBe(true);
  expect(many.tabMinWidth).toBe(TAB_MIN_WIDTH);
  expect(many.tabMaxWidth).toBe(TAB_MIN_WIDTH);
  expect(many.trackMaxWidth).toBeLessThan(1154 - 240);

  // Even 3 tabs overflow cleanly on a narrow window instead of crushing below TAB_MIN_WIDTH.
  const narrow = layoutTabStrip(3, 520, true);
  expect(narrow.words).toBe(false);
  expect(narrow.overflowing).toBe(true);
  expect(narrow.tabMinWidth).toBe(TAB_MIN_WIDTH);
});

test("filterTabs matches title, agent key, and visible state word", () => {
  const tabs = [
    tab("t1", { title: "Fix login flow", programKey: "claude", isAgent: true }),
    tab("t2", {
      title: "Check Android build",
      programKey: "antigravity",
      isAgent: true,
      agentState: "In progress",
    }),
    tab("t3", {
      title: "Review pairing",
      programKey: "codex",
      isAgent: true,
      agentState: "Needs you",
    }),
  ];
  expect(ids(filterTabs(tabs, ""))).toBe("t1t2t3");
  expect(ids(filterTabs(tabs, "android"))).toBe("t2");
  expect(ids(filterTabs(tabs, "codex"))).toBe("t3");
  expect(ids(filterTabs(tabs, "working"))).toBe("t2");
  expect(ids(filterTabs(tabs, "needs you"))).toBe("t3");
  expect(filterTabs(tabs, "nothing-matches").length).toBe(0);
});

test("tabListSummary counts background attention states across Space tabs", () => {
  const tabs = [
    tab("a", { active: true, agentState: "Needs you" }),
    tab("b", { agentState: "Needs you" }),
    tab("c", { agentState: "In progress" }),
    tab("d"),
  ];
  expect(tabListSummary(tabs)).toEqual({
    needs: 1,
    working: 1,
    label: "4 tabs, 1 needs you, 1 working",
  });
});

test("only work has a mark on the front tab, and idle has none on any", () => {
  expect(tabMark(tab("a", { agentState: "Needs you" }))).toBe("needs");
  expect(tabMark(tab("a", { agentState: "Needs you", active: true }))).toBe(null);
  expect(tabMark(tab("a", { agentState: "In progress", active: true }))).toBe("working");
  expect(tabMark(tab("a", { agentState: "Idle" }))).toBe(null);
});

test("a dragged tab lands beside the one it is let go over", () => {
  const tabs = ["a", "b", "c", "d"].map((id) => tab(id));
  expect(tabDropIndex(tabs, "a", "c", true)).toBe(2);
  expect(tabDropIndex(tabs, "a", "c", false)).toBe(1);
  expect(tabDropIndex(tabs, "d", "b", false)).toBe(1);
  expect(tabDropIndex(tabs, "a", "b", false)).toBe(null);
  expect(tabDropIndex(tabs, "a", "gone", true)).toBe(null);
});

test("the + menu waits for the first answer about agents, then numbers the ones to start", () => {
  const actions = {
    start: () => undefined,
    newTerminal: () => undefined,
    toggleScratch: () => undefined,
    pickWorktree: () => undefined,
  };
  const rows = (availability: AgentAvailabilityVm | null) =>
    createMenu(availability, undefined, actions).flatMap((row) =>
      row && "id" in row && row.id?.startsWith("create-agent-")
        ? [`${row.shortcut ?? "-"} ${row.label}`]
        : [],
    );
  expect(rows(null)).toEqual([]);
  expect(
    createMenu(null, undefined, actions).some(
      (row) => row && "label" in row && row.label === "Checking installed agents…",
    ),
  ).toBe(true);
  expect(
    rows({
      claude: "missing",
      codex: "available",
      opencode: "unspecified",
      antigravity: "missing",
      pi: "available",
    }),
  ).toEqual([
    "1 Codex",
    "2 OpenCode",
    "3 Pi",
    "- Claude Code (not installed)",
    "- Antigravity (not installed)",
  ]);
});

test("agents keep their colors in a menu, which paints every SVG in the color of its text", () => {
  const found: AgentAvailabilityVm = {
    claude: "available",
    codex: "available",
    opencode: "available",
    antigravity: "missing",
    pi: "available",
  };
  const isBitmap = (row: DesktopMenuEntry) =>
    Boolean(row && "icon" in row && typeof row.icon === "object" && row.icon.url.endsWith(".png"));
  const colored = (rows: readonly DesktopMenuEntry[]) =>
    rows.filter(isBitmap).map((row) => (row && "id" in row ? row.id : undefined));
  const nothing = () => {};
  const rows = createMenu(found, undefined, {
    start: nothing,
    newTerminal: nothing,
    toggleScratch: nothing,
    pickWorktree: nothing,
  });
  // The marks of OpenCode and Pi have one color, and one that is not installed is as gray as its name.
  expect(colored(rows)).toEqual(["create-agent-claude", "create-agent-codex"]);
});

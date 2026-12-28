import { expect, test } from "nsh/test";
import type { AgentAvailabilityVm, TabItemSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../../ui/index.ts";
import { createMenu, moreTabsMenu } from "./tab-strip-menus.ts";
import { splitTabs, tabDropIndex, tabMark } from "./tab-strip-model.ts";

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

test("the front tab takes the last place in view when it would be out of it", () => {
  const tabs = ["a", "b", "c", "d", "e", "f"].map((id) => tab(id, { active: id === "e" }));
  // Room for three at 132px, beside the tools.
  const room = 3 * 134 + 182;
  expect(ids(splitTabs(tabs, room).shown)).toBe("abe");
  expect(ids(splitTabs(tabs, room).hidden)).toBe("cdf");
  expect(ids(splitTabs(tabs, 0).shown)).toBe("e");
  expect(splitTabs(tabs, Number.POSITIVE_INFINITY).hidden.length).toBe(0);
  const none = tabs.map(({ id }) => tab(id));
  expect(ids(splitTabs(none, room).shown)).toBe("abc");
  // With the words of Files and Changes there is less room for tabs.
  expect(ids(splitTabs(none, 700).shown)).toBe("abc");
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

  const hidden = [tab("a", { programKey: "antigravity", isAgent: true }), tab("b")];
  expect(colored(moreTabsMenu(hidden, nothing))).toEqual(["tab-a"]);
});

import { expect, test } from "nsh/test";

import { NO_PANE_SPACE } from "./pane-space.ts";
import { buildPaneTitleMenu, type PaneMenuContext } from "./pane-title-menu.ts";

const shown: string[] = [];
const nothing = () => undefined;

function menu(more: Partial<PaneMenuContext>) {
  return buildPaneTitleMenu(
    {
      space: {
        ...NO_PANE_SPACE,
        branch: "main",
        worktrees: [{ spaceId: "s1", label: "main", current: true }],
      },
      tucked: [],
      terminalId: "t1",
      copyableTerminalId: "t1",
      fontSizePx: 13,
      canShowChanges: true,
      changes: { added: 12, removed: 3 },
      ...more,
    },
    {
      show: (paneId) => shown.push(paneId),
      rename: nothing,
      split: nothing,
      openWorktree: nothing,
      pickWorktree: nothing,
      showChanges: nothing,
      copyTerminalId: nothing,
      stepFontSize: nothing,
      close: nothing,
    },
  ).flatMap((row) => (row && "label" in row ? [row] : []));
}

test("the menu of a name starts with the panes out of view", () => {
  expect(menu({})[0]?.label).toBe("Rename");
  const rows = menu({ tucked: ["a", "b", "c"].map((paneId) => ({ paneId, title: paneId })) });
  expect(rows.slice(0, 4).map((row) => row.label)).toEqual([
    "Show a",
    "Show b",
    "Show c",
    "Rename",
  ]);
  expect(rows.at(-1)?.label).toBe("Close");
  rows[2]?.onSelect?.();
  expect(shown).toEqual(["c"]);
});

test("Changes is in the menu only where a Files card can show them", () => {
  const labels = (canShowChanges: boolean) => menu({ canShowChanges }).map((row) => row.label);
  expect(labels(true)).toContain("Changes  +12 −3");
  expect(labels(false).some((label) => label?.startsWith("Changes"))).toBe(false);
});

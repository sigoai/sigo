import { expect, test } from "nsh/test";

import type { DesktopMenuEntry } from "../../ui/index.ts";
import { NO_PANE_SPACE } from "./pane-space.ts";
import {
  buildPaneTitleMenu,
  type PaneMenuActions,
  type PaneMenuContext,
} from "./pane-title-menu.ts";

const noop = () => {};

function find(entries: readonly DesktopMenuEntry[], id: string) {
  for (const entry of entries) {
    if (entry && "id" in entry && entry.id === id) return entry;
  }
  return undefined;
}

function menu(context: Partial<PaneMenuContext>, actions: Partial<PaneMenuActions> = {}) {
  return buildPaneTitleMenu(
    {
      space: NO_PANE_SPACE,
      terminalId: "t1",
      copyableTerminalId: "t1",
      fontSizePx: 13,
      chatView: null,
      split: "shown",
      tucked: [],
      canShowChanges: true,
      changes: null,
      ...context,
    },
    {
      show: noop,
      rename: noop,
      split: noop,
      openWorktree: noop,
      pickWorktree: noop,
      showChanges: noop,
      insertFile: noop,
      copyTerminalId: noop,
      setChatView: noop,
      resize: noop,
      stepFontSize: noop,
      close: noop,
      ...actions,
    },
  );
}

function more(context: Partial<PaneMenuContext>, actions: Partial<PaneMenuActions> = {}) {
  const items = menu(context, actions);
  expect(find(items, "font-size")).toBe(undefined);
  return find(items, "more")?.submenu ?? [];
}

test("More holds Chat view, Resize pane and Font size in one level", () => {
  const views: string[] = [];
  const entries = more({ chatView: "normal" }, { setChatView: (view) => views.push(view) });
  const labels = entries.flatMap((entry) =>
    entry && "label" in entry && entry.label ? [entry.label] : [],
  );
  expect(labels).toEqual([
    "Chat view",
    "Normal",
    "Detailed",
    "Resize pane",
    "Font size (13px)",
    "Increase font size",
    "Decrease font size",
    "Reset font size",
  ]);
  expect(find(entries, "chat-normal")?.checked).toBe(true);
  find(entries, "chat-detailed")?.onSelect?.();
  expect(views).toEqual(["detailed"]);
  // A pane without Chat has no Chat view.
  expect(find(more({}), "chat-view")).toBe(undefined);
});

test("Resize pane says why it is off", () => {
  let ran = 0;
  const on = find(more({}, { resize: () => (ran += 1) }), "resize-pane");
  expect(on?.disabled).toBe(false);
  on?.onSelect?.();
  expect(ran).toBe(1);

  const alone = find(more({ split: "none" }), "resize-pane");
  expect(alone?.label).toBe("Resize pane (no split)");
  expect(alone?.disabled).toBe(true);
  const hidden = find(more({ split: "hidden" }), "resize-pane");
  expect(hidden?.label).toBe("Resize pane (show split first)");
  expect(hidden?.disabled).toBe(true);
});

test("Insert file needs a terminal in the pane", () => {
  let ran = 0;
  const insertFile = () => (ran += 1);
  const on = find(menu({}, { insertFile }), "insert-file");
  expect(on?.label).toBe("Insert file…");
  expect(on?.shortcut).toBe("mod+shift+o");
  expect(on?.disabled).toBe(false);
  on?.onSelect?.();
  expect(ran).toBe(1);
  expect(find(menu({ terminalId: "" }), "insert-file")?.disabled).toBe(true);
});

test("the menu of a name starts with the panes out of view", () => {
  const shown: string[] = [];
  const labels = (rows: readonly DesktopMenuEntry[]) =>
    rows.flatMap((row) => (row && "label" in row && row.label ? [row.label] : []));
  expect(labels(menu({}))[0]).toBe("Rename");
  const rows = menu(
    { tucked: ["a", "b", "c"].map((paneId) => ({ paneId, title: paneId })) },
    { show: (paneId) => shown.push(paneId) },
  );
  expect(labels(rows).slice(0, 4)).toEqual(["Show a", "Show b", "Show c", "Rename"]);
  find(rows, "show-c")?.onSelect?.();
  expect(shown).toEqual(["c"]);
});

test("Changes is in the menu only where a Files card can show them", () => {
  const changes = (canShowChanges: boolean) =>
    find(
      menu({
        space: {
          ...NO_PANE_SPACE,
          branch: "main",
          worktrees: [{ spaceId: "s1", label: "main", current: true }],
        },
        canShowChanges,
        changes: { added: 12, removed: 3 },
      }),
      "changes",
    );
  expect(changes(true)?.label).toBe("Changes  +12 −3");
  expect(changes(false)).toBe(undefined);
});

test("every row that does something has an icon", () => {
  const plain = (rows: readonly DesktopMenuEntry[]): string[] =>
    rows.flatMap((row) => {
      if (!row || !("label" in row) || !row.label) return [];
      const own = row.icon || !(row.onSelect || row.submenu) ? [] : [row.label];
      return [...own, ...plain(row.submenu ?? [])];
    });
  const rows = menu({
    tucked: [{ paneId: "a", title: "a" }],
    chatView: "normal",
    split: "shown",
    canShowChanges: true,
    space: {
      ...NO_PANE_SPACE,
      branch: "main",
      worktrees: [{ spaceId: "s1", label: "main", current: true }],
      computerOnline: true,
    },
  });
  expect(find(rows, "more")?.submenu?.length).toBeGreaterThan(6);
  expect(plain(rows)).toEqual([]);
});

import { expect, test } from "nsh/test";

import type { DesktopMenuEntry } from "../../ui/index.ts";
import { buildPaneMenuItems, type PaneMenuBuildContext } from "./pane-chrome-model.ts";

const noop = () => {};

function menu(context: Partial<PaneMenuBuildContext>) {
  const items = buildPaneMenuItems({
    paneId: "p1",
    terminalId: "t1",
    copyableTerminalId: "t1",
    chatAvailable: false,
    viewMode: "terminal",
    chatDetailMode: "normal",
    zoomed: false,
    solo: false,
    fontSizePx: 13,
    onSetViewMode: noop,
    onSetChatDetailMode: noop,
    onSplitRight: noop,
    onSplitDown: noop,
    onToggleZoom: noop,
    onResize: noop,
    onStepFontSize: noop,
    onStartRename: noop,
    onCopyTerminalId: noop,
    onInsertFile: noop,
    onClosePane: noop,
    onEndTerminal: noop,
    ...context,
  });
  const find = (entries: readonly DesktopMenuEntry[], id: string) => {
    for (const entry of entries) {
      if (entry && "id" in entry && entry.id === id) return entry;
    }
    return undefined;
  };
  const more = find(items, "more")?.submenu ?? [];
  return {
    top: items.flatMap((entry) => (entry && "id" in entry && entry.id ? [entry.id] : [])),
    labels: more.flatMap((entry) =>
      entry && "label" in entry && entry.label ? [entry.label] : [],
    ),
    resize: find(more, "resize-pane"),
  };
}

test("More holds Chat view, Resize pane and Font size in one level", () => {
  const chat = menu({ chatAvailable: true });
  expect(chat.labels).toEqual([
    "Chat view",
    "Normal",
    "Detailed",
    "Resize pane",
    "Font size (13px)",
    "Increase font size",
    "Decrease font size",
    "Reset font size",
  ]);
  expect(chat.top.includes("font-size")).toBe(false);
  expect(chat.top.includes("chat-detail-mode")).toBe(false);
  // A pane without Chat has no Chat view.
  expect(menu({}).labels[0]).toBe("Resize pane");
});

test("Resize pane says why it is off", () => {
  let ran = 0;
  const on = menu({ onResize: () => (ran += 1) }).resize;
  expect(on?.disabled).toBe(false);
  on?.onSelect?.();
  expect(ran).toBe(1);

  const solo = menu({ solo: true }).resize;
  expect(solo?.label).toBe("Resize pane (no split)");
  expect(solo?.disabled).toBe(true);
  const zoomed = menu({ zoomed: true }).resize;
  expect(zoomed?.label).toBe("Resize pane (show split first)");
  expect(zoomed?.disabled).toBe(true);
});

import type { DesktopCommandId } from "@sigo/keymap";

import { ICON_ASSETS, type IconName } from "../ui/icon-catalog.ts";
import type { PaletteResultRowVm } from "./palette-types.ts";

/** The icon of each Command, as in the menus. One without an icon of its own has the Command sign. */
const COMMAND_ICONS: Partial<Readonly<Record<DesktopCommandId, IconName>>> = {
  "new-space": "folder",
  "new-tab": "plus",
  "new-terminal": "terminal",
  "split-right": "columns-2",
  "split-left": "columns-2",
  "split-down": "rows-2",
  "split-up": "rows-2",
  "close-pane": "x",
  "close-tab": "x",
  "close-window": "x",
  "reopen-closed": "rotate-ccw",
  "previous-tab": "arrow-left",
  "next-tab": "arrow-right",
  "previous-pane": "arrow-left",
  "next-pane": "arrow-right",
  "focus-pane-left": "arrow-left",
  "focus-pane-right": "arrow-right",
  "focus-pane-up": "arrow-up",
  "focus-pane-down": "arrow-down",
  "toggle-pane-zoom": "maximize-2",
  "resize-split": "arrow-left-right",
  "rename-tab": "pencil",
  "rename-pane": "pencil",
  "open-ready-explainer": "book-open",
  "terminal-search": "search",
  "find-in-view": "search",
  "redraw-terminal": "refresh-cw",
  "insert-file": "paperclip",
  "copy-terminal-id": "copy",
  copy: "copy",
  "command-palette": "search",
  "search-spaces": "search",
  settings: "settings",
  "keyboard-settings": "keyboard",
  "toggle-sidebar": "panel-left",
  "toggle-files": "file",
  "toggle-scratch": "terminal-active",
  "next-attention": "bell",
  "font-increase": "zoom-in",
  "font-decrease": "zoom-out",
  "font-reset": "rotate-ccw",
  "scroll-page-up": "chevrons-up",
  "scroll-page-down": "chevrons-down",
  "scroll-top": "arrow-up-to-line",
  "scroll-bottom": "arrow-down-to-line",
};

const isIcon = (name: string): name is IconName => Object.hasOwn(ICON_ASSETS, name);

/** The icon of a row that has no mark of its own. */
export function paletteIcon(row: PaletteResultRowVm): IconName {
  if (row.itemKind === "command") {
    const icons: Readonly<Record<string, IconName | undefined>> = COMMAND_ICONS;
    return icons[row.targetId] ?? "command";
  }
  return isIcon(row.lead.value) ? row.lead.value : "command";
}

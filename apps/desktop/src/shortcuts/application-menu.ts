import type { DesktopCommandId } from "@sigo/keymap";
import type { MenuItem } from "nsh/desktop";
import type { NativeMenuItemVm } from "sigo-native";

import { getIconAsset } from "../ui/index.ts";

/** Maps one native menu VM row, preserving foreground-activity state through a template icon. */
function toApplicationMenuItem(
  item: NativeMenuItemVm,
  onInvoke: (action: DesktopCommandId) => void,
): MenuItem {
  return {
    label: item.displayLabel,
    disabled: !item.enabled,
    ...(item.statusDot && item.enabled ? { icon: getIconAsset("terminal-active") } : {}),
    onSelect: () => {
      onInvoke(item.id as DesktopCommandId);
    },
  };
}

/** Builds the macOS application `NSMenu` tree from synchronized native menu item view-models. */
export function buildApplicationMenuTree(
  items: readonly NativeMenuItemVm[],
  onInvoke: (action: DesktopCommandId) => void,
): MenuItem[] {
  const byMenu = (section: string): MenuItem[] =>
    items
      .filter((item) => item.menu === section)
      .map((item) => toApplicationMenuItem(item, onInvoke));

  const navigationItems = byMenu("navigation");
  return [
    {
      label: "Sigo",
      submenu: [
        { role: "about" },
        { type: "separator" },
        ...byMenu("app"),
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [...byMenu("view"), { type: "separator" }, { role: "toggleFullScreen" }],
    },
    {
      label: "Terminal",
      submenu: [
        ...byMenu("terminal"),
        { type: "separator" },
        { label: "Navigation", submenu: navigationItems },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }],
    },
  ];
}

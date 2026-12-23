import type { DesktopCommandId } from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import type { MenuItem } from "nsh/desktop";
import type { NativeMenuItemVm, UpdaterSnapshot } from "sigo-native";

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

export interface PageZoomMenu {
  /** A Web page or Peek is visible. */
  readonly enabled: boolean;
  readonly onZoom: (action: DesktopPageZoom) => void;
}

/** The shortcut is text only: the focused view decides who owns the key. */
function pageZoomMenuItems(zoom: PageZoomMenu): MenuItem[] {
  const item = (label: string, action: DesktopPageZoom): MenuItem => ({
    label,
    disabled: !zoom.enabled,
    onSelect: () => zoom.onZoom(action),
  });
  return [item("Actual Size  ⌘0", "reset"), item("Zoom In  ⌘+", "in"), item("Zoom Out  ⌘-", "out")];
}

export interface UpdateMenuActions {
  readonly check: () => void;
  readonly download: () => void;
  readonly openDownloadPage: () => void;
  readonly installAndRestart: () => void;
}

/** The update item that `UpdaterStore` labels, with the action its state offers. */
export function updateMenuItem(
  snapshot: Pick<UpdaterSnapshot, "state" | "menuLabel" | "menuEnabled">,
  actions: UpdateMenuActions,
): MenuItem {
  const onSelect = () => {
    if (snapshot.state === "available") actions.download();
    else if (snapshot.state === "minimumVersionRequired") actions.openDownloadPage();
    else if (snapshot.state === "readyToRestart") actions.installAndRestart();
    else actions.check();
  };
  return { label: snapshot.menuLabel, disabled: !snapshot.menuEnabled, onSelect };
}

/** Items of the `Sigo` menu that are not Commands. They sit right below "About Sigo". */
export interface AppMenuItems {
  readonly updateItem?: MenuItem;
  /** Absent when the app ships no `sigo` runtime to install. */
  readonly installCommand?: () => void;
}

/** Builds the macOS application `NSMenu` tree from synchronized native menu item view-models. */
export function buildApplicationMenuTree(
  items: readonly NativeMenuItemVm[],
  onInvoke: (action: DesktopCommandId) => void,
  pageZoom: PageZoomMenu,
  { updateItem, installCommand }: AppMenuItems = {},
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
        ...(updateItem ? [updateItem] : []),
        ...(installCommand ? [{ label: "Install sigo command", onSelect: installCommand }] : []),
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
      submenu: [
        ...byMenu("view"),
        { type: "separator" },
        ...pageZoomMenuItems(pageZoom),
        { type: "separator" },
        { role: "toggleFullScreen" },
      ],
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

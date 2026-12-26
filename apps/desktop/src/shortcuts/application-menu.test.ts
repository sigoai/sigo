import type { DesktopCommandId } from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import type { MenuItem } from "nsh/desktop";
import { expect, test } from "nsh/test";
import type { NativeMenuItemVm, UpdaterStateKind } from "sigo-native";

import { getIconAsset } from "../ui/index.ts";
import { type AppMenuItems, buildApplicationMenuTree, updateMenuItem } from "./application-menu.ts";

type ObjectMenuItem = Exclude<MenuItem, { readonly type: "separator" }>;

function isObjectMenuItem(item: MenuItem | null | undefined | false): item is ObjectMenuItem {
  return Boolean(item && !("type" in item));
}

function scratchItem(overrides: Partial<NativeMenuItemVm> = {}): NativeMenuItemVm {
  return {
    id: "toggle-scratch",
    menu: "view",
    title: "Toggle Scratch",
    shortcutLabel: "⌘J",
    displayLabel: "Toggle Scratch  ⌘J",
    accelerator: "",
    enabled: true,
    statusDot: false,
    generation: 1,
    targetSpaceId: "sp-1",
    ...overrides,
  };
}

function findViewScratch(menu: readonly MenuItem[]): ObjectMenuItem | undefined {
  const view = menu.find((item) => isObjectMenuItem(item) && item.label === "View");
  if (!isObjectMenuItem(view) || !view.submenu) return undefined;
  return view.submenu
    .filter(isObjectMenuItem)
    .find(
      (item) => item.label?.startsWith("Toggle Scratch") || item.label?.startsWith("Hide Scratch"),
    );
}

test("application menu maps Scratch hidden/open/busy/disabled states and invokes the command", () => {
  const invoked: DesktopCommandId[] = [];
  const build = (item: NativeMenuItemVm) =>
    buildApplicationMenuTree([item], (action) => invoked.push(action), {
      enabled: false,
      onZoom: () => {},
    });

  const hidden = findViewScratch(build(scratchItem()));
  expect(hidden?.disabled).toBe(false);
  expect(hidden?.icon).toBeUndefined();

  // Hidden with an active foreground process shows the same template dot icon as the Create menu.
  const busy = findViewScratch(build(scratchItem({ statusDot: true })));
  expect(busy?.icon).toBe(getIconAsset("terminal-active"));
  expect(busy?.disabled).toBe(false);
  busy?.onSelect?.();
  expect(invoked).toEqual(["toggle-scratch"]);

  const open = findViewScratch(
    build(scratchItem({ title: "Hide Scratch", displayLabel: "Hide Scratch  ⌘J" })),
  );
  expect(open?.label).toBe("Hide Scratch  ⌘J");
  expect(open?.icon).toBeUndefined();

  const offline = findViewScratch(build(scratchItem({ enabled: false, statusDot: true })));
  expect(offline?.disabled).toBe(true);
  // Disabled rows do not carry the foreground-active icon.
  expect(offline?.icon).toBeUndefined();
});

test("View zoom items show their shortcut as text and work only while Web content is visible", () => {
  const zoomed: DesktopPageZoom[] = [];
  const zoomItems = (enabled: boolean) => {
    const menu = buildApplicationMenuTree([], () => {}, {
      enabled,
      onZoom: (action) => zoomed.push(action),
    });
    const view = menu.find((item) => isObjectMenuItem(item) && item.label === "View");
    const submenu = isObjectMenuItem(view) ? (view.submenu ?? []) : [];
    return submenu.filter(isObjectMenuItem).filter((item) => item.label !== undefined);
  };

  const visible = zoomItems(true);
  expect(visible.map((item) => item.label)).toEqual([
    "Actual Size  ⌘0",
    "Zoom In  ⌘+",
    "Zoom Out  ⌘-",
  ]);
  expect(visible.every((item) => item.shortcut === undefined && !item.disabled)).toBe(true);
  for (const item of visible) item.onSelect?.();
  expect(zoomed).toEqual(["reset", "in", "out"]);

  expect(zoomItems(false).every((item) => item.disabled)).toBe(true);
});

test("the Sigo menu shows the update item below About and runs the action of its state", () => {
  const ran: string[] = [];
  const updateRow = (state: UpdaterStateKind, menuLabel: string, menuEnabled: boolean) => {
    const updateItem = updateMenuItem(
      { state, menuLabel, menuEnabled },
      {
        check: () => ran.push("check"),
        download: () => ran.push("download"),
        openDownloadPage: () => ran.push("openDownloadPage"),
        installAndRestart: () => ran.push("installAndRestart"),
      },
    );
    const zoom = { enabled: false, onZoom: () => {} };
    const menu = buildApplicationMenuTree([], () => {}, zoom, { updateItem });
    const sigo = menu.find((item) => isObjectMenuItem(item) && item.label === "Sigo");
    const [about, row] = (isObjectMenuItem(sigo) ? sigo.submenu : undefined) ?? [];
    expect(isObjectMenuItem(about) && about.role).toBe("about");
    if (!isObjectMenuItem(row)) throw new Error("no update item below About");
    return row;
  };

  const states: readonly (readonly [UpdaterStateKind, string, string])[] = [
    ["upToDate", "Check for Updates...", "check"],
    ["error", "Check for Updates...", "check"],
    ["available", "Download Update (v0.2.0)...", "download"],
    ["minimumVersionRequired", "Update Required (v0.2.0)...", "openDownloadPage"],
    ["readyToRestart", "Restart to Update (v0.2.0)...", "installAndRestart"],
  ];
  for (const [state, label, action] of states) {
    const row = updateRow(state, label, true);
    expect(row.label).toBe(label);
    expect(row.disabled).toBe(false);
    row.onSelect?.();
    expect(ran.splice(0)).toEqual([action]);
  }

  expect(updateRow("checking", "Checking for Updates...", false).disabled).toBe(true);
  expect(updateRow("downloading", "Downloading Update (40%)...", false).disabled).toBe(true);
});

test("the Sigo menu offers the command install below About and the update item", () => {
  const zoom = { enabled: false, onZoom: () => {} };
  const updateItem = { label: "Check for Updates..." };
  let installs = 0;
  const installCommand = () => {
    installs += 1;
  };
  const rows = (items: AppMenuItems) => {
    const [sigo] = buildApplicationMenuTree([], () => {}, zoom, items);
    return (isObjectMenuItem(sigo) ? sigo.submenu : undefined) ?? [];
  };
  const names = (items: AppMenuItems) =>
    rows(items)
      .slice(0, 4)
      .map((item) => (isObjectMenuItem(item) ? (item.label ?? item.role) : "separator"));

  expect(names({ updateItem, installCommand })).toEqual([
    "about",
    "Check for Updates...",
    "Install sigo command",
    "separator",
  ]);
  expect(names({ installCommand }).slice(0, 3)).toEqual([
    "about",
    "Install sigo command",
    "separator",
  ]);
  expect(names({ updateItem })).not.toContain("Install sigo command");

  const row = rows({ installCommand })[1];
  if (isObjectMenuItem(row)) row.onSelect?.();
  expect(installs).toBe(1);
});

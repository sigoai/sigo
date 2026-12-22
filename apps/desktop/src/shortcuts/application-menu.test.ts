import type { DesktopCommandId } from "@sigo/keymap";
import type { MenuItem } from "nsh/desktop";
import { expect, test } from "nsh/test";
import type { NativeMenuItemVm } from "sigo-native";

import { getIconAsset } from "../ui/index.ts";
import { buildApplicationMenuTree } from "./application-menu.ts";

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
    buildApplicationMenuTree([item], (action) => invoked.push(action));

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

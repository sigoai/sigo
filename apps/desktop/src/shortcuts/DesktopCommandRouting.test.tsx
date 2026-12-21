import { expect, test } from "nsh/test";

import { buildRustCommandInputs } from "../palette/palette-model.ts";
import {
  desktopCommandTitle,
  NEW_TERMINAL_DIALOG_COMMAND_TITLE,
  routeTerminalCreationCommand,
} from "./desktop-command-routing.ts";
import {
  buildDesktopMenuItems,
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";

test("new-terminal opens the DeskNewTerminal dialog while new-tab keeps createTab parity", () => {
  expect(routeTerminalCreationCommand("new-terminal", "sp-1")).toEqual({
    kind: "open-dialog",
    targetSpaceId: "sp-1",
  });
  expect(routeTerminalCreationCommand("new-terminal", "")).toEqual({ kind: "unavailable" });
  expect(routeTerminalCreationCommand("new-tab", "sp-1")).toEqual({ kind: "create-tab" });
  expect(routeTerminalCreationCommand("new-tab", "")).toEqual({ kind: "create-tab" });
  expect(routeTerminalCreationCommand("split-right", "sp-1")).toEqual({
    kind: "not-terminal-creation",
  });
});

test("desktop command titles mark the dialog-opening new-terminal command", () => {
  expect(desktopCommandTitle("new-terminal", false)).toBe(NEW_TERMINAL_DIALOG_COMMAND_TITLE);
  expect(desktopCommandTitle("new-tab", false)).toBe("New tab");
  expect(desktopCommandTitle("toggle-sidebar", true)).not.toBe(
    desktopCommandTitle("toggle-sidebar", false),
  );
});

test("native application menu and Command palette expose New terminal...", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);

  const menuItems = buildDesktopMenuItems(effective, {
    sidebarCollapsed: false,
    paletteOpen: false,
    hasActiveSpace: true,
    hasFocusedPane: true,
    hasFocusedTerminal: true,
    activeSpaceId: "sp-1",
    menuGeneration: 1,
  });
  const menuNewTerminal = menuItems.find((item) => item.id === "new-terminal");
  expect(menuNewTerminal?.title).toBe("New terminal...");
  expect(menuNewTerminal?.enabled).toBe(true);
  const menuNewTab = menuItems.find((item) => item.id === "new-tab");
  expect(menuNewTab?.title).toBe("New tab");
  expect(menuItems.find((item) => item.id === "split-right")?.enabled).toBe(true);

  const disabledMenu = buildDesktopMenuItems(effective, {
    sidebarCollapsed: false,
    paletteOpen: false,
    hasActiveSpace: false,
    hasFocusedPane: false,
    hasFocusedTerminal: false,
    activeSpaceId: "",
    menuGeneration: 2,
  });
  expect(disabledMenu.find((item) => item.id === "new-terminal")?.enabled).toBe(false);
  expect(disabledMenu.find((item) => item.id === "split-right")?.enabled).toBe(false);

  const paletteCommands = buildRustCommandInputs(undefined, effective, false);
  const paletteNewTerminal = paletteCommands.find((cmd) => cmd.targetId === "new-terminal");
  expect(paletteNewTerminal?.title).toBe("New terminal...");
  expect(paletteNewTerminal?.kind).toBe("command");
});

test("native View menu Scratch item follows open state, availability, and hidden foreground activity", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const base = {
    sidebarCollapsed: false,
    paletteOpen: false,
    hasActiveSpace: true,
    hasFocusedPane: true,
    hasFocusedTerminal: true,
    activeSpaceId: "sp-1",
    menuGeneration: 1,
  };
  const hidden = buildDesktopMenuItems(effective, {
    ...base,
    scratch: { open: false, canOpen: true, disabledReason: "", foregroundBusy: true },
  }).find((item) => item.id === "toggle-scratch");
  expect(hidden?.title).toBe("Toggle Scratch");
  expect(hidden?.displayLabel).toBe("Toggle Scratch  ⌘J");
  expect(hidden?.enabled).toBe(true);
  expect(hidden?.statusDot).toBe(true);

  const open = buildDesktopMenuItems(effective, {
    ...base,
    scratch: { open: true, canOpen: true, disabledReason: "", foregroundBusy: false },
  }).find((item) => item.id === "toggle-scratch");
  expect(open?.title).toBe("Hide Scratch");
  expect(open?.displayLabel).toBe("Hide Scratch  ⌘J");
  expect(open?.enabled).toBe(true);
  expect(open?.statusDot).toBe(false);

  const offline = buildDesktopMenuItems(effective, {
    ...base,
    scratch: { open: false, canOpen: false, disabledReason: "offline", foregroundBusy: true },
  }).find((item) => item.id === "toggle-scratch");
  expect(offline?.title).toBe("Toggle Scratch");
  expect(offline?.enabled).toBe(false);
  expect(offline?.statusDot).toBe(false);
});

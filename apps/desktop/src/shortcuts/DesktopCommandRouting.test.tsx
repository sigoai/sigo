import { expect, test } from "nsh/test";

import { buildRustCommandInputs } from "../palette/palette-model.ts";
import { registerComponentCommand, runComponentCommand } from "./command-handlers.ts";
import {
  desktopCommandTitle,
  NEW_TERMINAL_DIALOG_COMMAND_TITLE,
  routeTerminalCreationCommand,
} from "./desktop-command-routing.ts";
import {
  buildDesktopMenuItems,
  buildNshKeymapSpecs,
  buildTerminalEditBindings,
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  pageZoomForBinding,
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
  expect(desktopCommandTitle("new-tab", false)).toBe("New terminal on its own");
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
  expect(menuNewTab?.title).toBe("New terminal on its own");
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

test("default bindings reach a focused terminal without taking a text field's keys", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const specs = buildNshKeymapSpecs(effective);
  const binding = (keystroke: string) => specs.find((spec) => spec.keystroke === keystroke);

  expect(binding("cmd+b")?.when).toBe("notEditing");
  expect(binding("cmd+f")?.action).toBe("terminal-search");
  expect(binding("shift+cmd+e")?.action).toBe("toggle-files");
  // Holding a key steps through tabs but creates one Space.
  expect(binding("shift+cmd+]")?.repeat).toBe(true);
  expect(binding("cmd+n")?.repeat).toBe(false);
  // Line editing belongs to the terminal alone, so NSH never binds it.
  expect(binding("cmd+left")).toBe(undefined);
  const edits = buildTerminalEditBindings(effective).map(({ action, keystroke, when }) => ({
    action,
    keystroke,
    when,
  }));
  expect(edits).toEqual([
    { action: "word-left", keystroke: "alt+left", when: "terminal" },
    { action: "word-right", keystroke: "alt+right", when: "terminal" },
    { action: "delete-word", keystroke: "alt+backspace", when: "terminal" },
    { action: "line-start", keystroke: "cmd+left", when: "terminal" },
    { action: "line-end", keystroke: "cmd+right", when: "terminal" },
    { action: "delete-line", keystroke: "cmd+backspace", when: "terminal" },
  ]);
});

test("a Command without an implementation has no key and a disabled menu item", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const specs = buildNshKeymapSpecs(effective);
  expect(specs.some((spec) => spec.action === "open-ready-explainer")).toBe(false);
  const command = buildRustCommandInputs(undefined, effective, false).find(
    ({ targetId }) => targetId === "open-ready-explainer",
  );
  expect(command?.disabled).toBe(true);
});

test("a component command runs in the component that owns the target", () => {
  const ran: string[] = [];
  const disposeOther = registerComponentCommand("rename-pane", () => false);
  const dispose = registerComponentCommand("rename-pane", () => {
    ran.push("focused");
    return true;
  });
  expect(runComponentCommand("rename-pane")).toBe(true);
  expect(ran).toEqual(["focused"]);
  dispose();
  expect(runComponentCommand("rename-pane")).toBe(false);
  disposeOther();
});

test("the default font chords zoom visible Web content", () => {
  const specs = buildNshKeymapSpecs(resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES));
  const zoomOf = (action: string) => [
    ...new Set(specs.filter((spec) => spec.action === action).map(pageZoomForBinding)),
  ];
  expect(zoomOf("font-increase")).toEqual(["in"]);
  expect(zoomOf("font-decrease")).toEqual(["out"]);
  expect(zoomOf("font-reset")).toEqual(["reset"]);
  expect(zoomOf("toggle-sidebar")).toEqual([undefined]);
  // A binding that also fires in a focused terminal keeps its own command.
  expect(pageZoomForBinding({ keystroke: "cmd+0", when: "always" })).toBe(undefined);
});

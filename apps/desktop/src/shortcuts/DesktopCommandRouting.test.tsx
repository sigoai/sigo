import { DESKTOP_COMMAND_IDS, type ShortcutOverride, type ShortcutPress } from "@sigo/keymap";
import { expect, test } from "nsh/test";
import type { LayoutShellSnapshot } from "sigo-native";

import { buildRustCommandInputs } from "../palette/palette-model.ts";
import { makeFixtureLayoutSnapshot, makeFixtureWebSurface } from "../shell/fixture-snapshots.ts";
import { registerComponentCommand, runComponentCommand } from "./command-handlers.ts";
import {
  DESKTOP_SHORTCUT_IDS,
  type DesktopCommandContext,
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
  desktopPreferences,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";
import { checkDesktopOverride } from "./override-check.ts";
import { rightPanelInFront } from "./right-panel.ts";
import {
  type DiagnosticPreviewContext,
  evaluateShortcutDiagnostic,
  previewKeyboardBackupImport,
} from "./shortcut-diagnostics.ts";
import { taskListInFront } from "./task-list-in-front.ts";

/** What the Commands see in a window that shows terminals. */
function context(layout?: LayoutShellSnapshot): DesktopCommandContext {
  return {
    layout,
    sidebarCollapsed: false,
    rightPanel: rightPanelInFront(undefined, layout, false),
  };
}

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
  expect(desktopCommandTitle("new-terminal", context())).toBe(NEW_TERMINAL_DIALOG_COMMAND_TITLE);
  expect(desktopCommandTitle("new-tab", context())).toBe("New tab");
  expect(desktopCommandTitle("toggle-sidebar", { ...context(), sidebarCollapsed: true })).not.toBe(
    desktopCommandTitle("toggle-sidebar", context()),
  );
});

test("native application menu and Command palette expose New terminal…", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);

  const menuItems = buildDesktopMenuItems(effective, {
    ...context(makeFixtureLayoutSnapshot("dark", false, true)),
    paletteOpen: false,
  });
  const menuNewTerminal = menuItems.find((item) => item.id === "new-terminal");
  expect(menuNewTerminal?.title).toBe("New terminal…");
  expect(menuNewTerminal?.enabled).toBe(true);
  const menuNewTab = menuItems.find((item) => item.id === "new-tab");
  expect(menuNewTab?.title).toBe("New tab");
  expect(menuItems.find((item) => item.id === "split-right")?.enabled).toBe(true);

  const disabledMenu = buildDesktopMenuItems(effective, {
    ...context(makeFixtureLayoutSnapshot("dark", false, false)),
    paletteOpen: false,
  });
  expect(disabledMenu.find((item) => item.id === "new-terminal")?.enabled).toBe(false);
  expect(disabledMenu.find((item) => item.id === "split-right")?.enabled).toBe(false);

  const paletteCommands = buildRustCommandInputs(context(), effective, false);
  const paletteNewTerminal = paletteCommands.find((cmd) => cmd.targetId === "new-terminal");
  expect(paletteNewTerminal?.title).toBe("New terminal…");
  expect(paletteNewTerminal?.kind).toBe("command");
});

test("native View menu Scratch item follows open state, availability, and hidden foreground activity", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const base = {
    ...context(makeFixtureLayoutSnapshot("dark", false, true)),
    paletteOpen: false,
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
  // One key: it searches the terminal, and with a page in front the Task list on it.
  expect(binding("cmd+f")).toMatchObject({
    action: "terminal-search",
    pageAction: "find-in-view",
    when: "notEditing",
  });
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

test("native nullable shortcut fields preserve saved bindings and explicit false options", () => {
  const saved = desktopPreferences({
    ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
    bindings: [
      { action: "command-palette", scope: "workbench", kind: "unbound" },
      {
        action: "word-left",
        scope: "terminal",
        kind: "bind",
        trigger: { kind: "character", key: "u", modifiers: ["Shift", "Meta"] },
        keepDefault: false,
      },
    ],
  });
  const parsed = parseDesktopKeyboardPreferences(saved);
  expect(parsed.bindings.map(({ action }) => action)).toEqual(["command-palette", "word-left"]);
  const binding = parsed.bindings[1];
  expect(binding?.kind === "bind" && binding.keepDefault).toBe(false);
});

test("a saved key of a removed Command does not reset the other keys", () => {
  const kept = {
    action: "new-tab",
    scope: "workbench",
    kind: "bind",
    trigger: { kind: "character", key: "y", modifiers: ["Meta"] },
  };
  const stored = {
    ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
    bindings: [{ action: "home", scope: "workbench", kind: "unbound" }, kept],
  };
  const parsed = parseDesktopKeyboardPreferences(stored);
  expect(parsed.bindings.map(({ action }) => action)).toEqual(["new-tab"]);
});

test("every Command has a menu item and a palette row", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const menu = buildDesktopMenuItems(effective, {
    ...context(makeFixtureLayoutSnapshot("dark", false, true)),
    paletteOpen: false,
  }).map(({ id }) => id);
  const palette = buildRustCommandInputs(context(), effective, false).map(
    ({ targetId }) => targetId,
  );
  expect(menu).toEqual([...DESKTOP_COMMAND_IDS]);
  for (const id of ["rename-tab", "next-tab", "resize-split", "open-ready-explainer"]) {
    expect(palette).toContain(id);
  }
});

test("Commands that only the Web runs have no menu item, palette row or key setting", () => {
  const webOnly = new Set(["show-changes", "open-scratch-as-pane"]);
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const menu = buildDesktopMenuItems(effective, {
    ...context(makeFixtureLayoutSnapshot("dark", false, true)),
    paletteOpen: false,
  }).map(({ id }) => id);
  const palette = buildRustCommandInputs(context(), effective, false).map(
    ({ targetId }) => targetId,
  );
  const settings: readonly string[] = DESKTOP_SHORTCUT_IDS;
  for (const offered of [menu, palette, settings]) {
    expect(offered).toContain("toggle-scratch");
    expect(offered.filter((id) => webOnly.has(id))).toEqual([]);
  }
});

test("Open ready Explainer has its key and says why it is off without a ready Explainer", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  expect(
    buildNshKeymapSpecs(effective).find((spec) => spec.keystroke === "shift+cmd+x")?.action,
  ).toBe("open-ready-explainer");

  const layout = makeFixtureLayoutSnapshot("dark", false, true);
  const menuItem = (explainerReady: boolean) =>
    buildDesktopMenuItems(effective, {
      ...context(layout),
      paletteOpen: false,
      explainerReady,
    }).find(({ id }) => id === "open-ready-explainer");
  const paletteReason = (explainerReady: boolean) =>
    buildRustCommandInputs({ ...context(layout), explainerReady }, effective, false).find(
      ({ targetId }) => targetId === "open-ready-explainer",
    )?.unavailableReason;

  expect(menuItem(false)?.enabled).toBe(false);
  expect(paletteReason(false)).toBe("Requires a ready Explainer");
  expect(menuItem(true)?.enabled).toBe(true);
  expect(paletteReason(true)).toBe(null);
});

test("Find in view needs a page with a Task list in front", () => {
  const surface = makeFixtureWebSurface("dark");
  const inFront = (kind: "workbench" | "page" | "peek", activeRoute: string) =>
    taskListInFront({ ...surface, presentation: { kind }, activeRoute });
  expect(inFront("page", "/payments/tasks?view=board")).toBe(true);
  expect(inFront("page", "/payments/projects/checkout-0123456789ab")).toBe(true);
  expect(inFront("page", "/payments/documents")).toBe(false);
  expect(inFront("workbench", "/payments/tasks")).toBe(false);
  expect(inFront("peek", "/explainers/e-1")).toBe(false);

  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const base = context(makeFixtureLayoutSnapshot("dark", false, true));
  const item = (taskList: boolean) =>
    buildDesktopMenuItems(effective, {
      ...base,
      paletteOpen: false,
      taskListInFront: taskList,
    }).find(({ id }) => id === "find-in-view");
  expect(item(true)).toMatchObject({ menu: "view", enabled: true, shortcutLabel: "\u2318F" });
  expect(item(false)?.enabled).toBe(false);
});

test("saved keys survive the removal of the Move tab Command", () => {
  const trigger = { kind: "character", key: "y", modifiers: ["Meta", "Shift"] };
  const preferences = parseDesktopKeyboardPreferences({
    ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
    autoCopy: true,
    bindings: [
      { action: "move-tab", kind: "bind", scope: "workbench", trigger },
      { action: "new-terminal", kind: "bind", scope: "workbench", trigger },
    ],
  });
  expect(preferences.autoCopy).toBe(true);
  const specs = buildNshKeymapSpecs(resolveDesktopBindings(preferences));
  expect(specs.find((spec) => spec.keystroke === "shift+cmd+y")?.action).toBe("new-terminal");
});

test("the palette says what an unavailable Command needs", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const reasons = (layout: LayoutShellSnapshot) =>
    new Map(
      buildRustCommandInputs(context(layout), effective, false).map((command) => [
        command.targetId,
        command.unavailableReason,
      ]),
    );

  const single = makeFixtureLayoutSnapshot("dark", false, true);
  const alone = reasons({ ...single, closedHistoryLen: 0 });
  expect(alone.get("focus-pane-left")).toBe("Requires a pane to the left");
  expect(alone.get("toggle-pane-zoom")).toBe("Requires a split pane");
  expect(alone.get("resize-split")).toBe("Requires a resizable split");
  expect(alone.get("next-tab")).toBe("Requires another tab to switch to");
  expect(alone.get("select-tab-2")).toBe("Requires a tab at this position");
  expect(alone.get("reopen-closed")).toBe("Nothing closed to reopen");
  expect(alone.get("split-right")).toBe(null);
  expect(alone.get("select-tab-1")).toBe(null);
  expect(alone.get("command-palette")).toBe(null);

  const [first] = single.panes;
  const [firstTab] = single.tabs;
  if (!first || !firstTab) throw new Error("the fixture has one pane");
  const split: LayoutShellSnapshot = {
    ...single,
    closedHistoryLen: 1,
    tabs: [{ ...firstTab, paneCount: 2 }],
    panes: [first, { ...first, paneId: "p2", terminalId: "t2", focused: false }],
    focusDirections: ["right" as const],
  };
  const beside = reasons(split);
  expect(beside.get("focus-pane-right")).toBe(null);
  expect(beside.get("focus-pane-left")).toBe("Requires a pane to the left");
  expect(beside.get("focus-pane-down")).toBe("Requires a pane below");
  expect(beside.get("toggle-pane-zoom")).toBe(null);
  expect(beside.get("resize-split")).toBe(null);
  const zoomed = reasons({ ...split, zoomedPaneId: "p1" });
  expect(zoomed.get("resize-split")).toBe("Requires a resizable split");
  expect(beside.get("reopen-closed")).toBe(null);
  // Both terminals are in one tab.
  expect(beside.get("select-tab-2")).toBe("Requires a tab at this position");
  expect(beside.get("next-tab")).toBe("Requires another tab to switch to");
  const tabs = reasons({ ...split, tabs: [firstTab, { ...firstTab, id: "tab-2" }] });
  expect(tabs.get("select-tab-2")).toBe(null);
  expect(tabs.get("next-tab")).toBe(null);

  const empty = reasons(makeFixtureLayoutSnapshot("dark", false, false));
  expect(empty.get("split-right")).toBe("Requires an editable terminal pane");
  expect(empty.get("new-tab")).toBe("Requires an available Space");
  expect(empty.get("insert-file")).toBe("Requires an editable terminal pane");
  expect(empty.get("copy-terminal-id")).toBe("No focused terminal pane or open Peek");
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

test("the right panel command names what is beside the page in front", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  // It works while a page has the keyboard, and the page is told not to act on the key itself.
  const keys = buildNshKeymapSpecs(effective).filter(
    ({ action }) => action === "toggle-right-panel",
  );
  expect(keys.map(({ keystroke, when }) => [keystroke, when])).toEqual([["alt+cmd+b", "always"]]);

  const layout = makeFixtureLayoutSnapshot("dark", false, true);
  const web = makeFixtureWebSurface("dark");
  const page = (kind: "none" | "botHomeClosed" | "botHomeOpen", dialog = false) => ({
    ...web,
    presentation: { kind: "page" as const },
    rightPanel: { kind },
    dialog,
  });
  const items = (rightPanel: DesktopCommandContext["rightPanel"], shown = layout) => {
    const now = { ...context(shown), rightPanel };
    const menu = buildDesktopMenuItems(effective, {
      ...now,
      paletteOpen: false,
    });
    const palette = buildRustCommandInputs(now, effective, false);
    return (["toggle-right-panel", "toggle-files"] as const).map((action) => {
      const item = menu.find(({ id }) => id === action);
      const row = palette.find(({ targetId }) => targetId === action);
      expect(row?.title).toBe(item?.title);
      expect(row?.unavailableReason === null).toBe(item?.enabled);
      return [item?.title, item?.enabled];
    });
  };

  expect(items(rightPanelInFront(web, layout, false))).toEqual([
    ["Show files", true],
    ["Files", true],
  ]);
  expect(items(rightPanelInFront(web, layout, true))[0]).toEqual(["Hide files", true]);
  expect(items(rightPanelInFront(page("botHomeClosed"), layout, true))).toEqual([
    ["Show Bot home", true],
    ["Files", false],
  ]);
  expect(items(rightPanelInFront(page("botHomeOpen"), layout, false))[0]).toEqual([
    "Hide Bot home",
    true,
  ]);
  // Workspaces and New Bot have no panel, and Files must not act behind them.
  for (const behind of [page("none"), page("none", true)]) {
    expect(items(rightPanelInFront(behind, layout, true))).toEqual([
      ["Toggle right panel", false],
      ["Files", false],
    ]);
  }
  // Neither has a Space without terminals.
  const empty = { ...layout, tabs: [], panes: [] };
  expect(items(rightPanelInFront(web, empty, true), empty)[0]).toEqual([
    "Toggle right panel",
    false,
  ]);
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

test("the menu bar and the palette agree on which Commands can run", () => {
  const effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES);
  const enabled = (layout: LayoutShellSnapshot, scratchFocused = false) =>
    buildDesktopMenuItems(effective, {
      ...context(layout),
      paletteOpen: false,
      scratchFocused,
    })
      .filter((item) => item.enabled)
      .map((item) => item.id);

  const single = makeFixtureLayoutSnapshot("dark", false, true);
  const none = makeFixtureLayoutSnapshot("dark", false, false);
  for (const layout of [single, none]) {
    expect(enabled(layout)).toEqual(
      buildRustCommandInputs(context(layout), effective, false)
        .filter((command) => command.unavailableReason === null)
        .map((command) => command.targetId)
        .filter((id) => DESKTOP_COMMAND_IDS.some((action) => action === id)),
    );
  }
  expect(enabled(single)).not.toContain("resize-split");
  expect(enabled(single)).toContain("split-right");
  expect(enabled(none)).not.toContain("terminal-search");
  // The search and the zoom act on what covers the panes.
  const peeking = { ...none, peek: { ...none.peek, open: true } };
  expect(enabled(peeking)).toContain("terminal-search");
  expect(enabled(single)).not.toContain("toggle-pane-zoom");
  expect(enabled(single, true)).toContain("toggle-pane-zoom");
});

test("a new key names every shortcut it takes from, also when programs use it", () => {
  const key = (name: string) => ({ kind: "character", key: name, modifiers: ["Alt"] }) as const;
  const bind = (action: "word-left" | "word-right", name: string): ShortcutOverride => ({
    action,
    scope: "terminal",
    kind: "bind",
    trigger: { ...key(name), modifiers: ["Alt"] },
  });
  const preferences = {
    ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
    bindings: [{ ...bind("word-right", "b"), allowProgramInput: true }],
  };
  expect(checkDesktopOverride(preferences, bind("word-left", "b"))).toEqual({
    reason: "confirm-program-input",
    clashes: ["word-right"],
  });
  expect(checkDesktopOverride(preferences, bind("word-left", "u"))).toEqual({
    reason: "confirm-program-input",
    clashes: [],
  });
  const lineStart = { kind: "named", key: "ArrowLeft", modifiers: ["Meta"] } as const;
  expect(
    checkDesktopOverride(preferences, {
      action: "word-left",
      scope: "terminal",
      kind: "bind",
      trigger: { ...lineStart, modifiers: ["Meta"] },
    }),
  ).toEqual({ reason: "conflict", clashes: ["line-start"] });
});

test("a keyboard backup keeps changed terminal editing keys", () => {
  const preview = previewKeyboardBackupImport(
    JSON.stringify({
      ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
      bindings: [{ action: "word-left", scope: "terminal", kind: "unbound" }],
    }),
  );
  expect(preview.unknownActions).toEqual([]);
  expect(preview.preferences?.bindings.map(({ action }) => action)).toEqual(["word-left"]);
});

test("Test a shortcut names the keys that a terminal takes itself", () => {
  const press = (key: string, held: Partial<ShortcutPress> = {}): ShortcutPress => ({
    key,
    code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...held,
  });
  const say = (
    pressed: ShortcutPress,
    context: DiagnosticPreviewContext,
    effective = resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES),
  ) => {
    const result = evaluateShortcutDiagnostic(pressed, context, effective);
    return [result?.owner, result?.actionTitle, result?.executable];
  };
  const wordLeft = press("ArrowLeft", { altKey: true });
  const nextMatch = press("g", { metaKey: true });

  expect(say(wordLeft, "terminal-input")).toEqual(["app", "Move back one word", true]);
  expect(say(wordLeft, "terminal-output")).toEqual(["app", "Move back one word", false]);
  expect(say(nextMatch, "terminal-output")).toEqual(["app", "Next match", true]);
  expect(say(nextMatch, "workbench")).toEqual(["app", "Next match", false]);
  // Enter belongs to the program while the person types.
  expect(say(press("Enter"), "terminal-output")).toEqual(["app", "Enter terminal input", true]);
  expect(say(press("Enter"), "terminal-input")).toEqual(["terminal", "Passed to terminal", true]);

  // A key that a person cleared goes to the program.
  const cleared = resolveDesktopBindings({
    ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
    bindings: [{ action: "word-left", scope: "terminal", kind: "unbound" }],
  });
  expect(say(wordLeft, "terminal-input", cleared)).toEqual([
    "terminal",
    "Passed to terminal",
    true,
  ]);
});

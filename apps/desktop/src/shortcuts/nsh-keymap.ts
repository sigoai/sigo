// Pure converter generating NSH `keymap.bind(...)` registrations and native macOS menu items
// directly from `@sigo/commands` + `@sigo/keymap` with zero hand-copied shortcut tables (SIGO-1057).
import { desktopMenuOf } from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  desktopDefaultChords,
  desktopPageZoomAction,
  isFixedShortcut,
  isNavigationShortcut,
  isShortcutId,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  keyboardPreferencesSchema,
  resolveShortcutBindings,
  shortcutTriggerLabel,
  triggerFromDefault,
  type Binding,
  type DesktopCommandId,
  type EffectiveShortcutBindings,
  type KeyboardPreferences,
  type ShortcutBindingEnvironment,
  type ShortcutId,
  type ShortcutTrigger,
} from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import type {
  KeyboardPreferences as NativeKeyboardPreferences,
  NativeMenuItemVm,
  RegisteredKeyBindingVm,
} from "sigo-native";

import type { ScratchMenuState } from "../workbench/scratch/scratch-sheet-model.ts";
import {
  DESKTOP_SHORTCUT_IDS,
  desktopCommandTitle,
  desktopCommandUnavailableReason,
  type DesktopCommandContext,
} from "./desktop-command-routing.ts";

export const MACOS_DESKTOP_ENVIRONMENT: ShortcutBindingEnvironment = {
  host: "desktop",
  platform: "macos",
  apple: true,
};

export const DEFAULT_DESKTOP_KEYBOARD_PREFERENCES: KeyboardPreferences = {
  version: 3,
  host: "desktop",
  platform: "macos",
  autoCopy: false,
  bindings: [],
};

/**
 * Editor keys that MUST NEVER be bound with `{ when: "always" }` so TipTap in `sigo.webview`
 * and native text inputs keep formatting and editing keys (ADR-0087 Gate 4, SIGO-1057, SIGO-1059).
 */
const EDITOR_PROTECTED_KEYSTROKES = new Set<string>([
  "cmd+b",
  "cmd+i",
  "cmd+u",
  "cmd+z",
  "shift+cmd+z",
  "cmd+a",
  "cmd+c",
  "cmd+v",
  "cmd+x",
]);

/**
 * macOS platform-reserved keystrokes rejected by NSH `keymap.bind` (`nsh_core::keymap::Keystroke::reserved`).
 */
const MACOS_RESERVED_KEYSTROKES = new Set<string>([
  "cmd+q",
  "cmd+h",
  "alt+cmd+h",
  "cmd+m",
  "ctrl+cmd+f",
]);

/**
 * App-global workbench actions that should fire even when focus is inside a WebView / text input
 * (subject to editor-key exclusion above, ADR-0087 Gate 4).
 */
const ALWAYS_WHEN_ACTIONS = new Set<ShortcutId>([
  "command-palette",
  "search-spaces",
  "search-commands",
  "toggle-scratch",
  "close-pane",
  "close-tab",
  "close-window",
  "new-tab",
  "new-space",
  "next-attention",
  "split-right",
  "split-down",
  "select-tab-1",
  "select-tab-2",
  "select-tab-3",
  "select-tab-4",
  "select-tab-5",
  "select-tab-6",
  "select-tab-7",
  "select-tab-8",
  "select-last-tab",
  "previous-tab",
  "next-tab",
  "previous-pane",
  "next-pane",
  "toggle-right-panel",
  "settings",
]);

const SHIFTED_US_TO_BASE: Readonly<Record<string, string>> = {
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "plus",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

const PHYSICAL_CODE_TO_NSH_KEY: Readonly<Record<string, string>> = {
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
  Space: "space",
  Enter: "enter",
  Escape: "escape",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  NumpadAdd: "plus",
  NumpadSubtract: "-",
  NumpadEqual: "=",
  NumpadEnter: "enter",
};

const NAMED_KEY_TO_NSH_KEY: Readonly<Record<string, string>> = {
  Enter: "enter",
  Escape: "escape",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

export function isEditorProtectedKeystroke(keystroke: string): boolean {
  return EDITOR_PROTECTED_KEYSTROKES.has(keystroke.toLowerCase());
}

export function isMacosReservedKeystroke(keystroke: string): boolean {
  return MACOS_RESERVED_KEYSTROKES.has(keystroke.toLowerCase());
}

/**
 * Pure converter translating a `@sigo/keymap` `ShortcutTrigger` into an NSH `keymap.bind`
 * keystroke string (e.g. `"cmd+k"`, `"ctrl+shift+y"`, `"shift+cmd+["`).
 * Returns `undefined` for triggers that cannot be represented or are reserved by macOS/NSH.
 */
export function shortcutTriggerToNshKeystroke(trigger: ShortcutTrigger): string | undefined {
  let ctrl = trigger.modifiers.includes("Control");
  const alt = trigger.modifiers.includes("Alt");
  let shift = trigger.modifiers.includes("Shift");
  const cmd = trigger.modifiers.includes("Meta");

  let key: string | undefined;
  if (trigger.kind === "character") {
    if (trigger.key === " ") {
      key = "space";
    } else if (trigger.key === "+") {
      key = "plus";
    } else if (SHIFTED_US_TO_BASE[trigger.key]) {
      shift = true;
      key = SHIFTED_US_TO_BASE[trigger.key];
    } else if (/^[\x21-\x7e]$/.test(trigger.key)) {
      key = trigger.key.toLowerCase();
    }
  } else if (trigger.kind === "named") {
    if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(trigger.key)) {
      key = trigger.key.toLowerCase();
    } else {
      key = NAMED_KEY_TO_NSH_KEY[trigger.key];
    }
  } else {
    if (/^Key[A-Z]$/.test(trigger.code)) {
      key = trigger.code.slice(3).toLowerCase();
    } else if (/^Digit[0-9]$/.test(trigger.code)) {
      key = trigger.code.slice(5);
    } else if (/^Numpad[0-9]$/.test(trigger.code)) {
      key = trigger.code.slice(6);
    } else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(trigger.code)) {
      key = trigger.code.toLowerCase();
    } else {
      key = PHYSICAL_CODE_TO_NSH_KEY[trigger.code];
    }
  }

  if (!key) return undefined;

  const parts: string[] = [];
  if (ctrl) parts.push("ctrl");
  if (alt) parts.push("alt");
  if (shift) parts.push("shift");
  if (cmd) parts.push("cmd");
  parts.push(key);

  const keystroke = parts.join("+");
  if (isMacosReservedKeystroke(keystroke)) return undefined;
  return keystroke;
}

/** The catalog keys of `action` as NSH keystrokes, for a fixed key bound outside the Command table. */
export function defaultNshKeystrokes(action: ShortcutId): readonly string[] {
  return desktopDefaultChords(action, "macos").flatMap((chord) => {
    const trigger = triggerFromDefault(chord);
    return (trigger && shortcutTriggerToNshKeystroke(trigger)) ?? [];
  });
}

export interface NshKeymapSpec {
  readonly action: DesktopCommandId;
  readonly keystroke: string;
  readonly when: "always" | "notEditing";
  readonly repeat: boolean;
  readonly scope: Binding["scope"];
  readonly label: string;
}

/**
 * Decides NSH `when` option for a binding:
 * - Editor-protected keys (`cmd+b`, `cmd+i`, `cmd+u`, `cmd+z`, `shift+cmd+z`, `cmd+a`, `cmd+c`,
 *   `cmd+v`, `cmd+x`) ALWAYS use `"notEditing"` so TipTap and text inputs are never hijacked.
 * - App-global workbench combos use `"always"`.
 * - A `"workbench"` binding uses `"notEditing"`: its chord belongs to the program in a terminal.
 * - All other bindings use `"notEditing"` (safe while editing).
 *
 * NSH counts a focused `sigo.pane` as a text editor, so it never fires `"notEditing"` there. The
 * native terminal matches those bindings itself (`terminal_keys.rs`).
 */
export function nshWhenForBinding(
  action: ShortcutId,
  keystroke: string,
  scope: Binding["scope"] = "application",
): "always" | "notEditing" {
  if (scope === "workbench" || isEditorProtectedKeystroke(keystroke)) return "notEditing";
  if (ALWAYS_WHEN_ACTIONS.has(action)) return "always";
  return "notEditing";
}

export function parseDesktopKeyboardPreferences(stored: unknown): KeyboardPreferences {
  // A saved key of a Command that is gone is left out, so the other keys still load.
  const value =
    typeof stored === "object" &&
    stored !== null &&
    "bindings" in stored &&
    Array.isArray(stored.bindings)
      ? {
          ...stored,
          bindings: stored.bindings.filter((entry: { action?: unknown } | null) =>
            isShortcutId(entry?.action),
          ),
        }
      : stored;
  const parsed = keyboardPreferencesSchema.safeParse(value);
  return parsed.success && parsed.data.host === "desktop"
    ? parsed.data
    : DEFAULT_DESKTOP_KEYBOARD_PREFERENCES;
}

export function desktopPreferences(preferences: KeyboardPreferences): NativeKeyboardPreferences {
  if (preferences.host !== "desktop") throw new Error("Choose a Desktop keyboard backup.");
  return {
    ...preferences,
    optionMode: preferences.optionMode ?? null,
    terminalExit: preferences.terminalExit ?? null,
    bindings: preferences.bindings.map((entry) =>
      entry.kind === "bind"
        ? {
            ...entry,
            aliases: entry.aliases ?? null,
            allowProgramInput: entry.allowProgramInput ?? null,
            keepDefault: entry.keepDefault ?? null,
          }
        : entry,
    ),
  };
}

export function resolveDesktopBindings(
  preferences: KeyboardPreferences,
): EffectiveShortcutBindings {
  return resolveShortcutBindings(
    MACOS_DESKTOP_ENVIRONMENT,
    DESKTOP_SHORTCUT_IDS,
    preferences.bindings,
  );
}

/**
 * Generates NSH `keymap.bind(...)` specs directly from `@sigo/keymap`'s resolved bindings
 * over `DESKTOP_COMMAND_IDS` (zero hand-copied shortcut tables).
 */
export function buildNshKeymapSpecs(
  effective: EffectiveShortcutBindings,
): readonly NshKeymapSpec[] {
  const seenKeystrokes = new Set<string>();
  const specs: NshKeymapSpec[] = [];
  for (const binding of effective.bindings) {
    if (isFixedShortcut(binding.action, MACOS_DESKTOP_ENVIRONMENT)) continue;
    const action = DESKTOP_COMMAND_IDS.find((id) => id === binding.action);
    if (!action) continue;
    const keystroke = shortcutTriggerToNshKeystroke(binding.trigger);
    if (!keystroke || seenKeystrokes.has(keystroke)) continue;
    seenKeystrokes.add(keystroke);
    specs.push({
      action,
      keystroke,
      when: nshWhenForBinding(action, keystroke, binding.scope),
      // Holding a key steps through tabs, panes, sizes and history, and creates only one Space.
      repeat:
        isTerminalViewShortcut(action) ||
        (isNavigationShortcut(action) && !action.startsWith("select-")),
      scope: binding.scope,
      label: shortcutTriggerLabel(binding.trigger, true),
    });
  }
  return specs;
}

/**
 * The page zoom a pressed binding asks for while Web content is visible. A binding that fires in
 * every focus (`"always"`) keeps its own command, because a terminal may have the keyboard.
 */
export function pageZoomForBinding(
  spec: Pick<NshKeymapSpec, "keystroke" | "when">,
): DesktopPageZoom | undefined {
  if (spec.when === "always") return undefined;
  const parts = spec.keystroke.split("+");
  const key = parts.at(-1) ?? "";
  return desktopPageZoomAction(
    {
      key: key === "plus" ? "+" : key,
      altKey: parts.includes("alt"),
      ctrlKey: parts.includes("ctrl"),
      metaKey: parts.includes("cmd"),
      shiftKey: parts.includes("shift"),
    },
    true,
  );
}

/** Line-editing chords only a focused terminal takes; NSH never binds them, so text fields keep them. */
export function buildTerminalEditBindings(
  effective: EffectiveShortcutBindings,
): readonly RegisteredKeyBindingVm[] {
  return effective.bindings.flatMap((binding) => {
    if (!isTerminalEditShortcut(binding.action)) return [];
    const keystroke = shortcutTriggerToNshKeystroke(binding.trigger);
    if (!keystroke) return [];
    return [
      {
        action: binding.action,
        keystroke,
        when: "terminal",
        repeat: true,
        scope: binding.scope,
        label: shortcutTriggerLabel(binding.trigger, true),
      },
    ];
  });
}

export function buildTerminalPassKeystrokes(
  effective: EffectiveShortcutBindings,
): readonly string[] {
  const passes = new Set<string>();
  for (const binding of effective.terminalPasses) {
    const keystroke = shortcutTriggerToNshKeystroke(binding.trigger);
    if (keystroke) passes.add(keystroke);
  }
  return [...passes];
}

export interface DesktopMenuContext extends DesktopCommandContext {
  readonly paletteOpen: boolean;
  /** Scratch has the keyboard, so the pane zoom acts on it. */
  readonly scratchFocused?: boolean;
  readonly activeSpaceId: string;
  readonly menuGeneration: number;
  readonly scratch?: ScratchMenuState;
}

/**
 * Builds native macOS menu item view-models from `DESKTOP_COMMAND_IDS`, `desktopCommandTitle`,
 * and `desktopMenuOf`.
 */
export function buildDesktopMenuItems(
  effective: EffectiveShortcutBindings,
  context: DesktopMenuContext,
): readonly NativeMenuItemVm[] {
  const byAction = new Map<ShortcutId, string[]>();
  for (const binding of effective.bindings) {
    const label = shortcutTriggerLabel(binding.trigger, true);
    const list = byAction.get(binding.action) ?? [];
    if (!list.includes(label)) list.push(label);
    byAction.set(binding.action, list);
  }

  return DESKTOP_COMMAND_IDS.map((action) => {
    const scratch = context.scratch;
    const scratchToggle = action === "toggle-scratch" && scratch !== undefined;
    const title = scratchToggle
      ? scratch.open
        ? "Hide Scratch"
        : "Toggle Scratch"
      : desktopCommandTitle(action, context);
    const primaryLabel = byAction.get(action)?.[0] ?? "";
    const displayLabel = primaryLabel ? `${title}  ${primaryLabel}` : title;
    const paletteEntry =
      action === "command-palette" ||
      action === "search-commands" ||
      action === "search-spaces" ||
      action === "keyboard-settings";
    const enabled =
      (!context.paletteOpen || paletteEntry) &&
      (desktopCommandUnavailableReason(action, context) === null ||
        (action === "toggle-pane-zoom" && context.scratchFocused === true)) &&
      (!scratchToggle || scratch.open || scratch.canOpen);
    const statusDot =
      scratchToggle &&
      !scratch.open &&
      scratch.foregroundBusy &&
      scratch.canOpen &&
      scratch.disabledReason.length === 0;

    return {
      id: action,
      menu: desktopMenuOf(action),
      title,
      shortcutLabel: primaryLabel,
      displayLabel,
      // Display-only label: key dispatch flows through NSH `keymap.bind` (never double-fires).
      accelerator: "",
      enabled,
      statusDot,
      generation: context.menuGeneration,
      targetSpaceId: context.activeSpaceId,
    };
  });
}

export function toRegisteredBindingVm(spec: NshKeymapSpec): RegisteredKeyBindingVm {
  const { action, keystroke, when, repeat, scope, label } = spec;
  return { action, keystroke, when, repeat, scope, label };
}

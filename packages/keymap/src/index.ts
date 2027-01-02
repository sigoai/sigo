import { appleKeyLabel, pcKeyLabel } from "./binding-trigger.ts";
import {
  PANE_NAVIGATION_ACTIONS,
  TAB_NAVIGATION_ACTIONS,
  TERMINAL_VIEW_SHORTCUTS,
  desktopDefaultChords,
  isTerminalFontShortcut,
  type DesktopPlatform,
  type ShortcutId,
} from "./desktop-defaults.ts";
import { desktopLayoutCharacter, periodShortcutCharacter } from "./key-character.ts";

export { desktopLayoutCharacter, macosMetaAltLetter, macosShiftBracket } from "./key-character.ts";
export { isTerminalEditShortcut, TERMINAL_EDIT_SHORTCUTS } from "./desktop-defaults.ts";

export { reservedByHost } from "./binding-safety.ts";
export {
  explicitlyPassesShortcut,
  isFixedShortcut,
  matchEffectiveShortcut,
  resolveShortcutBindings,
  shortcutBindingScopes,
  type Binding,
  type BindingIssue,
  type EffectiveShortcutBindings,
  type ShortcutBindingEnvironment,
  type ShortcutObservation,
} from "./binding-resolution.ts";
export {
  keyboardPlatformSchema,
  keyboardPreferencesSchema,
  MAXIMUM_KEYBOARD_BACKUP_BYTES,
  parseKeyboardPreferencesBackup,
  shortcutOverrideSchema,
  shortcutOverridesSchema,
  shortcutTriggerSchema,
  terminalOptionModeSchema,
  type TerminalOptionMode,
  type BindingScope,
  type KeyboardPlatform,
  type KeyboardPreferences,
  type KeyboardPreferencesBackup,
  type ShortcutOverride,
  type ShortcutTrigger,
} from "./binding-schema.ts";
export {
  captureShortcutTrigger,
  isHardProtectedShortcut,
  shortcutTriggerLabel,
  triggerFromDefault,
  type ShortcutPress,
} from "./binding-trigger.ts";
export {
  DESKTOP_TERMINAL_EXIT,
  DESKTOP_TERMINAL_EXIT_CANDIDATES,
  matchesTerminalEntry,
  matchesTerminalExit,
  TERMINAL_ENTRY,
  terminalExitLabel,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
  type WebTerminalExit,
} from "./terminal-focus.ts";
export {
  isAppleKeyboard,
  isWebHostKey,
  matchWebShortcut,
  webClipboardChord,
  webKeyboardHost,
  webShortcutChord,
} from "./web-shortcuts.ts";
export {
  DESKTOP_DEFAULTS,
  PANE_NAVIGATION_ACTIONS,
  TAB_NAVIGATION_ACTIONS,
  desktopDefaultChords,
  desktopPageZoomAction,
  isNavigationShortcut,
  isOutsideTerminals,
  isPaletteEntry,
  mayShareKey,
  worksInTextFields,
  isShortcutId,
  isTerminalViewShortcut,
  type DesktopPlatform,
  type ShortcutId,
  type ShortcutScope,
} from "./desktop-defaults.ts";

const desktopCommandBase = [
  "settings",
  "keyboard-settings",
  "command-palette",
  "search-commands",
  "search-spaces",
  "toggle-sidebar",
  "toggle-right-panel",
  "toggle-files",
  "show-all-panes",
  "toggle-scratch",
  "new-space",
  "new-tab",
  "new-terminal",
  "split-right",
  "split-down",
  "split-left",
  "split-up",
  "toggle-pane-zoom",
  "resize-split",
  "rename-tab",
  "close-pane",
  "close-tab",
  "reopen-closed",
  "close-window",
  "open-ready-explainer",
  "terminal-search",
  "find-in-view",
  "redraw-terminal",
  "rename-pane",
  "insert-file",
  "copy-terminal-id",
  "copy",
  "paste",
] as const;

export type DesktopCommandId =
  | (typeof desktopCommandBase)[number]
  | (typeof TERMINAL_VIEW_SHORTCUTS)[number]
  | (typeof TAB_NAVIGATION_ACTIONS)[number]
  | (typeof PANE_NAVIGATION_ACTIONS)[number]
  | "next-attention";

/**
 * Commands connected on Desktop: they get Desktop default bindings and a native menu item. Presence in the default
 * catalog does not imply a Command is connected. Titles and menu placement belong to the app's Command registry.
 */
export const DESKTOP_COMMAND_IDS: readonly DesktopCommandId[] = [
  ...desktopCommandBase,
  ...TERMINAL_VIEW_SHORTCUTS,
  ...TAB_NAVIGATION_ACTIONS,
  ...PANE_NAVIGATION_ACTIONS,
  "next-attention",
];

export interface KeyPress {
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

interface DesktopPress extends KeyPress {
  readonly key: string;
  /** Host-verified unshifted character. When absent, only named keys match. */
  readonly character?: string | undefined;
  readonly isComposing?: boolean;
  readonly altGraph?: boolean;
}

const characterNames: Readonly<Record<string, string>> = {
  Comma: ",",
  Plus: "+",
  Minus: "-",
  Equal: "=",
};

function characterForBinding(name: string) {
  return characterNames[name] ?? desktopLayoutCharacter(name);
}

function matchesChord(chord: string, press: DesktopPress) {
  const parts = chord.split("+");
  const name = parts.pop();
  if (
    !name ||
    press.metaKey !== parts.includes("Meta") ||
    press.ctrlKey !== parts.includes("Ctrl") ||
    press.altKey !== parts.includes("Alt") ||
    press.shiftKey !== parts.includes("Shift")
  )
    return false;
  if (name === ".") return periodShortcutCharacter(press) === ".";
  if (name.startsWith("Numpad"))
    return (
      (press.code === name && press.key === name.slice(6)) ||
      (name === "NumpadAdd" && press.code === name && press.key === "+") ||
      (name === "NumpadSubtract" && press.code === name && press.key === "-")
    );
  const character = characterForBinding(name);
  return character === undefined ? press.key === name : press.character === character;
}

export function resolveDesktopShortcut(
  press: DesktopPress,
  platform: DesktopPlatform,
  available: readonly ShortcutId[],
): ShortcutId | undefined {
  if (press.isComposing || press.altGraph || press.key === "Dead" || press.key === "Process")
    return;
  const matches = available.filter((id) =>
    desktopDefaultChords(id, platform).some((chord) => matchesChord(chord, press)),
  );
  if (matches.length === 1) return matches[0];
}

export function desktopShortcutLayoutConfirmed(
  id: ShortcutId,
  platform: DesktopPlatform,
  characters: ReadonlySet<string>,
): boolean {
  // Font-size symbols can be confirmed from the event itself; the Shift required to produce them does not appear in the layout base-key map.
  if (isTerminalFontShortcut(id) || id === "copy-terminal-id") return true;
  const chord = desktopDefaultChords(id, platform)[0];
  const name = chord?.split("+").at(-1);
  const character = name ? characterForBinding(name) : undefined;
  return character === undefined || characters.has(character);
}

export function desktopShortcutLabel(id: ShortcutId, platform: DesktopPlatform): string {
  const chord = desktopDefaultChords(id, platform)[0];
  return chord ? shortcutChordLabel(chord, platform) : "";
}

export function shortcutChordLabel(chord: string, platform: DesktopPlatform): string {
  const parts = chord.split("+");
  const name = parts.pop() ?? "";
  const key =
    characterNames[name] ??
    (/^Key[A-Z]$/.test(name)
      ? name.slice(3)
      : /^Digit\d$/.test(name)
        ? name.slice(5)
        : name.startsWith("Numpad")
          ? `Numpad ${{ Add: "+", Subtract: "-" }[name.slice(6)] ?? name.slice(6)}`
          : /^[a-z]$/.test(name)
            ? name.toUpperCase()
            : name);
  if (platform !== "macos") return [...parts, pcKeyLabel(key)].join("+");
  return [
    parts.includes("Ctrl") ? "⌃" : "",
    parts.includes("Alt") ? "⌥" : "",
    parts.includes("Shift") ? "⇧" : "",
    parts.includes("Meta") ? "⌘" : "",
    appleKeyLabel(key),
  ].join("");
}

export const keyboardLayoutUnconfirmed = "Keyboard layout unconfirmed";

/** Active key labels for the current layout. First is the primary binding; subsequent items in order are visible aliases. */
export function desktopShortcutBindings(
  id: ShortcutId,
  platform: DesktopPlatform,
  confirmed: boolean,
): readonly string[] {
  const chords = desktopDefaultChords(id, platform);
  if (chords.length > 0 && !confirmed) {
    const namedAliases = chords.slice(1).filter((chord) => {
      const name = chord.split("+").at(-1);
      return name && characterForBinding(name) === undefined;
    });
    return [
      keyboardLayoutUnconfirmed,
      ...namedAliases.map((chord) => shortcutChordLabel(chord, platform)),
    ];
  }
  return chords.map((chord) => shortcutChordLabel(chord, platform));
}

export function desktopShortcutHint(
  id: ShortcutId,
  platform: DesktopPlatform,
  confirmed: boolean,
): string {
  return desktopShortcutBindings(id, platform, confirmed)[0] ?? "";
}

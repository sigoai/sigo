import {
  PANE_NAVIGATION_ACTIONS,
  TAB_NAVIGATION_ACTIONS,
  TERMINAL_VIEW_SHORTCUTS,
  desktopDefaultChords,
  isTerminalFontShortcut,
  type DesktopPlatform,
  type ShortcutId,
} from "./desktop-defaults.ts";
import { desktopLayoutCharacter } from "./key-character.ts";

export { desktopLayoutCharacter, macosShiftBracket } from "./key-character.ts";
export { isTerminalEditShortcut, TERMINAL_EDIT_SHORTCUTS } from "./desktop-defaults.ts";

export { SHORTCUT_ACTIONS, shortcutScopeLabel } from "./action-presentation.ts";
export {
  explicitlyPassesShortcut,
  isFixedShortcut,
  matchEffectiveShortcut,
  resolveShortcutBindings,
  shortcutBindingScopes,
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
  isPaletteEntry,
  isShortcutId,
  isTerminalViewShortcut,
  type DesktopPlatform,
  type ShortcutId,
  type ShortcutScope,
} from "./desktop-defaults.ts";

const desktopMenuBase = [
  { id: "settings", menu: "app" },
  { id: "keyboard-settings", menu: "app" },
  { id: "command-palette", menu: "view" },
  { id: "search-commands", menu: "view" },
  { id: "search-spaces", menu: "view" },
  { id: "toggle-sidebar", menu: "view" },
  { id: "toggle-files", menu: "view" },
  { id: "toggle-scratch", menu: "view" },
  { id: "new-space", menu: "terminal" },
  { id: "new-tab", menu: "terminal" },
  { id: "new-terminal", menu: "terminal" },
  { id: "split-right", menu: "terminal" },
  { id: "split-down", menu: "terminal" },
  { id: "toggle-pane-zoom", menu: "terminal" },
  { id: "move-tab", menu: "terminal" },
  { id: "resize-split", menu: "terminal" },
  { id: "rename-tab", menu: "terminal" },
  { id: "close-pane", menu: "terminal" },
  { id: "terminal-search", menu: "terminal" },
  { id: "redraw-terminal", menu: "terminal" },
  { id: "copy", menu: "terminal" },
  { id: "paste", menu: "terminal" },
] as const;

type NavigationMenuId =
  | (typeof TAB_NAVIGATION_ACTIONS)[number]
  | (typeof PANE_NAVIGATION_ACTIONS)[number]
  | "next-attention";
const navigationMenuIds: readonly NavigationMenuId[] = [
  ...TAB_NAVIGATION_ACTIONS,
  ...PANE_NAVIGATION_ACTIONS,
  "next-attention",
];
type DesktopMenuItem =
  | (typeof desktopMenuBase)[number]
  | { readonly id: (typeof TERMINAL_VIEW_SHORTCUTS)[number]; readonly menu: "terminal" }
  | { readonly id: NavigationMenuId; readonly menu: "navigation" };

/** Existing actions wired into the desktop menu. Presence in the default catalog does not imply an action is connected. */
export const DESKTOP_MENU_ACTIONS: readonly DesktopMenuItem[] = [
  ...desktopMenuBase,
  ...TERMINAL_VIEW_SHORTCUTS.map((id) => ({ id, menu: "terminal" as const })),
  ...navigationMenuIds.map((id) => ({ id, menu: "navigation" as const })),
];

export type DesktopMenuAction = DesktopMenuItem["id"];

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
  if (isTerminalFontShortcut(id)) return true;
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
      : name.startsWith("Numpad")
        ? `Numpad ${{ Add: "+", Subtract: "-" }[name.slice(6)] ?? name.slice(6)}`
        : /^[a-z]$/.test(name)
          ? name.toUpperCase()
          : name);
  if (platform !== "macos") return [...parts, key].join("+");
  return [
    parts.includes("Ctrl") ? "⌃" : "",
    parts.includes("Alt") ? "⌥" : "",
    parts.includes("Shift") ? "⇧" : "",
    parts.includes("Meta") ? "⌘" : "",
    key,
  ].join("");
}

export function sidebarActionLabel(collapsed: boolean): string {
  return collapsed ? "Expand sidebar" : "Collapse sidebar";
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

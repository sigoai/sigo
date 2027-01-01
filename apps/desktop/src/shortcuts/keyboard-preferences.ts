import { isShortcutId, keyboardPreferencesSchema, type KeyboardPreferences } from "@sigo/keymap";
import type { KeyboardPreferences as NativeKeyboardPreferences } from "sigo-native";

export const DEFAULT_DESKTOP_KEYBOARD_PREFERENCES: KeyboardPreferences = {
  version: 3,
  host: "desktop",
  platform: "macos",
  autoCopy: false,
  bindings: [],
};

/** Compare the fields of the native snapshot, including nested triggers and aliases. */
export function sameShortcutValues(previous: unknown, next: unknown): boolean {
  if (previous === next) return true;
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object") return false;
  const keys = Object.keys(previous);
  return (
    keys.length === Object.keys(next).length &&
    keys.every((key) =>
      sameShortcutValues(previous[key as keyof typeof previous], next[key as keyof typeof next]),
    )
  );
}

function readBinding(entry: NativeKeyboardPreferences["bindings"][number]) {
  if (entry.kind !== "bind") return entry;
  return {
    ...entry,
    aliases: entry.aliases ?? undefined,
    allowProgramInput: entry.allowProgramInput ?? undefined,
    keepDefault: entry.keepDefault ?? undefined,
  };
}

export function parseDesktopKeyboardPreferences(stored: unknown): KeyboardPreferences {
  // NSH uses null for missing Rust Options. The keymap schema uses absent fields.
  // Ignore removed commands before parsing so they cannot reset the remaining keys.
  const value =
    typeof stored === "object" &&
    stored !== null &&
    "bindings" in stored &&
    Array.isArray(stored.bindings)
      ? {
          ...stored,
          optionMode: "optionMode" in stored ? (stored.optionMode ?? undefined) : undefined,
          doubleCommand:
            "doubleCommand" in stored ? (stored.doubleCommand ?? undefined) : undefined,
          terminalExit: "terminalExit" in stored ? (stored.terminalExit ?? undefined) : undefined,
          bindings: stored.bindings
            .filter((entry: { action?: unknown } | null) => isShortcutId(entry?.action))
            .map(readBinding),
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
    doubleCommand: preferences.doubleCommand ?? null,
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

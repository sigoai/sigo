import { type Accessor, computed, effect, signal } from "nsh";

import {
  buildNshKeymapSpecs,
  type NshKeymapSpec,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";

/** Longer than ⌘C or ⌘V takes, so the tabs do not flicker while someone types shortcuts. */
export const COMMAND_HOLD_MS = 250;

/** The keys that go to a tab while Command is down. */
export interface TabKeys {
  /** For the tabs 1 to 8, or null where Command and one key do not reach it. */
  readonly byPosition: readonly (string | null)[];
  readonly last: string | null;
}

/** The key pressed with Command and nothing else, or null when `action` has no such binding. */
function commandKey(specs: readonly NshKeymapSpec[], action: string): string | null {
  for (const spec of specs) {
    const key = spec.action === action ? /^cmd\+(.)$/u.exec(spec.keystroke)?.[1] : undefined;
    if (key) return key.toUpperCase();
  }
  return null;
}

export function tabKeysOf(specs: readonly NshKeymapSpec[]): TabKeys {
  return {
    byPosition: Array.from({ length: 8 }, (_, index) =>
      commandKey(specs, `select-tab-${index + 1}`),
    ),
    last: commandKey(specs, "select-last-tab"),
  };
}

/** The key of the tab at `index`, by its place among all tabs and not only those in view. */
export function tabKeyAt(keys: TabKeys, index: number, count: number): string | null {
  return keys.byPosition[index] ?? (index >= 0 && index === count - 1 ? keys.last : null);
}

/**
 * The keys of the tabs while Command is held, and null otherwise (decision 0232). They come after a
 * pause, stay for the rest of the hold, and go at once. `hold` is `SigoShortcuts.commandHold()`.
 */
export function createTabKeys(
  hold: Accessor<number>,
  shortcuts: Accessor<{
    readonly preferences: unknown;
    readonly palette: { readonly open: boolean };
  }>,
): Accessor<TabKeys | null> {
  // Every key of a hold has its own number, so this is the one after which a pause came.
  const pausedAt = signal(0);
  effect(() => {
    const pressed = hold();
    if (pressed === 0) return undefined;
    const timer = setTimeout(() => pausedAt.set(pressed), COMMAND_HOLD_MS);
    return () => clearTimeout(timer);
  });
  const shown = computed<boolean>(
    (previous) => hold() !== 0 && (previous === true || pausedAt() === hold()),
  );

  return computed(() => {
    // The Command palette takes the same keys for its own rows.
    if (!shown() || shortcuts().palette.open) return null;
    const preferences = parseDesktopKeyboardPreferences(shortcuts().preferences);
    return tabKeysOf(buildNshKeymapSpecs(resolveDesktopBindings(preferences)));
  });
}

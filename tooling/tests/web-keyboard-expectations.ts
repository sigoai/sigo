import type { Page } from "@playwright/test";

import {
  isAppleKeyboard,
  resolveShortcutBindings,
  SHORTCUT_ACTIONS,
  shortcutChordLabel,
  webKeyboardHost,
  webShortcutChord,
  type ShortcutId,
  type ShortcutOverride,
} from "#test-fixtures/keymap";

/**
 * Expectations derived from the platform keymap (packages/keymap) for the browser under test,
 * so specs do not hard-code macOS chords or conflict copy.
 */
export function webKeyboardExpectations(userAgent: string) {
  const host = webKeyboardHost(userAgent);
  const apple = isAppleKeyboard(userAgent);
  const environment = { ...host, host: "web", apple } as const;
  return {
    ...host,
    apple,
    /** Hint label of the default web chord (for example "⌘J" or "Ctrl+Shift+F"), or undefined when the platform has none. */
    hint(id: ShortcutId): string | undefined {
      const chord = webShortcutChord(id, apple);
      return chord ? shortcutChordLabel(chord, apple ? "macos" : "linux") : undefined;
    },
    /** Names of the actions that conflict with `action` once `overrides` are imported, in the order the import dialog lists them. */
    conflictNames(action: ShortcutId, overrides: readonly ShortcutOverride[]): string[] {
      const supported = (Object.keys(SHORTCUT_ACTIONS) as ShortcutId[]).filter(
        (id) => webShortcutChord(id, true) || webShortcutChord(id, false),
      );
      const { issues } = resolveShortcutBindings(
        environment,
        [...supported, ...overrides.map((override) => override.action)],
        overrides,
        () => true,
        undefined,
        { terminalExit: undefined },
      );
      return (issues.get(action)?.conflicts ?? []).map((id) => SHORTCUT_ACTIONS[id][0]);
    },
  };
}

export async function webKeyboardExpectationsFor(page: Page) {
  return webKeyboardExpectations(await page.evaluate(() => navigator.userAgent));
}

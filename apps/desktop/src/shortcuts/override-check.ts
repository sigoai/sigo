import type { BindingIssue, KeyboardPreferences, ShortcutOverride } from "@sigo/keymap";

import { DESKTOP_SHORTCUT_IDS, type DesktopShortcutId } from "./desktop-command-routing.ts";
import { resolveDesktopBindings } from "./nsh-keymap.ts";

export interface DesktopOverrideCheck {
  /** Why `override` cannot be saved as it is; `undefined` when it can. */
  readonly reason: BindingIssue | undefined;
  /** The other shortcuts that lose their key to it. */
  readonly clashes: readonly DesktopShortcutId[];
}

/** What saving `override` over `preferences` would do. */
export function checkDesktopOverride(
  preferences: KeyboardPreferences,
  override: ShortcutOverride,
): DesktopOverrideCheck {
  const others = preferences.bindings.filter((entry) => entry.action !== override.action);
  const issuesOf = (entry: ShortcutOverride) =>
    resolveDesktopBindings({ ...preferences, bindings: [...others, entry] }).issues;
  const issues = issuesOf(override);
  const reason = issues.get(override.action)?.reason;
  // A key that asks first is left out of the conflict check, so look again as if it were allowed.
  const allowed =
    reason === "confirm-program-input" && override.kind === "bind"
      ? issuesOf({ ...override, allowProgramInput: true })
      : issues;
  const clashes = DESKTOP_SHORTCUT_IDS.filter(
    (id) => id !== override.action && allowed.get(id)?.conflicts.includes(override.action),
  );
  return { reason, clashes };
}

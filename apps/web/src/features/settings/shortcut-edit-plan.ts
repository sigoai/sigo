import type { BindingIssue, ShortcutId, ShortcutObservation, ShortcutOverride } from "@sigo/keymap";

import type { ShortcutConfiguration } from "../workbench/shortcut-configuration.ts";

export function replaceOverrides(
  entries: readonly ShortcutOverride[],
  next: readonly ShortcutOverride[],
): ShortcutOverride[] {
  const updated = new Set(next.map(({ action }) => action));
  return [...entries.filter(({ action }) => !updated.has(action)), ...next];
}

export function inspectShortcutEdit(
  configuration: ShortcutConfiguration,
  action: ShortcutId,
  next: readonly ShortcutOverride[],
  observation?: ShortcutObservation,
) {
  return inspectShortcutOverrides(
    configuration,
    action,
    replaceOverrides(configuration.overrides, next),
    observation,
  );
}

export function inspectShortcutOverrides(
  configuration: ShortcutConfiguration,
  action: ShortcutId,
  updated: ShortcutOverride[],
  observation?: ShortcutObservation,
) {
  const conflicts = new Set<ShortcutId>();
  let duplicate = false;
  let issue: BindingIssue | undefined;
  for (const [id, candidate] of configuration.resolve(updated, observation).issues) {
    const existing = configuration.effective.issues.get(id);
    if (
      id !== action &&
      existing?.reason === candidate.reason &&
      existing.conflicts.length === candidate.conflicts.length &&
      existing.conflicts.every((other) => candidate.conflicts.includes(other))
    )
      continue;
    if (candidate.reason !== "conflict") {
      issue ??= candidate.reason;
    } else if (id === action) {
      for (const other of candidate.conflicts) {
        if (other === action) duplicate = true;
        else conflicts.add(other);
      }
    } else {
      conflicts.add(id);
    }
  }
  return { updated, issue, duplicate, conflicts: [...conflicts].sort() };
}

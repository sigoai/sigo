import type { TerminalDirectory } from "@sigo/terminals/contract";

export interface SpaceSelection {
  coreId: string;
  spaceId: string;
}

/**
 * Default Space when none is selected in URL: the first Space of the first core in grouped order.
 * Both sidebar highlight and main area share this so they never diverge between grouped and raw document order (SIGO-195 review A7).
 */
export function defaultSpaceSelection(
  rows: readonly SpaceSelection[],
  coreId: string | undefined,
): SpaceSelection | undefined {
  if (!coreId) return undefined;
  const row = rows.find((row) => row.coreId === coreId);
  return row ? { coreId: row.coreId, spaceId: row.spaceId } : undefined;
}

/**
 * Resolves the requested Space against this Computer's directory and that core's layout:
 * - none requested, or directory/layout not loaded yet: return as-is (neither sidebar nor main area has Spaces to choose from yet);
 * - core missing from directory, or Space missing from that core's layout: `invalid`, treat as unselected (main area and sidebar fall back together to the first Space),
 *   and caller replaces the invalid search param.
 * Sidebar active highlight and main area Workspace use the exact same result so one never falls back while the other honors the URL.
 */
export function resolveSpaceSelection(
  requested: SpaceSelection | undefined,
  directory: TerminalDirectory | undefined,
  /** Space IDs in the chosen core's layout; undefined while layout is unloaded (or reloading). */
  spaceIds: readonly string[] | undefined,
): { space: SpaceSelection | undefined; invalid: boolean } {
  if (!requested || !directory) return { space: requested, invalid: false };
  if (!directory.cores.some(({ coreId }) => coreId === requested.coreId))
    return { space: undefined, invalid: true };
  if (!spaceIds) return { space: requested, invalid: false };
  return spaceIds.includes(requested.spaceId)
    ? { space: requested, invalid: false }
    : { space: undefined, invalid: true };
}

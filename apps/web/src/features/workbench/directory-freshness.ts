import type { TerminalDirectory } from "@sigo/terminals/contract";

/** Whether the directory is awaiting sync (a single read timed out or is reconciling; retains the previous snapshot). */
export function isDirectoryStale(directory: TerminalDirectory | undefined): boolean {
  return directory?.freshness === "stale" || directory?.freshness === "syncing";
}

/**
 * Whether the local core is truly unreachable.
 * True only when the directory query fails (e.g. 503) or the shared session state is `unreachable` / `reconnecting`;
 * when the directory is `stale`/`syncing` and the session is still `connected`, do not treat it as globally lost.
 */
export function isLocalCoreLost(
  local: boolean,
  isError: boolean,
  directory: TerminalDirectory | undefined,
): boolean {
  if (!local) return false;
  const state = directory?.coreStatus?.state;
  return isError || state === "unreachable" || state === "reconnecting";
}

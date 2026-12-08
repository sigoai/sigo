// Workbench session permissions (SIGO-187): the terminal renderer's font stack needs to read
// local font files (`queryLocalFonts`, ADR-0018 "Rust Font Stack"), so allow `local-fonts`
// only for the workbench's own pages; reject all other permissions.

const GRANTED = new Set(["local-fonts"]);

/** Whether a permission request or query from an origin (page URL or origin) is allowed. */
export function grantsWorkbenchPermission(
  permission: string,
  origin: string,
  isWorkbench: (url: string) => boolean,
): boolean {
  return GRANTED.has(permission) && isWorkbench(origin);
}

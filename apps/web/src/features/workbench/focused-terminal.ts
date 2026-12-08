import { useSyncExternalStore } from "react";

// The currently focused terminal is used for Inbox highlighting. When creating a Space, its cwd is used as the startup directory on the machine target (SIGO-197).
// Only the single core in the main area has focus; switching Space, switching tabs, or opening a single terminal page updates it. The sidebar and Cmd+K are siblings of the main area,
// so the state lives in this module, registered by the main area and read by the sidebar like pane-requests.

export interface FocusedTerminal {
  environmentId: string;
  coreId: string;
  address: string;
  cwd: string | null;
  /** Display title of the terminal pane (for Peek selection toolbar & Files row menu, SIGO-431). */
  title?: string | undefined;
  /** Layout pane id when inside a workspace tab (for Decision 0045 target highlight frame, SIGO-431). */
  paneId?: string | undefined;
}

const listeners = new Set<() => void>();
let focused: FocusedTerminal | undefined;

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function same(left: FocusedTerminal | undefined, right: FocusedTerminal | undefined) {
  return (
    left?.environmentId === right?.environmentId &&
    left?.coreId === right?.coreId &&
    left?.address === right?.address &&
    left?.cwd === right?.cwd &&
    left?.title === right?.title &&
    left?.paneId === right?.paneId
  );
}

/** Register or clear the focused terminal from the main area. */
export function publishFocusedTerminal(next: FocusedTerminal | undefined): void {
  if (same(focused, next)) return;
  focused = next;
  notify();
}

/** Clear only the entry registered by the caller (avoid overwriting another caller when switching core or leaving a terminal page). */
export function clearFocusedTerminal(match: {
  environmentId: string;
  coreId: string;
  address: string;
}): void {
  if (
    focused?.environmentId === match.environmentId &&
    focused.coreId === match.coreId &&
    focused.address === match.address
  )
    publishFocusedTerminal(undefined);
}

/** Actual cwd of the focused terminal on the machine target; undefined if not on that core or cwd is unavailable, letting the environment fall back to the home directory. */
export function focusedTerminalCwd(environmentId: string, coreId: string): string | undefined {
  if (focused?.environmentId !== environmentId || focused.coreId !== coreId) return undefined;
  return focused.cwd ?? undefined;
}

export function useFocusedTerminalCwd(environmentId: string, coreId: string): string | undefined {
  return useSyncExternalStore(subscribe, () => focusedTerminalCwd(environmentId, coreId));
}

/** Current focused terminal shared by Inbox and Space creation. */
export function useFocusedTerminal(): FocusedTerminal | undefined {
  return useSyncExternalStore(subscribe, () => focused);
}

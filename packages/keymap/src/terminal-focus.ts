/** Host, scope, and exact bindings for terminal focus actions. Web candidates must be confirmed by local calibration first. */
export const WEB_TERMINAL_EXIT_CANDIDATES = ["F12", "F9"] as const;
export type WebTerminalExit = (typeof WEB_TERMINAL_EXIT_CANDIDATES)[number];
export const DESKTOP_TERMINAL_EXIT = "Escape";
export const DESKTOP_TERMINAL_EXIT_CANDIDATES: readonly [
  ...typeof WEB_TERMINAL_EXIT_CANDIDATES,
  typeof DESKTOP_TERMINAL_EXIT,
] = [...WEB_TERMINAL_EXIT_CANDIDATES, DESKTOP_TERMINAL_EXIT];
export type DesktopTerminalExit = (typeof DESKTOP_TERMINAL_EXIT_CANDIDATES)[number];
export const TERMINAL_ENTRY = "Enter";

export interface TerminalFocusKey {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

export function matchesTerminalEntry(event: TerminalFocusKey): boolean {
  return (
    event.key === TERMINAL_ENTRY &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

export function matchesTerminalExit(event: TerminalFocusKey, exit: DesktopTerminalExit): boolean {
  return (
    event.key === exit &&
    event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    event.ctrlKey === (exit !== DESKTOP_TERMINAL_EXIT)
  );
}

export function terminalExitLabel(exit: DesktopTerminalExit): string {
  return exit === DESKTOP_TERMINAL_EXIT ? "Shift + Escape" : `Ctrl + Shift + ${exit}`;
}

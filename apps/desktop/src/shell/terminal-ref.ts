import type { LayoutShellSnapshot, TerminalTargetVm } from "sigo-native";

/**
 * Identity of a terminal across Computers. A core numbers its terminals itself, so two cores can
 * both have a `t7`: the terminal ID alone never names a terminal.
 */
export function terminalKey({ environmentId, coreId, terminalId }: TerminalTargetVm): string {
  return `${environmentId}:${coreId}:${terminalId}`;
}

export function sameTerminal(one: TerminalTargetVm | null, other: TerminalTargetVm): boolean {
  return one !== null && terminalKey(one) === terminalKey(other);
}

/** Terminal in front: the Peek over the panes first, then the focused pane while panes are shown. */
export function terminalInFront(
  layout: LayoutShellSnapshot | undefined,
  panesShown = true,
): TerminalTargetVm | null {
  if (!layout) return null;
  const { environmentId, coreId, peek } = layout;
  const focused = panesShown
    ? layout.panes.find((pane) => pane.paneId === layout.focusedPaneId)?.terminalId
    : undefined;
  const terminalId = peek.open ? peek.terminalId : focused;
  return terminalId ? { environmentId, coreId, terminalId } : null;
}

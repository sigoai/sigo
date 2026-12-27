import type {
  InboxTargetVm,
  PeekSnapshotVm,
  SidebarInboxSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { sameTerminal } from "../../shell/terminal-ref.ts";

export interface PeekFooterHint {
  readonly key: string;
  readonly label: string;
}

export interface PeekStripView {
  readonly visible: boolean;
  readonly text: string;
  readonly right: string;
}

/**
 * Returns the canonical footer hints for `TerminalPeek` (Decision 0083).
 * While `Controlled`, `Esc` and `Up/Down` are owned by the terminal so the footer hides them
 * and shows `Click outside` `Close` instead.
 */
export function resolvePeekFooterHints(peek: PeekSnapshotVm): readonly PeekFooterHint[] {
  if (peek.controlMode === "Controlled" && peek.terminal.kind !== "exited") {
    return [
      { key: "Cmd+Enter", label: "Open as pane" },
      { key: "Click outside", label: "Close" },
    ];
  }
  return [
    { key: "Esc", label: "Close" },
    { key: "Cmd+Enter", label: "Open as pane" },
    { key: "Up/Down", label: "Browse Inbox" },
  ];
}

/**
 * Computes the status strip text and right-side detail for `TerminalPeek` (Decision 0083).
 */
export function resolvePeekStrip(peek: PeekSnapshotVm): PeekStripView {
  if (peek.terminal.kind === "loading") {
    return { visible: false, text: "", right: "" };
  }
  if (peek.terminal.kind === "exited") {
    const code = peek.terminal.exitCode ?? 0;
    return {
      visible: true,
      text: `Finished · exit code ${code}`,
      right: "Last screen",
    };
  }
  if (peek.controlMode === "Controlled") {
    return { visible: false, text: "", right: "" };
  }
  return {
    visible: true,
    text: "Observing · type to take control",
    right: peek.depth > 0 ? "" : `Size kept at ${peek.cols}x${peek.rows}`,
  };
}

/**
 * Finds the previous or next Inbox entry relative to the currently peeked terminal so
 * `ArrowUp` / `ArrowDown` in `Observing` mode can browse Inbox rows (Decision 0083). Local Tasks are
 * skipped: a peek shows only terminals.
 */
export function resolveAdjacentInboxTarget(
  inbox: SidebarInboxSliceVm | null | undefined,
  current: TerminalTargetVm | null,
  delta: -1 | 1,
): Extract<InboxTargetVm, { kind: "terminal" }> | null {
  const flat = (inbox?.entries ?? []).flatMap(({ target }) =>
    target.kind === "terminal" ? [target] : [],
  );
  if (flat.length === 0) return null;
  const idx = flat.findIndex((item) => sameTerminal(current, item));
  if (idx < 0) {
    return delta > 0 ? (flat[0] ?? null) : (flat[flat.length - 1] ?? null);
  }
  const nextIdx = (idx + delta + flat.length) % flat.length;
  return flat[nextIdx] ?? null;
}

/**
 * Decides whether an outside click in `Controlled` mode should close the peek and return
 * focus to the previously focused pane (Decision 0083).
 */
export function resolveOutsideClickOutcome(targetFocusable: boolean): {
  readonly closePeek: boolean;
  readonly restoreFocus: boolean;
} {
  return {
    closePeek: true,
    restoreFocus: !targetFocusable,
  };
}

// Spaces quick switch on macOS Desktop (ADR-0065, decision 0130, DeskPalette `spaces-switching`). The first `⌘P`
// opens the Spaces Scope; releasing `⌘` after it leaves the Scope open for typing or `↵`. A second distinct `P` press
// while `⌘` is held starts quick switch and advances; releasing `⌘` then opens the selection if it is still available.
// Key repeat, IME composition, Esc, and focus loss never commit. Pure, so the shell only maps DOM events onto it.

/**
 * - `idle`: no Spaces entry press is in progress (the palette may be closed or open elsewhere).
 * - `held`: the first press opened the Spaces Scope and `⌘` is still down.
 * - `open`: the Spaces Scope stays open for typing; the next distinct press starts quick switch.
 * - `switching`: quick switch is armed; releasing `⌘` opens the selection.
 */
export type QuickSwitchPhase = "idle" | "held" | "open" | "switching";

export const QUICK_SWITCH_IDLE: QuickSwitchPhase = "idle";

export type QuickSwitchEvent =
  /** The Spaces entry chord (`⌘P`) was pressed. */
  | { readonly kind: "press"; readonly repeat: boolean; readonly composing: boolean }
  /** `⌘` was released; `selectionAvailable` says whether the selected row can still be opened. */
  | { readonly kind: "release"; readonly selectionAvailable: boolean }
  | { readonly kind: "escape" }
  /** The window or document lost focus; the release may never arrive. */
  | { readonly kind: "blur" }
  /** An IME composition started. */
  | { readonly kind: "composition" }
  /** The palette closed or left the Spaces Scope. */
  | { readonly kind: "reset" };

/** What the shell does after a step: open the Spaces Scope, select the next Space, open it, or close the palette. */
export type QuickSwitchEffect = "open-spaces" | "advance" | "commit" | "dismiss";

export interface QuickSwitchStep {
  readonly phase: QuickSwitchPhase;
  readonly effect?: QuickSwitchEffect;
}

function onPress(phase: QuickSwitchPhase): QuickSwitchStep {
  return phase === "idle"
    ? { phase: "held", effect: "open-spaces" }
    : { phase: "switching", effect: "advance" };
}

/** Next quick switch phase and the effect the shell performs. */
export function stepQuickSwitch(phase: QuickSwitchPhase, event: QuickSwitchEvent): QuickSwitchStep {
  switch (event.kind) {
    case "press":
      return event.repeat || event.composing ? { phase } : onPress(phase);
    case "release":
      if (phase === "held") return { phase: "open" };
      if (phase !== "switching") return { phase };
      return event.selectionAvailable ? { phase: "idle", effect: "commit" } : { phase: "open" };
    case "escape":
      if (phase === "switching") return { phase: "idle", effect: "dismiss" };
      return { phase: phase === "held" ? "open" : phase };
    case "blur":
    case "composition":
      return { phase: phase === "held" || phase === "switching" ? "open" : phase };
    case "reset":
      return { phase: "idle" };
  }
}

type QuickSwitchRow = { readonly id: string; readonly available: boolean };

/**
 * Row the quick switch moves to after `steps` presses: each goes to the next available row in list order, wrapping
 * around. Presses are counted rather than applied once, so presses that arrive before the rows load still count.
 */
export function advanceQuickSwitch(
  rows: readonly QuickSwitchRow[],
  selected: string,
  steps = 1,
): string | undefined {
  let current = selected;
  for (let step = 0; step < steps; step += 1) current = nextRow(rows, current) ?? current;
  return current === "" ? undefined : current;
}

function nextRow(rows: readonly QuickSwitchRow[], selected: string): string | undefined {
  const start = rows.findIndex(({ id }) => id === selected);
  for (let step = 1; step <= rows.length; step += 1) {
    const row = rows[(start + step + rows.length) % rows.length];
    if (row?.available && (start < 0 || row.id !== selected)) return row.id;
  }
  return undefined;
}

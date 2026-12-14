import type { TerminalGrid } from "@sigo/terminals/contract";

import type { Attention } from "./local-vt-attention-types.ts";

// Pure decisions for local terminal takeover (ADR-0016): whether an attention claim waits, fills a vacant
// terminal, or defers to another viewer, plus the presize and redraw choices made before a Tab switch.

const sameGrid = (a: TerminalGrid | undefined, b: TerminalGrid | undefined) =>
  !!a && !!b && a.cols === b.cols && a.rows === b.rows;

export type ClaimDecision =
  | { readonly kind: "ignore" }
  | { readonly kind: "clear" }
  | { readonly kind: "hold"; readonly attention: Attention }
  | { readonly kind: "wait" }
  | { readonly kind: "drop-banner" }
  | { readonly kind: "claim"; readonly attention: Attention };

interface ClaimInput {
  readonly inputOnly: boolean;
  readonly attending: Attention | undefined;
  readonly requested: Attention;
  readonly shown: boolean;
  readonly pageHasAttention: boolean;
  readonly taking: boolean;
  readonly controlled: boolean;
  readonly recovering: boolean;
  readonly owner: "none" | "self" | "other";
  readonly pendingBanner: boolean;
  readonly bannered: boolean;
  readonly viewportReady: boolean;
}

export function claimDecision(input: ClaimInput): ClaimDecision {
  // A held user claim (focus that landed before the view was ready) outranks a later passive one.
  const attention = input.attending && input.requested === "passive" ? "user" : input.requested;
  if (input.inputOnly) return { kind: "ignore" };
  if (!input.shown || !input.pageHasAttention) return { kind: "clear" };
  if (input.taking) return { kind: "wait" };
  // Control state unknown yet: arbitration needs it, so hold the claim until the first control record.
  if (!input.controlled) return { kind: "hold", attention };
  if (input.recovering && input.owner === "other") return { kind: "clear" };
  // Waiting for banner dismissal: ignore resize events during this window so we do not take control at the old height.
  if (input.pendingBanner) return { kind: "hold", attention };
  if (input.requested === "user" && input.owner === "other" && input.bannered)
    return { kind: "drop-banner" };
  // View or viewport not ready yet: hold this attention claim until layout completes.
  if (!input.viewportReady) return { kind: "hold", attention };
  return { kind: "claim", attention };
}

interface GridClaimInput {
  readonly owner: "none" | "self" | "other";
  readonly attention: Attention;
  readonly yielded: boolean;
  readonly target: TerminalGrid;
  readonly pty: TerminalGrid | undefined;
  readonly requested: TerminalGrid | undefined;
}

/** How to claim the grid: resize an owned terminal, take over, or leave another viewer in charge. */
export function gridClaimAction(input: GridClaimInput): "resize" | "take" | "none" {
  if (input.owner === "self") {
    if (input.attention === "user") return "resize";
    if (
      !input.yielded &&
      !sameGrid(input.target, input.pty) &&
      !sameGrid(input.requested, input.target)
    )
      return "resize";
    return "none";
  }
  if (input.attention === "user") return "take";
  // Passive: fill a vacant terminal unless another viewer resized it on this mount (herdr-core's passive viewer claims only without a
  // leader and a claimed size; core does not expose whether a size was claimed before this mount, so that is the signal here).
  return input.owner === "none" && !input.yielded ? "take" : "none";
}

interface PresizeInput {
  readonly inputOnly: boolean;
  readonly hasMount: boolean;
  readonly visible: boolean;
  readonly presented: boolean;
  readonly taking: boolean;
  readonly presizing: boolean;
  readonly owner: "none" | "self" | "other";
  readonly ptyMatches: boolean;
  readonly held: boolean;
  readonly presized: boolean;
}

/** Presize choice for a background terminal after geometry settles (SIGO-299). */
export function presizeDecision(input: PresizeInput): "capture" | "resize" | "presize" | "none" {
  if (input.inputOnly) return "capture";
  if (!input.hasMount || input.visible || input.presented) return "none";
  if (input.taking || input.presizing) return "none";
  // Presize leaves this PTY at its grid (held elsewhere, or already sized): capture the deferred screen as it is.
  if (input.owner !== "none" || input.ptyMatches) return "capture";
  if (input.held || input.presized) return "resize";
  return "presize";
}

interface RedrawInput {
  readonly inputOnly: boolean;
  readonly hasMount: boolean;
  readonly hasTerminal: boolean;
  readonly programRedraws: boolean | undefined;
  readonly ptyMatches: boolean;
  readonly presizing: boolean;
  readonly owner: "none" | "self" | "other";
  readonly yielded: boolean;
  readonly focused: boolean;
  readonly taking: boolean;
}

/** Redraw plan before a Tab switch: switch immediately, claim on switch, or presize then wait. */
export function redrawDecision(
  input: RedrawInput,
): "none" | "claim-on-switch" | "presize" | "wait" {
  if (input.inputOnly || !input.hasMount || !input.hasTerminal) return "none";
  // Program does not redraw (static output): no new frame will arrive, switch immediately using local reflow; attention takeover updates size.
  if (input.programRedraws === false) return "none";
  if (input.ptyMatches && !input.presizing) return "none";
  if (input.owner === "other" || input.yielded) {
    // Held by another device, or yielded to another core viewer: the switch is passive for every pane but the focused one, which
    // claims now (report visible before takeover) so the program redraws at this size before the switch instead of after it.
    if (!input.focused) return "none";
    if (!input.taking) return "claim-on-switch";
  } else if (!input.presizing) return "presize";
  return "wait";
}

export { sameGrid };

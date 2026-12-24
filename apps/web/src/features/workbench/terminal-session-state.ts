import type { ControlRecord, UnmountReason } from "@sigo/terminals/contract";

import type { TerminalPosition } from "./terminal-surface.ts";

/** Why the pane shows something else than a live screen. */
export type TerminalProblem =
  | "unsupported"
  | "update-required"
  | "ended"
  | "unavailable"
  | "limit"
  | "engine";

export interface TerminalSessionState extends TerminalPosition {
  readonly link:
    | { readonly kind: "connecting" }
    | { readonly kind: "live" }
    /** The channel Worker refuses streams of a page that was hidden for long; it resumes when shown. */
    | { readonly kind: "paused" }
    | { readonly kind: "stopped"; readonly problem: TerminalProblem };
  /** The device or computer in control, when the computer names it. */
  readonly holder: string | undefined;
  /** This page has control: typing goes to the program, and the program has this pane's size. */
  readonly controlled: boolean;
  /** `holder` took over a moment ago. */
  readonly justTyped: boolean;
  /** Input did not reach the program, or nobody can tell. The next typing clears it. */
  readonly inputCutOff: boolean;
  /** Older output was dropped to stay inside the history limit. */
  readonly trimmed: boolean;
}

export const INITIAL: TerminalSessionState = {
  link: { kind: "connecting" },
  holder: undefined,
  controlled: false,
  justTyped: false,
  inputCutOff: false,
  atLatest: true,
  atEarliest: false,
  trimmed: false,
};

export function unmountProblem(reason: UnmountReason): TerminalProblem {
  if (reason === "terminal_ended") return "ended";
  return reason === "limit" ? "limit" : "unavailable";
}

export function holderName(record: ControlRecord): string | undefined {
  if (record.owner !== "other") return undefined;
  return record.holder.kind === "computer"
    ? "This computer"
    : (record.holder.name ?? "Another device");
}

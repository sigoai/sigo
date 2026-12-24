import type { UnmountReason } from "@sigo/terminals/contract";

import type { ImageUploadState } from "./image-uploads.ts";
import type { WaitCause } from "./terminal-reconnect.ts";
import type { TerminalSearch } from "./terminal-search.ts";
import type { TerminalPosition } from "./terminal-surface.ts";

/** Why the pane shows something else than a live screen. */
export type TerminalProblem =
  | "unsupported"
  | "update-required"
  | "ended"
  | "refused"
  | "unavailable"
  | "limit"
  | "engine";

export interface TerminalSessionState extends TerminalPosition, ImageUploadState {
  readonly link:
    | { readonly kind: "connecting" }
    | { readonly kind: "live" }
    /** The stream ended a moment ago, and the page is already opening a new one. */
    | { readonly kind: "lost" }
    /** It has been gone for some seconds. The page keeps trying. */
    | { readonly kind: "reconnecting"; readonly cause: WaitCause }
    /** The channel Worker refuses streams of a page that was hidden for long; it resumes when shown. */
    | { readonly kind: "paused" }
    | { readonly kind: "stopped"; readonly problem: TerminalProblem };
  /** The device or computer in control, when the computer names it. */
  readonly holder: string | undefined;
  /** This page has control: typing goes to the program, and the program has this pane's size. */
  readonly controlled: boolean;
  /** This page had control before the stream was lost, and waits for the computer to give it back. */
  readonly restoring: boolean;
  /** `holder` took over a moment ago. */
  readonly justTyped: boolean;
  /** Input did not reach the program, or nobody can tell. The next typing clears it. */
  readonly inputCutOff: boolean;
  /** Typed while there was no stream, and dropped: it must not reach the program later. */
  readonly notSent: boolean;
  /** Older output was dropped to stay inside the history limit. */
  readonly trimmed: boolean;
  /** Files are held over the terminal, ready to drop. */
  readonly imageOver: boolean;
  /** Searches this terminal, once it can be drawn. */
  readonly search: TerminalSearch | undefined;
}

export const INITIAL: TerminalSessionState = {
  link: { kind: "connecting" },
  holder: undefined,
  controlled: false,
  restoring: false,
  justTyped: false,
  inputCutOff: false,
  notSent: false,
  atLatest: true,
  atEarliest: false,
  trimmed: false,
  imageOver: false,
  imageUpload: undefined,
  imageNotice: undefined,
  search: undefined,
};

export function unmountProblem(reason: UnmountReason): TerminalProblem {
  if (reason === "terminal_ended") return "ended";
  return reason === "limit" ? "limit" : "unavailable";
}

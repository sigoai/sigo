import type { TerminalAction } from "@sigo/terminal-engine/bindings";
import type { ScreenUpdate } from "@sigo/terminal-engine/parser";
import type { ControlRecord, TerminalReference, UnmountReason } from "@sigo/terminals/contract";

import type { StreamCloseReason } from "../environment/stream-channel-transports.ts";

// Messages between the page and its terminal Worker. Both sides come from one build, so the types
// are the contract. Terminal bytes never reach the page: it receives packed screen rows.

/** The lines the page shows. `latest` follows new output. */
export interface TerminalWindow {
  readonly top: number | "latest";
  readonly rows: number;
}

/** The rows that changed inside the window, and where the window is in the whole output. */
export interface TerminalScreen {
  readonly update: ScreenUpdate;
  /** The first line shown; 0 is the oldest line kept in this browser. */
  readonly top: number;
  /** History and screen together, in lines. */
  readonly total: number;
  /** Older lines were dropped to stay inside the history limit. */
  readonly trimmed: boolean;
}

export type TerminalWorkerCommand =
  /** Read the records stream on the transferred port. */
  | {
      readonly kind: "open";
      readonly reference: TerminalReference;
      /** This page. */
      readonly clientInstance: string;
    }
  | { readonly kind: "send"; readonly actions: readonly TerminalAction[] }
  | { readonly kind: "window"; readonly window: TerminalWindow }
  /** The last screen was drawn; the next one may come. */
  | { readonly kind: "drawn" }
  /** A new renderer needs every row again. */
  | { readonly kind: "redraw" }
  | { readonly kind: "close" };

export type TerminalWorkerEvent =
  /** The records stream is ready. `supported` is false when the computer speaks another revision. */
  | { readonly kind: "hello"; readonly supported: boolean }
  | { readonly kind: "mounted" }
  | { readonly kind: "unmounted"; readonly reason: UnmountReason }
  | { readonly kind: "control"; readonly record: ControlRecord }
  | { readonly kind: "closed"; readonly reason: StreamCloseReason }
  | { readonly kind: "screen"; readonly screen: TerminalScreen }
  /** The parser did not load. */
  | { readonly kind: "failed" };

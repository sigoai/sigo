import type { TerminalAction } from "@sigo/terminal-engine/bindings";
import type { InputModes, ScreenUpdate } from "@sigo/terminal-engine/parser";
import type { ControlRecord, TerminalReference, UnmountReason } from "@sigo/terminals/contract";

import type { StreamCloseReason } from "../environment/stream-channel-transports.ts";
import type { TypedInput } from "./terminal-input.ts";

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

/** The actions of the control machine that are records; a refusal is only shown by the page. */
export type RecordAction = Exclude<TerminalAction, { kind: "inputRefused" }>;

export type TerminalWorkerCommand =
  /** Read the records stream on the transferred port. */
  | {
      readonly kind: "open";
      readonly reference: TerminalReference;
      /** This page. */
      readonly clientInstance: string;
    }
  | { readonly kind: "send"; readonly actions: readonly RecordAction[] }
  /** Resolve typed input against the program's modes; the answer is a `typed` event. */
  | { readonly kind: "type"; readonly input: TypedInput }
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
  /** Something else gave the held terminal this size after the page's resize `seq`. In order with `control`. */
  | {
      readonly kind: "moved";
      readonly seq: number;
      readonly cols: number;
      readonly rows: number;
    }
  | {
      readonly kind: "typed";
      readonly input: TypedInput;
      /** The bytes of a key; empty for other input. */
      readonly key: Uint8Array<ArrayBuffer>;
      readonly modes: InputModes;
    }
  /**
   * Input did not reach the program, or nobody can tell. `openPaste`: the program got the start of a
   * bracketed paste and not its end.
   */
  | { readonly kind: "input-lost"; readonly openPaste: boolean }
  | { readonly kind: "closed"; readonly reason: StreamCloseReason }
  | { readonly kind: "screen"; readonly screen: TerminalScreen }
  /** The parser did not load. */
  | { readonly kind: "failed" };

import type { TerminalAction } from "@sigo/terminal-engine/bindings";
import type { InputModes, MouseReport, ScreenUpdate } from "@sigo/terminal-engine/parser";
import type {
  ControlRecord,
  PasteResult,
  TerminalReference,
  UnmountReason,
  UpstreamRecord,
} from "@sigo/terminals/contract";

import type { MessageTimes, StreamCloseReason } from "../environment/stream-channel-transports.ts";
import type { ScreenImages } from "./placed-images.ts";
import type { TypedInput } from "./terminal-input.ts";
import type { FoundMatches } from "./terminal-search.ts";
import type { PackedLines } from "./terminal-selection.ts";

// Messages between the page and its terminal Worker. Both sides come from one build, so the types
// are the contract. Terminal bytes never reach the page: it receives packed screen rows.
//
// Lines are counted from the oldest one this browser ever had, so a line keeps its number when older
// ones are dropped.

/** The lines the page shows. `latest` follows new output. */
export interface TerminalWindow {
  readonly top: number | "latest";
  readonly rows: number;
}

/** The rows that changed inside the window, and where the window is in the whole output. */
export interface TerminalScreen {
  readonly update: ScreenUpdate;
  /** The first line shown. */
  readonly top: number;
  /** The oldest line kept in this browser. */
  readonly first: number;
  /** History and screen together, in lines. */
  readonly total: number;
  /** Older lines were dropped to stay inside the history limit. */
  readonly trimmed: boolean;
  /** Changes when lines got new numbers: another width, another screen, or the whole output again. */
  readonly numbering: number;
  /** Changes with new output. */
  readonly output: number;
  readonly images: ScreenImages;
  /** The channel's times of the first new output in this screen, for the latency trace. */
  readonly times?: MessageTimes | undefined;
}

/** The actions of the control machine that are records; a refusal is only shown by the page. */
export type MachineRecord = Exclude<TerminalAction, { kind: "inputRefused" | "imageChunk" }>;

type ImageRecord = Extract<UpstreamRecord, { kind: "image" }>;
/** One chunk of an image, or the end of its upload. The Worker knows the mount and the paste mode. */
export type ImageAction =
  | Readonly<Omit<ImageRecord, "mountId" | "bracketed">>
  | { readonly kind: "paste_cancel"; readonly pasteId: number };

export type RecordAction = MachineRecord | ImageAction;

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
  /** Encode a mouse event in the format the program asked for; the answer is a `mouse` event. */
  | {
      readonly kind: "mouse";
      readonly report: MouseReport;
      readonly press: boolean;
      /** One cell in device pixels. */
      readonly cellWidth: number;
      readonly cellHeight: number;
    }
  /** Read lines `first` to `last`; `whole` adds the rows that continue them. */
  | {
      readonly kind: "lines";
      readonly id: number;
      readonly first: number;
      readonly last: number;
      readonly whole: boolean;
    }
  | {
      readonly kind: "search";
      readonly id: number;
      readonly query: string;
      readonly caseSensitive: boolean;
      /** Most matches to send; the total counts all of them. */
      readonly limit: number;
    }
  | { readonly kind: "window"; readonly window: TerminalWindow }
  /** One cell in device pixels, which gives images their place. */
  | { readonly kind: "cell"; readonly cellWidth: number; readonly cellHeight: number }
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
  | { readonly kind: "mouse"; readonly bytes: Uint8Array<ArrayBuffer>; readonly press: boolean }
  | { readonly kind: "lines"; readonly id: number; readonly lines: PackedLines }
  | { readonly kind: "matches"; readonly id: number; readonly found: FoundMatches }
  /** The computer got one chunk of an image, or refused it. */
  | { readonly kind: "image-receipt"; readonly seq: number; readonly accepted: boolean }
  | { readonly kind: "image-result"; readonly pasteId: number; readonly result: PasteResult }
  /** The parser's answers to a program that asks for images. */
  | { readonly kind: "answers"; readonly answers: readonly Uint8Array<ArrayBuffer>[] }
  /** The program copied this text (OSC 52). */
  | { readonly kind: "copied"; readonly text: string }
  /** The parser did not load. */
  | { readonly kind: "failed" };

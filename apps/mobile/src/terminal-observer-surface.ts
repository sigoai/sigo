// Terminal observer native surface: grid metrics, the ExpoLibghostty view, resize waits, and the observation frame.
import { ReconnectInput } from "@sigo/terminals/client";
import type { ControlHolder, TerminalGrid, TerminalResumeCursor } from "@sigo/terminals/contract";
import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import type { ChannelControl, TerminalChannel } from "./terminal-channel.ts";
import type { TerminalMeter } from "./terminal-metrics.ts";
import { decodeObserverFrame, decodeObserverGrid } from "./terminal-observer-frame.ts";

export interface GridMetrics extends TerminalGrid {
  cellWidth: number;
  cellHeight: number;
  pixel: number;
}

export interface TerminalSurface {
  write(data: string): Promise<string | null | void>;
  viewportText(): Promise<string>;
  readObserverSnapshot?(): Promise<string | null>;
  /** Raises the system keyboard for the terminal itself. */
  focusObservedInput(): Promise<boolean>;
  /** Puts it away again. */
  blurObservedInput(): Promise<void>;
}

export const nativeResizeTimeoutMs = 5000;

export async function waitForObserverGrid(
  surface: TerminalSurface,
  grid: TerminalGrid,
  signal: AbortSignal,
) {
  if (!surface.readObserverSnapshot || signal.aborted) return;
  await new Promise<void>((resolve, reject) => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let mismatched = false;
    const timeout = setTimeout(
      () => finish(new Error("Device cannot display the current terminal size.")),
      nativeResizeTimeoutMs,
    );
    const abort = () => finish(new Error("Terminal attachment canceled."));
    function finish(error?: Error) {
      finished = true;
      clearTimeout(timeout);
      clearTimeout(retry);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }
    async function check() {
      let raw: string | null = null;
      try {
        raw = (await surface.readObserverSnapshot?.()) ?? null;
      } catch {
        // Older native views can reject an unsupported snapshot call.
      }
      if (finished) return;
      const current = decodeObserverGrid(raw ?? null);
      if (current) mismatched = !fitsGrid(current, grid);
      if (!mismatched) finish();
      else retry = setTimeout(() => void check(), 16);
    }
    signal.addEventListener("abort", abort, { once: true });
    void check();
  });
}

export async function readObserverFrame(surface: TerminalSurface, grid: TerminalGrid | undefined) {
  try {
    const raw = await surface.readObserverSnapshot?.();
    const frame = decodeObserverFrame(raw ?? null);
    return frame && fitsGrid(grid, frame) ? frame : undefined;
  } catch {
    // The native surface is still usable if projection is unsupported or the capture fails.
    return undefined;
  }
}

/** In-flight operation: taking control, resizing, or sending. */
export type Operation = "take" | "resize" | "send";

/** A message box draft on its way to the terminal; `enter: false` is `Type without Enter`. */
export interface DraftSubmission {
  readonly text: string;
  readonly enter: boolean;
}

/** Outbound data-channel write: terminal bytes or resize while holding input control. */
export type ChannelCommand =
  | { kind: "data"; bytes: Uint8Array | readonly Uint8Array[] }
  | ({ kind: "resize" } & TerminalGrid);

export interface ObserverControlState {
  readonly owner: ChannelControl["owner"];
  readonly holder?: ControlHolder | undefined;
  readonly writable: boolean;
}

export interface Viewer {
  attemptId: number;
  signal: AbortSignal;
  streamId?: string;
  firstFrameReceived: boolean;
  /** Data channel for this terminal view (ADR-0028), populated once open. */
  channel?: TerminalChannel;
  control?: ChannelControl;
  /** Epoch from this view's take-control ack; attached to writes and must match control state to hold input control. */
  heldEpoch?: number;
  /** The size this holder last asked for, or the Host daemon stated. */
  targetGrid?: TerminalGrid;
  /** The size something else gave this holder's PTY. Layout changes then wait for the user's attention (ADR-0016). */
  movedPty?: TerminalGrid | undefined;
  preferredGrid?: TerminalGrid;
  pending?: Operation;
  /** Draft queued to send once take-control succeeds. */
  resend?: DraftSubmission;
  /** Unsent bytes typed straight into the terminal (coalesced in order, one request at a time). */
  keys?: number[];
  /** Whether this device recently held input control; not cleared by an intermediate "unowned" state when another device takes control. */
  inputHeld?: boolean;
  /** First-frame and send latency telemetry in dev builds. */
  meter?: TerminalMeter;
  /** Timestamp of the latest "Send" tap (measured from tap, including implicit take-control). */
  draftAt?: number;
}

export class MobileTerminalResume {
  readonly href: string;
  readonly queue: ReconnectInput;
  #cursor: TerminalResumeCursor | undefined;
  #usable = false;
  #uncertain = false;

  constructor(href: string, queue: ReconnectInput) {
    this.href = href;
    this.queue = queue;
  }

  get cursor() {
    return this.#usable ? this.#cursor : undefined;
  }

  get uncertain() {
    return this.#uncertain;
  }

  updateCursor(cursor: TerminalResumeCursor | undefined, snapshot = false) {
    this.#cursor = cursor;
    this.#usable = !snapshot;
  }

  confirmSnapshot() {
    this.#usable = true;
  }

  advance(bytes: number) {
    if (this.#cursor) this.#cursor.offset += bytes;
  }

  setUncertain(uncertain: boolean) {
    this.#uncertain = uncertain;
  }
}

export function writable(viewer: Viewer) {
  return (
    !viewer.signal.aborted &&
    viewer.firstFrameReceived &&
    viewer.control?.owner === "self" &&
    viewer.control.epoch === viewer.heldEpoch
  );
}

/** Whether two control events refer to the same holder. */
export function sameHolder(left: ControlHolder | undefined, right: ControlHolder | undefined) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export const NativeTerminal = requireNativeView<{
  readOnly: boolean;
  allowTerminalReplies: boolean;
  style: StyleProp<ViewStyle>;
  theme: {
    background: string;
    foreground: string;
    cursorColor: string;
    palette?: readonly string[];
  };
  ref: Ref<TerminalSurface>;
  onResize: (event: { nativeEvent: GridMetrics }) => void;
  onTextSelection: (event: { nativeEvent: { text: string } }) => void;
  onInput: (event: { nativeEvent: { data: string } }) => void;
  /** Ctrl and Alt locked on the key bar; the native view applies them to the next key typed into it. */
  modifiers: { ctrl: boolean; alt: boolean };
  /** The next key was typed and carried the locked modifiers. */
  onModifiersUsed: () => void;
  /** Rows from the top of the screen to the cursor or the last text, on every change (iOS). */
  onContentRows: (event: { nativeEvent: { rows: number } }) => void;
  /** Screen and input modes from the native parser: once after the first write, then on every change. */
  onTerminalModes: (event: { nativeEvent: unknown }) => void;
}>("ExpoLibghostty");

export const initialViewport = { width: 160, height: 96 };

export function fitsGrid(current: TerminalGrid | undefined, grid: TerminalGrid) {
  return current?.cols === grid.cols && current.rows === grid.rows;
}

/** Forgets that something else resized the PTY once the layout has reached that size too. */
export function adoptMovedPty(connection: Viewer, grid: TerminalGrid): void {
  const { movedPty } = connection;
  if (movedPty?.cols !== grid.cols || movedPty.rows !== grid.rows) return;
  connection.targetGrid = grid;
  delete connection.movedPty;
}

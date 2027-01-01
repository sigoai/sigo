// Terminal observer native surface: grid metrics, the ExpoLibghostty view, resize waits, and the observation frame.
import { ReconnectInput } from "@sigo/terminals/client";
import type { ControlHolder, TerminalGrid, TerminalResumeCursor } from "@sigo/terminals/contract";
import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import type { ChannelControl, TerminalChannel } from "./terminal-channel.ts";
import type { TerminalMeter } from "./terminal-metrics.ts";

export interface GridMetrics extends TerminalGrid {
  cellWidth: number;
  cellHeight: number;
  pixel: number;
}

export interface TerminalSurface {
  write(data: string): Promise<string | null | void>;
  viewportText(): Promise<string>;
  /** The grid that the parser has now (iOS, where the parser follows the view on another thread). */
  parserGrid?(): Promise<TerminalGrid | null>;
  /** Raises the system keyboard for the terminal itself. */
  focusObservedInput(): Promise<boolean>;
  /** Puts it away again. */
  blurObservedInput(): Promise<void>;
  /** The key bar sent a key, together with the typed text that waited here (iOS). */
  hostSentKey?(enter: boolean): Promise<void>;
  /** Leaves the history for the last line (iOS). */
  scrollToEnd?(): Promise<void>;
}

export const nativeResizeTimeoutMs = 5000;

/** Waits until the parser has `grid`: output written earlier would wrap at the old width. */
export async function waitForParserGrid(
  surface: TerminalSurface,
  grid: TerminalGrid,
  signal: AbortSignal,
) {
  if (!surface.parserGrid) return;
  const deadline = Date.now() + nativeResizeTimeoutMs;
  while (!signal.aborted) {
    const current = await surface.parserGrid();
    // Without a surface there is no parser to wait for.
    if (current === null || fitsGrid(current, grid)) return;
    if (Date.now() >= deadline) throw new Error("Device cannot display the current terminal size.");
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

/**
 * Text typed at a slow shell prompt that waits on this device until its line is sent: `typed` goes behind what waits,
 * `deleted` comes off its end, and `release` sends it without a key.
 */
export interface HeldInput {
  readonly kind: "typed" | "deleted" | "release";
  readonly text: string;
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
  /** This device asks for control back only because its stream returned: the size it had, until the answer states the PTY's. */
  returningGrid?: TerminalGrid | undefined;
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
  /** The size this device gave the terminal while it held control: a reconnected stream asks for control back (ADR-0095). */
  heldGrid: TerminalGrid | undefined;
  #viewer: Viewer | undefined;
  #cursor: TerminalResumeCursor | undefined;
  #usable = false;
  #uncertain = false;

  constructor(href: string, queue: ReconnectInput) {
    this.href = href;
    this.queue = queue;
  }

  /** Moves on to the stream of `viewer`, keeping the size that the one before it left. */
  follow(viewer: Viewer) {
    this.heldGrid = this.#viewer?.targetGrid ?? this.heldGrid;
    this.#viewer = viewer;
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
  /** `scroll`: from a drag, while the view takes no keys (iOS). */
  onInput: (event: { nativeEvent: { data: string; scroll?: boolean } }) => void;
  /** iOS only. Every `onInput` goes behind what waits. */
  onHeldInput: (event: { nativeEvent: HeldInput }) => void;
  /** Whether a shell reads the keys, so its line may wait on this device (iOS). Undefined changes nothing. */
  holdsLines: boolean | undefined;
  /** Ctrl and Alt locked on the key bar; the native view applies them to the next key typed into it. */
  modifiers: { ctrl: boolean; alt: boolean };
  /** The next key was typed and carried the locked modifiers. */
  onModifiersUsed: () => void;
  /** Whether a drag may scroll a full-screen program, which only the device in control does (iOS, ADR-0096). */
  scrollsProgram: boolean;
  /** The history is on screen, or the last line again (iOS). */
  onScrolledUp: (event: { nativeEvent: { scrolledUp: boolean } }) => void;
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

/** Asks for `grid` as this holder's PTY size. */
export async function resizePty(
  channel: TerminalChannel,
  connection: Viewer,
  epoch: number,
  grid: TerminalGrid,
) {
  delete connection.movedPty;
  await channel.resize(epoch, grid);
  connection.targetGrid = grid;
}

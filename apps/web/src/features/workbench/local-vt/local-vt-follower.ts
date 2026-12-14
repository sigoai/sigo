import type { TerminalRenderer } from "@sigo/terminal-renderer/client";
import { HEADER } from "@sigo/terminal-vt/screen";

import { countViewRefresh } from "../terminal-test-hooks.ts";
import type { LocalMount } from "./local-channel.ts";
import type { ScreenModel } from "./screen-model.ts";

/** Upper bound on one frame-counter wait, so a wait on a replaced SAB cannot hang. */
const FRAME_WAIT_TIMEOUT_MS = 5000;
/** Timeout for restoring scrollback reading position after reflow while waiting for history pages at the new width; keeps browser position afterward. */
const REFLOW_RESTORE_MS = 2000;

type WaitAsync = (
  view: Int32Array,
  index: number,
  value: number,
  timeout: number,
) => { async: boolean; value: Promise<string> | string };

export interface FollowerPorts {
  readonly signal: AbortSignal;
  readonly renderer: TerminalRenderer;
  readonly address: string;
  readonly drawing: () => boolean;
  readonly model: () => ScreenModel | undefined;
  readonly mount: () => LocalMount | undefined;
  readonly view: () => { refresh(): void } | undefined;
  readonly onFrame: ((at: number) => void) | undefined;
  readonly onSynced: () => void;
  readonly onRestored: () => void;
}

// Frame following for a local terminal pane (ADR-0028): refresh the view when the SAB or history changes,
// sleep on the SAB frame counter while idle, and resend the device-pixel cell size when appearance changes.

export class ScreenFollower {
  readonly #ports: FollowerPorts;
  /** Scheduled follow frame (0 when none). */
  #frame = 0;
  /** Follow loop runs (view mounted); wakes before mount or after stop are ignored. */
  #following = false;
  /** Int32 view of the current screen SAB, used to wait on its frame counter. */
  #words: Int32Array | undefined;
  /** Outstanding frame-counter wait; a settled wait that is no longer current is ignored. */
  #waiting: { words: Int32Array; seen: number } | undefined;
  /** Restore scrollback reading position after reflow (wait for history pages at new width): returns true when done; drops on timeout. */
  #restoreReflow: { run: () => boolean; until: number } | undefined;
  /** Device-pixel cell size last sent to this mount's local VT (SIGO-304); reset per mount. */
  #cellSent: { width: number; height: number } | undefined;

  constructor(ports: FollowerPorts) {
    this.#ports = ports;
  }

  /** Start following once the view is mounted. */
  start(): void {
    this.#following = true;
    this.#follow();
  }

  /** Stop following: cancel the scheduled frame and drop any outstanding frame wait. */
  stop(): void {
    this.#following = false;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#waiting = undefined;
  }

  /** New screen SAB: wait on its frame counter. */
  setWords(words: Int32Array | undefined): void {
    this.#words = words;
  }

  /** Reset per-mount cell state. */
  resetCell(): void {
    this.#cellSent = undefined;
  }

  /** Visible in foreground or preparing in a scene slot: both need frames received and painted. */
  recalibrate(drawing: boolean): void {
    if (drawing) {
      this.wake();
      return;
    }
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#waiting = undefined;
  }

  /** Wait for history pages after a reflow; the callback returns true once restored. */
  rememberReflow(run: () => boolean): void {
    this.#restoreReflow = { run, until: performance.now() + REFLOW_RESTORE_MS };
    this.wake();
  }

  /** Schedule one follow pass on the next animation frame (coalesces repeated wakes within a frame); never for a pane that is not drawn. */
  wake = (): void => {
    if (!this.#following || this.#frame || this.#ports.signal.aborted || !this.#ports.drawing())
      return;
    this.#frame = requestAnimationFrame(this.#follow);
  };

  /** Keep the local VT's cell size equal to the renderer's device-pixel cell, so kitty images size and place like the text (SIGO-304). */
  syncCell(): void {
    const look = this.#ports.renderer.appearance;
    const mount = this.#ports.mount();
    if (!look || !mount) return;
    const width = Math.round(look.cellWidth * look.dpr);
    const height = Math.round(look.cellHeight * look.dpr);
    if (this.#cellSent?.width === width && this.#cellSent.height === height) return;
    this.#cellSent = { width, height };
    mount.setCellSize(width, height);
  }

  /**
   * One follow pass: refresh the view when the SAB or history changed. Keeps scheduling frames only while work is
   * pending (unread frame, reflow restore); otherwise sleeps on the SAB frame counter so an idle pane costs no frames.
   */
  readonly #follow = () => {
    this.#frame = 0;
    if (!this.#following || this.#ports.signal.aborted || !this.#ports.drawing()) return;
    this.syncCell();
    const model = this.#ports.model();
    if (model?.sync()) {
      this.#ports.view()?.refresh();
      countViewRefresh(this.#ports.address);
      this.#ports.onFrame?.(Date.now());
      this.#ports.onSynced();
      const restore = this.#restoreReflow;
      if (restore && (restore.run() || performance.now() > restore.until))
        this.#restoreReflow = undefined;
    }
    const words = this.#words;
    const seen = words ? Atomics.load(words, HEADER.frame) : undefined;
    // Unread frame (writer was mid-publish during sync) or reflow restore still waiting for history pages: keep following.
    if (this.#restoreReflow || (model && seen !== undefined && seen !== model.screenStamp().frame))
      return this.wake();
    if (words && seen !== undefined) this.#awaitFrame(words, seen);
  };

  /** Sleep until the writer publishes a frame after `seen` (it calls `Atomics.notify` on the frame counter). */
  #awaitFrame(words: Int32Array, seen: number) {
    const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;
    // No waitAsync: fall back to per-frame polling.
    if (!waitAsync) return this.wake();
    const current = this.#waiting;
    if (current?.words === words && current.seen === seen) return;
    const waiting = { words, seen };
    this.#waiting = waiting;
    // With timeout: a wait on a replaced SAB does not hang forever. A wait that times out without a new frame re-arms silently
    // instead of scheduling an animation frame (idle panes cost no frames).
    const result = waitAsync(words, HEADER.frame, seen, FRAME_WAIT_TIMEOUT_MS);
    const settled = (outcome: string) => {
      if (this.#waiting !== waiting) return;
      this.#waiting = undefined;
      if (
        outcome === "timed-out" &&
        Atomics.load(words, HEADER.frame) === seen &&
        this.#words === words
      )
        return this.#awaitFrame(words, seen);
      this.wake();
    };
    if (result.async && typeof result.value !== "string") void result.value.then(settled);
    else settled(typeof result.value === "string" ? result.value : "ok");
  }
}

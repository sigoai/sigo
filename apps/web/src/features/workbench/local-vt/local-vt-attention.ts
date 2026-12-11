// Takeover and sizing for a local terminal pane (ADR-0016 revision, SIGO-291/299):
// - Only gaining attention (pane becoming visible, visible on mount, window foregrounded, stage presenting in place) sends "takeover + RESIZE" at this pane's size without waiting for ack;
//   background mounts, pane resizes, or another client taking control do not count as gaining attention, avoiding ping-pong resizing.
// - When this client holds control, the PTY follows the grid from the layout engine; for background terminals after geometry settles, the stage presizes them (presize: suspended lease, no input).
// - When size still mismatches on click, stage prepare handles fallback: resize and wait for program redraw completion (`redrawn`).
// - When the displaced side regains attention, it clears the banner, waits for pane relayout, and takes control once cleanly.
// Handles only takeover state and resize requests; stream mounting and input are handled by local-vt-stream / local-vt-input.
import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { CanvasStage } from "../canvas-stage.ts";
import {
  hasAttention,
  preferredGrid,
  type TakeoverNotice,
  type TerminalControlSnapshot,
  type ViewerConnection,
} from "../terminal-session-types.ts";
import type { LocalMount, LocalMountEvent } from "./local-channel.ts";

/** Max frames to wait for the banner to dismiss when regaining attention before taking control anyway. */
const BANNER_WAIT_FRAMES = 6;
/** How long to hold the shrunk size during redraw before restoring: the program needs to observe the shrunk size first. */
const REDRAW_RESTORE_MS = 100;

type ControlEvent = Extract<LocalMountEvent, { t: "control" }>;

export interface AttentionPorts {
  readonly viewer: ViewerConnection;
  readonly inputOnly?: boolean | undefined;
  readonly onOwnership?: ((owned: boolean) => void) | undefined;
  readonly signal: AbortSignal;
  readonly stage?: CanvasStage | undefined;
  readonly viewport: () => HTMLDivElement | null;
  readonly host: () => HTMLDivElement | null;
  readonly setError: Dispatch<SetStateAction<string>>;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly reportViewers: (viewers: readonly ControlHolder[]) => void;
  /** Auto-reattach after disconnect recovery (SIGO-257): yield on first attention if another device holds control. */
  readonly recovery?: boolean | undefined;
  /** Recovery gate: true until both the new first frame and current input ownership are ready. */
  readonly setRecoveryGated?: ((gated: boolean) => void) | undefined;
  /** Current stream mount (absent while a remote environment is unmounted or reconnecting). */
  readonly mount: () => LocalMount | undefined;
  /** PTY size reported by core. */
  readonly pty: () => TerminalGrid | undefined;
  /** Current grid of the local screen. */
  readonly drawn: () => TerminalGrid | undefined;
  /** Pending takeover during prepare failed: treat first screen as ready using the existing screen. */
  readonly reportReady: () => void;
}

const sameGrid = (a: TerminalGrid | undefined, b: TerminalGrid | undefined) =>
  !!a && !!b && a.cols === b.cols && a.rows === b.rows;

export class LocalVtAttention {
  readonly #ports: AttentionPorts;
  #owner: "none" | "self" | "other" = "none";
  #epoch = 0;
  #holder: ControlHolder | undefined;
  #takingId: number | undefined;
  /** This client recently held input ownership (show banner only when another client takes control). */
  #held = false;
  /** Pending presize awaiting ack (background mount takeover, SIGO-299). */
  #presizeId: number | undefined;
  #settlePresize: (() => void) | undefined;
  /** Presize acquired a suspended lease for this client: resize directly on later geometry changes (Companion only honors our suspended lease). */
  #presized = false;
  /** Most recent PTY size requested per layout: skip duplicate sends for the same grid. */
  #requested: TerminalGrid | undefined;
  /** Last grid provided by the layout engine (single canvas). */
  #laidOut: TerminalGrid | undefined;
  /** Attention gained before takeover was possible (view unmounted or viewport not laid out yet): take control once laid out. */
  #attending = false;
  /** Stage switched this pane to the foreground in place (`onPresented`) before React visibility caught up. */
  #presented = false;
  /** Banner shown when displaced (previously held by this client): dismiss banner first on regaining attention. */
  #bannered = false;
  /** Frame waiting for banner dismissal and pane relayout. */
  #unbanner: number | undefined;
  /** User clicked it and is waiting for the first screen (SIGO-293): took control at pane size; ready once PTY catches up and redraw completes. */
  #preparing = false;
  /** Click fallback: waiting for program redraw at new size (`redrawn` from channel worker). */
  readonly #redraws = new Set<() => void>();
  /** Whether the program redraws on SIGWINCH (learned by the channel worker from whether output follows size changes, SIGO-296); undefined while unknown. */
  #programRedraws: boolean | undefined;
  /**
   * Recovery gate (SIGO-257): true during auto-reattach after disconnect recovery until the new first frame, control state, and input ownership are ready.
   * First attention claim during this period follows takeover arbitration: yield if another device holds control (only user input takes control).
   */
  #recovering: boolean;
  /** Control state has been received at least once on this mount. */
  #controlled = false;
  #inputOwnership = false;
  readonly #controlListeners = new Set<(event?: ControlEvent) => void>();

  constructor(ports: AttentionPorts) {
    this.#ports = ports;
    this.#recovering = ports.recovery === true;
    if (this.#recovering) ports.setRecoveryGated?.(true);
  }

  /** Recovery gate: release once screen is painted, control state is known, and no takeover is in flight. */
  #settleRecovery() {
    if (!this.#recovering) return;
    if (!this.#ports.viewer.painted || !this.#controlled || this.#takingId !== undefined) return;
    this.#recovering = false;
    this.#ports.setRecoveryGated?.(false);
  }

  get presented(): boolean {
    return this.#presented;
  }

  /** Current control ownership snapshot for guarded paste conflict detection (SIGO-431). */
  controlSnapshot(): TerminalControlSnapshot {
    return {
      owner: this.#owner,
      epoch: this.#epoch,
      ...(this.#holder && { holder: this.#holder }),
    };
  }

  watchControl(listener: (event?: ControlEvent) => void, signal: AbortSignal): void {
    if (signal.aborted) return;
    this.#controlListeners.add(listener);
    signal.addEventListener("abort", () => this.#controlListeners.delete(listener), { once: true });
  }

  /** A takeover can publish owner none before the new lease is granted. */
  waitForOtherControl(timeoutMs: number): Promise<TerminalControlSnapshot | undefined> {
    if (this.#owner === "other") return Promise.resolve(this.controlSnapshot());
    const stop = new AbortController();
    const signal = AbortSignal.any([
      this.#ports.signal,
      stop.signal,
      AbortSignal.timeout(timeoutMs),
    ]);
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.watchControl((event) => {
        if (event?.owner === "none") return;
        resolve(event?.owner === "other" ? this.controlSnapshot() : undefined);
        stop.abort();
      }, signal);
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
  }

  /** This client holds input ownership with no takeover in flight. */
  ownsInput(): boolean {
    return (
      this.#owner === "self" &&
      this.#takingId === undefined &&
      (!this.#ports.inputOnly || this.#inputOwnership)
    );
  }

  /** This client determines the grid: holds input ownership or has sent a takeover (screen locally reflowed to pane size). */
  ownsGrid(): boolean {
    return this.ownsInput() || this.#takingId !== undefined;
  }

  /** Takeover from this client is still awaiting ack. */
  get taking(): boolean {
    return this.#takingId !== undefined;
  }

  /** Pane is currently visible to the user (React visibility or presented in place by the stage). */
  #shown(): boolean {
    const { viewer, host } = this.#ports;
    return (viewer.visible || this.#presented) && !host()?.closest("[hidden]");
  }

  /** Compute target grid for the pane: prefer layout engine grid, or measure viewport on standalone terminal pages. */
  #target(): TerminalGrid | undefined {
    const container = this.#ports.viewport();
    const view = this.#ports.viewer.terminal;
    return (
      this.#laidOut ?? (container && view ? preferredGrid(container, view) : this.#ports.drawn())
    );
  }

  #take(mount: LocalMount, target: TerminalGrid) {
    if (this.#ports.inputOnly) this.#requested = target;
    this.#takingId = mount.take(target.cols, target.rows);
  }

  #resize(mount: LocalMount | undefined, target: TerminalGrid) {
    this.#requested = target;
    mount?.resize(target.cols, target.rows);
  }

  /** Stream detached: clear takeover state. */
  reset(): void {
    this.#takingId = undefined;
    this.#owner = "none";
    this.#inputOwnership = false;
    this.#ports.onOwnership?.(false);
    this.#epoch = 0;
    this.#holder = undefined;
    this.#controlled = false;
    for (const listener of this.#controlListeners) listener();
    this.#preparing = false;
    this.#presizeId = undefined;
    this.#programRedraws = undefined;
    this.#settlePresize?.();
    this.cancelRedraws();
  }

  dispose(): void {
    if (this.#unbanner !== undefined) cancelAnimationFrame(this.#unbanner);
    this.cancelRedraws();
  }

  cancelRedraws(): void {
    for (const settle of this.#redraws) settle();
    this.#redraws.clear();
  }

  /**
   * Take control at pane size while waiting for the first screen (user clicked it, counting as attention):
   * SIGWINCH redraw finishes before switching, so the first displayed frame is already complete at the new size.
   */
  prepare(): void {
    if (this.#ports.inputOnly) return;
    this.#preparing = true;
    const mount = this.#ports.mount();
    const target = this.#laidOut;
    if (!mount || !target) return;
    if (this.#owner === "self") {
      if (!sameGrid(this.#ports.pty(), target)) this.#resize(mount, target);
    } else if (this.#takingId === undefined) {
      // User clicked it, which counts as gaining attention: report visible first (background mount takeover only presizes, SIGO-299).
      mount.setVisible(true);
      this.#take(mount, target);
    }
  }

  /** Whether the screen can be considered ready once the first frame arrives: while preparing, wait for PTY to match pane size. */
  settlePrepared(): boolean {
    const target = this.#laidOut;
    if (this.#preparing && target && !sameGrid(this.#ports.pty(), target)) return false;
    this.#preparing = false;
    return true;
  }

  /** Control state changed (including takeover and presize acks). */
  control(event: ControlEvent): void {
    this.#owner = event.owner;
    this.#epoch = event.epoch;
    this.#holder = event.owner === "other" ? event.holder : undefined;
    const firstControl = !this.#controlled;
    this.#controlled = true;
    if (event.takeId !== 0 && event.takeId === this.#presizeId) this.#presizeAnswered(event);
    if (event.takeId !== 0 && event.takeId === this.#takingId) this.#takeAnswered(event);
    if (event.owner !== "self") this.#inputOwnership = false;
    for (const listener of this.#controlListeners) listener(event);
    this.#ports.onOwnership?.(this.ownsInput());
    const { setNotice, viewer, reportViewers } = this.#ports;
    if (this.#owner === "self") {
      this.#held = true;
      this.#presized = false;
      this.#bannered = false;
      setNotice(undefined);
      if (this.#laidOut) this.followLayout(this.#laidOut);
    } else if (this.#owner === "other") {
      setNotice({ holder: event.holder, banner: this.#held });
      this.#bannered = this.#held;
      this.#held = false;
      this.#presized = false;
    }
    if (viewer.visible) reportViewers(event.viewers);
    // First control state arrived during recovery: fulfill any held attention claim per arbitration.
    if (firstControl && this.#recovering && this.#attending) this.claim(true);
    this.#settleRecovery();
  }

  #presizeAnswered(event: ControlEvent) {
    this.#presizeId = undefined;
    this.#settlePresize?.();
    if (event.take === "taken") this.#presized = true;
    // Presize failed (another device holds control): size will not catch up, stop waiting in click fallback.
    else if (this.#takingId === undefined) this.cancelRedraws();
    // Clicked while waiting for ack: follow up with attention-based takeover.
    if (this.#ports.viewer.visible || this.#presented) this.claim(true);
  }

  #takeAnswered(event: ControlEvent) {
    this.#takingId = undefined;
    if (this.#ports.inputOnly) this.#inputOwnership = event.take === "taken";
    if (event.take !== "conflict" && event.take !== "unavailable") return;
    this.cancelRedraws();
    this.#ports.setError("Another device just took control. Type again to take control back.");
    // Takeover while waiting for the first screen failed: stop waiting for the new size and report ready with the existing screen.
    if (this.#preparing) {
      this.#preparing = false;
      this.#ports.reportReady();
    }
  }

  /**
   * Stage switches scenes in place (SIGO-290): pane moving to foreground counts as gaining attention, taking control at layout grid
   * in the same click task (local screen reflows immediately without waiting for PTY). Returns true so caller lays out viewport and scrolls to latest.
   */
  presentedChanged(shown: boolean): boolean {
    this.#presented = shown;
    if (!shown) {
      this.#attending = false;
      return false;
    }
    this.#ports.mount()?.setVisible(true);
    this.#ports.viewer.terminal?.setVisible(true);
    this.claim(true);
    return true;
  }

  /** Pane hidden: no longer in foreground, cancel any unfulfilled takeover. Caller calls `claim(true)` on becoming visible after mounting stream. */
  hidden(): void {
    this.#presented = false;
    this.#attending = false;
  }

  /**
   * Layout engine reports pane grid (single canvas, every relayout): resize PTY immediately when this client holds control.
   * Background tab terminals skip per-relayout updates and are presized by the stage after geometry settles; terminals held by others wait for attention.
   */
  followLayout(next: TerminalGrid): void {
    const first = this.#laidOut === undefined;
    this.#laidOut = next;
    if (first && this.#preparing) this.prepare();
    if (this.#attending) this.claim(true);
    if (!this.ownsInput()) return;
    if (sameGrid(this.#ports.pty(), next)) {
      this.#requested = undefined;
      return;
    }
    if (sameGrid(this.#requested, next)) return;
    this.#resize(this.#ports.mount(), next);
  }

  /**
   * Presize a background terminal's PTY after geometry settles (SIGO-299): if previously held by us (suspended lease), resize directly;
   * if unheld, send a background mount takeover. Foreground panes take control on attention; terminals held by other devices are left alone;
   * skip if PTY already matches. Returns a Promise when waiting for an ack.
   */
  presize(target: TerminalGrid): Promise<void> | undefined {
    if (this.#ports.inputOnly) {
      this.#ports.mount()?.capture();
      return undefined;
    }
    const mount = this.#ports.mount();
    if (!mount || this.#ports.viewer.visible || this.#presented) return undefined;
    if (this.#takingId !== undefined || this.#presizeId !== undefined) return undefined;
    // Presize leaves this PTY at its grid (held elsewhere, or already sized): capture the deferred screen as it is.
    if (this.#owner !== "none" || sameGrid(this.#ports.pty(), target)) {
      mount.capture();
      return undefined;
    }
    if (this.#held || this.#presized) {
      this.#resize(mount, target);
      return undefined;
    }
    this.#presizeId = mount.presize(target.cols, target.rows);
    return new Promise((resolve) => {
      this.#settlePresize = () => {
        this.#settlePresize = undefined;
        resolve();
      };
    });
  }

  /**
   * Click fallback before switching (SIGO-299): when size still mismatches, resize per layout and wait for program redraw completion;
   * caller sets the upper timeout and switches regardless once expired.
   */
  prepareRedraw(signal: AbortSignal): Promise<void> | undefined {
    if (this.#ports.inputOnly) return undefined;
    const mount = this.#ports.mount();
    const target = this.#laidOut;
    if (!mount || !target || !this.#ports.viewer.terminal) return undefined;
    // Program does not redraw (static output): no new frame will arrive, switch immediately using local reflow; attention takeover updates size.
    if (this.#programRedraws === false) return undefined;
    if (sameGrid(this.#ports.pty(), target) && this.#presizeId === undefined) return undefined;
    if (this.#owner === "other") {
      // Held by another device: user clicking it counts as gaining attention (ADR-0016), report visible before takeover; screen redraws in background before ack.
      if (this.#takingId === undefined) this.#takeOnClick(mount, target, signal);
    } else if (this.#presizeId === undefined) void this.presize(target);
    mount.redraw(target.cols, target.rows);
    return new Promise<void>((resolve) => {
      const settle = () => {
        this.#redraws.delete(settle);
        resolve();
      };
      this.#redraws.add(settle);
      signal.addEventListener("abort", settle, { once: true });
    });
  }

  /** Channel worker learned whether the program redraws on SIGWINCH (SIGO-296). */
  programRedraws(redraws: boolean): void {
    this.#programRedraws = redraws;
  }

  #takeOnClick(mount: LocalMount, target: TerminalGrid, signal: AbortSignal) {
    mount.setVisible(true);
    this.#take(mount, target);
    signal.addEventListener(
      "abort",
      () => {
        // User clicked elsewhere before switching in: retract visibility so the lease suspends.
        const { viewer } = this.#ports;
        if (!viewer.visible && !this.#presented && this.#ports.mount() === mount)
          mount.setVisible(false);
      },
      { once: true },
    );
  }

  /** Take control at our size (ADR-0016): pane visible, page has attention, screen painted; does not wait for ack. */
  claim(force = false): void {
    if (this.#ports.inputOnly) {
      this.#settleRecovery();
      return;
    }
    if (!this.#shown() || !hasAttention()) {
      this.#attending = false;
      this.#settleRecovery();
      return;
    }
    if (this.#takingId !== undefined) return;
    if (this.#recovering) {
      // Wait for first control state during recovery; yield if another device holds control (SIGO-257), taking control only on later input.
      if (!this.#controlled) {
        if (force) this.#attending = true;
        return;
      }
      if (this.#owner === "other") {
        this.#attending = false;
        this.#settleRecovery();
        return;
      }
    }
    if (this.#unbanner !== undefined) {
      // Waiting for banner dismissal: ignore resize events during this window so we do not take control at the old height.
      if (force) this.#attending = true;
      return;
    }
    if (force && this.#owner === "other" && this.#bannered) {
      this.#dropBanner();
      return;
    }
    const container = this.#ports.viewport();
    const view = this.#ports.viewer.terminal;
    const width = view?.cellSize.width;
    if (!container || !view || !width || container.clientWidth < 16 + 4 * width) {
      // View or viewport not ready yet: hold this attention claim until layout completes.
      if (force) this.#attending = true;
      return;
    }
    this.#attending = false;
    this.#claimGrid(force, this.#laidOut ?? preferredGrid(container, view));
    this.#settleRecovery();
  }

  #claimGrid(force: boolean, target: TerminalGrid) {
    const mount = this.#ports.mount();
    if (this.#owner === "self") {
      // Already hold input ownership: resize PTY to our grid on pane change or regaining attention (an external client may have changed it).
      const differs = !sameGrid(target, this.#ports.pty());
      if (force || (differs && !sameGrid(this.#requested, target))) this.#resize(mount, target);
      return;
    }
    // Held by another or unheld: take control only on gaining attention; background mounts, pane resizes, or another client taking over do not qualify (ADR-0016).
    if (force && mount) this.#take(mount, target);
  }

  /** Pane resized (ResizeObserver): only a pending attention claim triggers takeover here. */
  resized(): void {
    this.claim(this.#attending);
  }

  /**
   * Displaced client regains attention: pane is shorter while banner is shown, so dismiss banner first, wait for removal (a few frames max),
   * relayout at the restored pane height, and take control once cleanly (program sees only one SIGWINCH).
   */
  #dropBanner() {
    this.#bannered = false;
    this.#attending = true;
    this.#ports.setNotice(undefined);
    let frames = 0;
    const settle = () => {
      frames += 1;
      // Banner sits inside the pane card, outside the terminal view: look up by pane (or terminal view on standalone pages).
      const viewport = this.#ports.viewport();
      const pane = viewport?.closest("[data-layout-pane]") ?? viewport?.closest(".terminal-view");
      if (pane?.querySelector('[data-slot="pane-takeover"]') && frames < BANNER_WAIT_FRAMES) {
        this.#unbanner = requestAnimationFrame(settle);
        return;
      }
      this.#unbanner = undefined;
      // Stage relayout provides the new grid (followLayout takes control while attending); standalone pages without stage measure viewport.
      this.#ports.stage?.relayout();
      if (this.#attending) this.claim(true);
    };
    this.#unbanner = requestAnimationFrame(settle);
  }

  /** Take control before sending input when lacking ownership (single takeover + RESIZE record); later input and images queue behind the ack in the channel worker. */
  inputGrid(): TerminalGrid | undefined {
    return this.#target();
  }

  takeForInput(): number | undefined {
    const mount = this.#ports.mount();
    if (this.ownsInput() || !mount) return undefined;
    if (this.#takingId !== undefined) return this.#takingId;
    const target = this.#target();
    if (!target) return;
    if (this.#shown()) mount.setVisible(true);
    this.#take(mount, target);
    return this.#takingId;
  }

  /**
   * Input rejected due to stale epoch or non-ownership (SIGO-300): that was intentional user input, so re-take control per ADR-0016
   * and let the worker resend in order after the ack. If the pane is no longer visible (switched away), do not steal control: drop input and notify.
   */
  retake(): void {
    const mount = this.#ports.mount();
    if (!mount || this.#takingId !== undefined) return;
    const target = this.#target();
    if (!this.#shown() || !target) {
      mount.dropUnsent();
      return;
    }
    // Attention-based takeover must report visible first (takeover on an invisible mount only presizes without accepting input, SIGO-299).
    mount.setVisible(true);
    this.#take(mount, target);
  }

  canRedraw(): boolean {
    return this.#ports.viewer.visible && this.ownsInput() && !!this.#ports.pty();
  }

  /** Kernel skips SIGWINCH when size is unchanged: temporarily decrement rows by 1 and restore shortly so the program sees two size changes and redraws the full screen. */
  redraw(): boolean {
    const current = this.#ports.pty();
    const mount = this.#ports.mount();
    if (!this.canRedraw() || !current || !mount) return false;
    const shrunk = {
      cols: current.cols,
      rows: current.rows > 1 ? current.rows - 1 : current.rows + 1,
    };
    this.#resize(mount, shrunk);
    setTimeout(() => {
      // Skip restore if target grid changed (already sent new size) or connection ended while waiting.
      const now = this.#ports.mount();
      if (this.#ports.signal.aborted || this.#requested !== shrunk || !now) return;
      this.#resize(now, current);
    }, REDRAW_RESTORE_MS);
    return true;
  }
}

// Takeover and sizing for a local terminal pane (ADR-0016, aligned with herdr-app / herdr-core ordered size control):
// - User attention claims the grid: the pane gaining keyboard focus (click, pane navigation, Tab switch landing on it), a pointer press
//   on the terminal screen, or input. It sends "takeover + RESIZE" at this pane's size without waiting for ack, or re-sends RESIZE when
//   this client already holds control (the core hands the grid to whichever viewer resized last).
// - Passive events never steal: mounting, becoming visible, the stage presenting a Tab in place, the window or page returning to the
//   foreground. They only fill a vacant terminal whose PTY already has this pane's size (or no known size yet), like herdr-core's
//   passive viewer. Hover, scroll, and wheel do nothing.
// - When this client holds control, the PTY follows the grid from the layout engine, unless another core viewer (Herdr App, `hc attach`)
//   resized it since: then this pane pads at their size until the next user attention.
// - Background terminals are presized after geometry settles (presize: suspended lease, no input), like herdr-app's `fit_hidden_tabs`.
// - When size still mismatches on a Tab switch, stage prepare resizes unheld terminals and waits for program redraw (`redrawn`).
// - When the displaced side regains user attention, it clears the banner, waits for pane relayout, and takes control once cleanly.
// Handles only takeover state and resize requests; stream mounting and input are handled by local-vt-stream / local-vt-input.
import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";

import {
  hasAttention,
  preferredGrid,
  type TerminalControlSnapshot,
} from "../terminal-session-types.ts";
import type { LocalMount, LocalMountEvent } from "./local-channel.ts";
import { claimDecision, gridClaimAction } from "./local-vt-attention-decisions.ts";
import { type Attention, type AttentionPorts } from "./local-vt-attention-types.ts";
import { LocalVtPreparation, SENT_LIMIT } from "./local-vt-preparation.ts";
import { TakeoverBanner } from "./local-vt-takeover-banner.ts";

type ControlEvent = Extract<LocalMountEvent, { t: "control" }>;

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
  /** Presize and redraw preparation for Tab switches. */
  readonly #prep: LocalVtPreparation;
  /** Most recent PTY size requested per layout: skip duplicate sends for the same grid. */
  #requested: TerminalGrid | undefined;
  /** Last grid provided by the layout engine (single canvas). */
  #laidOut: TerminalGrid | undefined;
  /** Attention gained before takeover was possible (view unmounted, viewport not laid out, or control state unknown): claim once ready. */
  #attending: Attention | undefined;
  /**
   * Another viewer resized the PTY on this mount (Herdr App, `hc attach`, another device): it leads the grid, so passive events neither
   * follow layout nor fill the vacant terminal until the next user attention (herdr-core: control stays with the leader, or vacant once it leaves).
   */
  #yielded = false;
  /** Grids this client sent (take or resize) whose PTY size report has not arrived yet, oldest first: their reports are not foreign. */
  readonly #sent: TerminalGrid[] = [];
  /** Last PTY size core reported on this mount: the first report is the existing size, not someone resizing it. */
  #reported: TerminalGrid | undefined;
  /** Stage switched this pane to the foreground in place (`onPresented`) before React visibility caught up. */
  #presented = false;
  /** Displacement banner dismissal before taking control back. */
  readonly #banner: TakeoverBanner;
  /** User clicked it and is waiting for the first screen (SIGO-293): took control at pane size; ready once PTY catches up and redraw completes. */
  #preparing = false;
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
    this.#banner = new TakeoverBanner({
      viewport: ports.viewport,
      stage: ports.stage,
      setNotice: ports.setNotice,
      claim: (attention) => this.claim(attention),
      setAttending: (attention) => {
        this.#attending = attention;
      },
      attending: () => this.#attending,
    });
    this.#prep = new LocalVtPreparation({
      viewer: ports.viewer,
      signal: ports.signal,
      setError: ports.setError,
      setNotice: ports.setNotice,
      reportReady: ports.reportReady,
      mount: ports.mount,
      pty: ports.pty,
      laidOut: () => this.#laidOut,
      owner: () => this.#owner,
      taking: () => this.#takingId !== undefined,
      yielded: () => this.#yielded,
      setYielded: (yielded) => {
        this.#yielded = yielded;
      },
      presented: () => this.#presented,
      held: () => this.#held,
      ownsInput: () => this.ownsInput(),
      inputOnly: () => this.#ports.inputOnly === true,
      requested: () => this.#requested,
      preparing: () => this.#preparing,
      setPreparing: (preparing) => {
        this.#preparing = preparing;
      },
      sent: this.#sent,
      resize: (mount, target) => this.#resize(mount, target),
      take: (mount, target) => this.#take(mount, target),
      claim: (attention) => this.claim(attention),
    });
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
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([this.#ports.signal, stop.signal, timeout]);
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
    this.#requested = this.#ports.inputOnly ? target : undefined;
    this.#sent.push(target);
    this.#takingId = mount.take(target.cols, target.rows);
  }

  #resize(mount: LocalMount | undefined, target: TerminalGrid) {
    this.#requested = target;
    if (mount) this.#sent.push(target);
    if (this.#sent.length > SENT_LIMIT) this.#sent.shift();
    mount?.resize(target.cols, target.rows);
  }

  /** Keep the displayed frame while a replacement mount gets fresh output and ownership. */
  beginRecovery(): void {
    this.#ports.viewer.painted = false;
    this.#recovering = true;
    this.#ports.setRecoveryGated?.(true);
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
    this.#sent.length = 0;
    this.#reported = undefined;
    this.#yielded = false;
    this.#prep.reset();
  }

  dispose(): void {
    this.#banner.dispose();
    this.cancelRedraws();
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
    this.#prep.handleControl(event);
    if (event.takeId !== 0 && event.takeId === this.#takingId) this.#takeAnswered(event);
    if (event.owner !== "self") this.#inputOwnership = false;
    for (const listener of this.#controlListeners) listener(event);
    this.#ports.onOwnership?.(this.ownsInput());
    const { setNotice, viewer, reportViewers } = this.#ports;
    if (this.#owner === "self") {
      this.#held = true;
      this.#prep.setPresized(false);
      this.#banner.setBannered(false);
      setNotice(undefined);
      if (this.#laidOut) this.followLayout(this.#laidOut);
    } else if (this.#owner === "other") {
      setNotice({ holder: event.holder, banner: this.#held });
      this.#banner.setBannered(this.#held);
      this.#held = false;
      this.#prep.setPresized(false);
    }
    if (viewer.visible) reportViewers(event.viewers);
    // First control state arrived: fulfill any held attention claim per arbitration.
    if (firstControl && this.#attending) this.claim(this.#attending);
    this.#settleRecovery();
  }

  #takeAnswered(event: ControlEvent) {
    this.#takingId = undefined;
    if (this.#ports.inputOnly) this.#inputOwnership = event.take === "taken";
    if (event.take !== "conflict" && event.take !== "unavailable") return;
    this.#ports.setError("Another device just took control. Type again to take control back.");
    this.#prep.stopPreparing();
  }

  takeAborted(takeId: number): void {
    this.#prep.takeAborted(takeId);
    if (this.#takingId !== takeId) return;
    this.#takingId = undefined;
    this.#prep.stopPreparing();
    this.#settleRecovery();
  }

  /**
   * Stage switches scenes in place (SIGO-290): pane moving to foreground counts as gaining attention, taking control at layout grid
   * in the same click task (local screen reflows immediately without waiting for PTY). Returns true so caller lays out viewport and scrolls to latest.
   */
  presentedChanged(shown: boolean): boolean {
    this.#presented = shown;
    if (!shown) {
      this.#attending = undefined;
      return false;
    }
    this.#ports.mount()?.setVisible(true);
    this.#ports.viewer.terminal?.setVisible(true);
    // Presenting is passive: the focused pane claims through its keyboard focus, other panes only fill vacant terminals.
    this.claim("passive");
    return true;
  }

  /** Pane hidden: no longer in foreground, cancel any unfulfilled takeover. Caller claims passively on becoming visible after mounting stream. */
  hidden(): void {
    this.#presented = false;
    this.#attending = undefined;
  }

  /**
   * Layout engine reports pane grid (single canvas, every relayout): resize PTY immediately when this client holds control.
   * Background tab terminals skip per-relayout updates and are presized by the stage after geometry settles; terminals held by others wait for attention.
   */
  followLayout(next: TerminalGrid): void {
    const first = this.#laidOut === undefined;
    this.#laidOut = next;
    if (first && this.#preparing) this.prepare();
    if (this.#attending) this.claim(this.#attending);
    if (!this.ownsInput()) return;
    // A pending resize request may still be ahead of the reported PTY grid: only skip when nothing is in flight,
    // otherwise the stale report would suppress restoring the layout size right after a fast resize back.
    if (sameGrid(this.#ports.pty(), next) && this.#requested === undefined) {
      this.#yielded = false;
      return;
    }
    // Another core viewer leads the grid: pad at their size until the user attends this pane again.
    if (this.#yielded) return;
    if (sameGrid(this.#requested, next)) return;
    this.#resize(this.#ports.mount(), next);
  }

  /** Presize a background terminal after geometry settles (SIGO-299). */
  presize(target: TerminalGrid): Promise<void> | undefined {
    return this.#prep.presize(target);
  }

  /** Click fallback before switching (SIGO-299). */
  prepareRedraw(signal: AbortSignal, focused = false): Promise<void> | undefined {
    return this.#prep.prepareRedraw(signal, focused);
  }

  /** Channel worker learned whether the program redraws on SIGWINCH (SIGO-296). */
  programRedraws(redraws: boolean): void {
    this.#prep.programRedraws(redraws);
  }

  /**
   * Claim the grid at this pane's size (ADR-0016) without waiting for ack. Requires the pane to be shown, the page to have attention,
   * and the screen to be painted; a claim that arrives earlier is held and fulfilled once ready. See {@link Attention} for what each
   * kind may do.
   */
  claim(requested: Attention): void {
    const container = this.#ports.viewport();
    const view = this.#ports.viewer.terminal;
    const width = view?.cellSize.width;
    const decision = claimDecision({
      inputOnly: this.#ports.inputOnly === true,
      attending: this.#attending,
      requested,
      shown: this.#shown(),
      pageHasAttention: hasAttention(),
      taking: this.#takingId !== undefined,
      controlled: this.#controlled,
      recovering: this.#recovering,
      owner: this.#owner,
      pendingBanner: this.#banner.pending,
      bannered: this.#banner.bannered,
      viewportReady: !!container && !!view && !!width && container.clientWidth >= 16 + 4 * width,
    });
    switch (decision.kind) {
      case "ignore":
        this.#settleRecovery();
        return;
      case "clear":
        this.#attending = undefined;
        this.#settleRecovery();
        return;
      case "wait":
        return;
      case "hold":
        this.#hold(decision.attention);
        return;
      case "drop-banner":
        this.#banner.drop();
        return;
      case "claim":
        if (container && view) {
          this.#attending = undefined;
          this.#claimGrid(decision.attention, this.#laidOut ?? preferredGrid(container, view));
        }
        this.#settleRecovery();
    }
  }

  #hold(attention: Attention) {
    this.#attending = this.#attending === "user" || attention === "user" ? "user" : "passive";
  }

  #claimGrid(attention: Attention, target: TerminalGrid) {
    const mount = this.#ports.mount();
    if (!mount) return;
    switch (
      gridClaimAction({
        owner: this.#owner,
        attention,
        yielded: this.#yielded,
        target,
        pty: this.#ports.pty(),
        requested: this.#requested,
      })
    ) {
      case "resize":
        // The core hands the grid to the viewer that resized last: user attention re-sends even at the same size to win it back.
        if (attention === "user") this.#yielded = false;
        this.#resize(mount, target);
        return;
      case "take":
        if (attention === "user") this.#yielded = false;
        this.#take(mount, target);
        return;
      case "none":
        return;
    }
  }

  /** Pane resized (ResizeObserver): only a held attention claim acts here. */
  resized(): void {
    if (this.#attending) this.claim(this.#attending);
  }

  /**
   * PTY size reported by core. A change this client neither sent nor laid out came from another viewer: yield the grid to them until the
   * next user attention. The first report on a mount is the existing size, not a change.
   */
  ptySized(grid: TerminalGrid): void {
    // Reports arrive in send order: drop everything up to the first matching sent grid.
    const ours = this.#sent.findIndex((sent) => sameGrid(sent, grid));
    if (ours >= 0) this.#sent.splice(0, ours + 1);
    const previous = this.#reported;
    this.#reported = grid;
    if (!previous || sameGrid(previous, grid)) return;
    if (sameGrid(grid, this.#laidOut)) {
      this.#yielded = false;
      return;
    }
    if (ours >= 0 || this.#takingId !== undefined) return;
    this.#yielded = true;
  }

  /** Take control before sending input when lacking ownership (single takeover + RESIZE record); later input and images queue behind the ack in the channel worker. */
  inputGrid(): TerminalGrid | undefined {
    return this.#target();
  }

  takeForInput(): number | undefined {
    const mount = this.#ports.mount();
    if (!mount) return undefined;
    if (this.ownsInput()) {
      // Typing is user attention: take the grid back from another core viewer before the bytes land.
      if (this.#yielded) this.claim("user");
      return undefined;
    }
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

  /** Whether the program redrawn on SIGWINCH (learned from the channel worker). */
  canRedraw(): boolean {
    return this.#prep.canRedraw();
  }

  /** Temporarily shrink and restore the PTY so the program redraws the full screen. */
  redraw(): boolean {
    return this.#prep.redraw();
  }

  /** Cancel pending redraw waits when the stream detaches or a takeover fails. */
  cancelRedraws(): void {
    this.#prep.cancelRedraws();
  }
}

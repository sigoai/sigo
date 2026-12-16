import type { TerminalGrid } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { TakeoverNotice, ViewerConnection } from "../terminal-session-types.ts";
import type { LocalMount, LocalMountEvent } from "./local-channel.ts";
import { presizeDecision, redrawDecision, sameGrid } from "./local-vt-attention-decisions.ts";
import type { Attention } from "./local-vt-attention-types.ts";

// Presize and redraw preparation for local terminal Tab switches (SIGO-296/299): background terminals are
// presized after geometry settles, and a click waits for the program to redraw at the new size.

const REDRAW_RESTORE_MS = 100;
/** Cap on sent grids awaiting a PTY size report (a report can be skipped when the size did not change). */
export const SENT_LIMIT = 32;

type ControlEvent = Extract<LocalMountEvent, { t: "control" }>;

export interface PreparationPorts {
  readonly viewer: ViewerConnection;
  readonly signal: AbortSignal;
  readonly setError: Dispatch<SetStateAction<string>>;
  readonly reportReady: () => void;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly mount: () => LocalMount | undefined;
  readonly pty: () => TerminalGrid | undefined;
  readonly laidOut: () => TerminalGrid | undefined;
  readonly owner: () => "none" | "self" | "other";
  readonly taking: () => boolean;
  readonly yielded: () => boolean;
  setYielded: (yielded: boolean) => void;
  readonly presented: () => boolean;
  readonly held: () => boolean;
  readonly ownsInput: () => boolean;
  readonly inputOnly: () => boolean;
  readonly requested: () => TerminalGrid | undefined;
  readonly preparing: () => boolean;
  setPreparing: (preparing: boolean) => void;
  readonly sent: TerminalGrid[];
  readonly resize: (mount: LocalMount | undefined, target: TerminalGrid) => void;
  readonly take: (mount: LocalMount, target: TerminalGrid) => void;
  readonly claim: (attention: Attention) => void;
}

export class LocalVtPreparation {
  readonly #ports: PreparationPorts;
  /** Pending presize awaiting ack (background mount takeover, SIGO-299). */
  #presizeId: number | undefined;
  #settlePresize: (() => void) | undefined;
  /** Presize acquired a suspended lease for this client: resize directly on later geometry changes (Host daemon only honors our suspended lease). */
  #presized = false;
  /** Click fallback: waiting for program redraw at new size (`redrawn` from channel worker). */
  readonly #redraws = new Set<() => void>();
  /** Whether the program redraws on SIGWINCH (learned by the channel worker from whether output follows size changes, SIGO-296); undefined while unknown. */
  #programRedraws: boolean | undefined;

  constructor(ports: PreparationPorts) {
    this.#ports = ports;
  }

  get presizeId(): number | undefined {
    return this.#presizeId;
  }

  get presizing(): boolean {
    return this.#presizeId !== undefined;
  }

  get presized(): boolean {
    return this.#presized;
  }

  setPresized(presized: boolean): void {
    this.#presized = presized;
  }

  /** Presize ack or take receipt; returns whether this control record answered our presize. */
  handleControl(event: ControlEvent): boolean {
    if (event.takeId === 0 || event.takeId !== this.#presizeId) return false;
    this.#presizeId = undefined;
    this.#settlePresize?.();
    if (event.take === "taken") this.#presized = true;
    // Presize failed (another device holds control): size will not catch up, stop waiting in click fallback.
    else if (!this.#ports.taking()) this.cancelRedraws();
    // Became visible while waiting for ack: fill the terminal if it is still vacant at this size.
    if (this.#ports.viewer.visible || this.#ports.presented()) this.#ports.claim("passive");
    return true;
  }

  takeAborted(takeId: number): void {
    if (this.#presizeId !== takeId) return;
    this.#presizeId = undefined;
    this.#settlePresize?.();
    if (!this.#ports.taking()) this.cancelRedraws();
  }

  stopPreparing(): void {
    this.cancelRedraws();
    if (!this.#ports.preparing()) return;
    this.#ports.setPreparing(false);
    this.#ports.reportReady();
  }

  /** Clear pending preparation on stream detach. */
  reset(): void {
    this.#presizeId = undefined;
    this.#programRedraws = undefined;
    this.#settlePresize?.();
    this.cancelRedraws();
  }

  /** Whether this client already holds a suspended lease from an earlier presize. */
  heldLease(): boolean {
    return this.#presized;
  }

  /**
   * Presize a background terminal's PTY after geometry settles (SIGO-299): if previously held by us (suspended lease), resize directly;
   * if unheld, send a background mount takeover. Foreground panes take control on attention; terminals held by other devices are left alone;
   * skip if PTY already matches. Returns a Promise when waiting for an ack.
   */
  presize(target: TerminalGrid): Promise<void> | undefined {
    const mount = this.#ports.mount();
    const decision = presizeDecision({
      inputOnly: this.#ports.inputOnly(),
      hasMount: mount !== undefined,
      visible: this.#ports.viewer.visible,
      presented: this.#ports.presented(),
      taking: this.#ports.taking(),
      presizing: this.presizing,
      owner: this.#ports.owner(),
      ptyMatches: sameGrid(this.#ports.pty(), target),
      held: this.#ports.held(),
      presized: this.#presized,
    });
    if (decision === "none" || !mount) return undefined;
    if (decision === "capture") {
      mount.capture();
      return undefined;
    }
    if (decision === "resize") {
      this.#ports.resize(mount, target);
      return undefined;
    }
    this.#ports.sent.push(target);
    if (this.#ports.sent.length > SENT_LIMIT) this.#ports.sent.shift();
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
  prepareRedraw(signal: AbortSignal, focused = false): Promise<void> | undefined {
    const mount = this.#ports.mount();
    const target = this.#ports.laidOut();
    if (!mount || !target) return undefined;
    const decision = redrawDecision({
      inputOnly: this.#ports.inputOnly(),
      hasMount: true,
      hasTerminal: this.#ports.viewer.terminal !== undefined,
      programRedraws: this.#programRedraws,
      ptyMatches: sameGrid(this.#ports.pty(), target),
      presizing: this.presizing,
      owner: this.#ports.owner(),
      yielded: this.#ports.yielded(),
      focused,
      taking: this.#ports.taking(),
    });
    if (decision === "none") return undefined;
    if (decision === "claim-on-switch") this.#claimOnSwitch(mount, target, signal);
    else if (decision === "presize") void this.presize(target);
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

  #claimOnSwitch(mount: LocalMount, target: TerminalGrid, signal: AbortSignal) {
    mount.setVisible(true);
    if (this.#ports.owner() === "self") {
      this.#ports.setYielded(false);
      this.#ports.resize(mount, target);
    } else this.#ports.take(mount, target);
    signal.addEventListener(
      "abort",
      () => {
        // User clicked elsewhere before switching in: retract visibility so the lease suspends.
        if (
          !this.#ports.viewer.visible &&
          !this.#ports.presented() &&
          this.#ports.mount() === mount
        )
          mount.setVisible(false);
      },
      { once: true },
    );
  }

  /** Channel worker learned whether the program redraws on SIGWINCH (SIGO-296). */
  programRedraws(redraws: boolean): void {
    this.#programRedraws = redraws;
  }

  cancelRedraws(): void {
    for (const settle of this.#redraws) settle();
    this.#redraws.clear();
  }

  canRedraw(): boolean {
    return this.#ports.viewer.visible && this.#ports.ownsInput() && !!this.#ports.pty();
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
    this.#ports.resize(mount, shrunk);
    setTimeout(() => {
      // Skip restore if target grid changed (already sent new size) or connection ended while waiting.
      const now = this.#ports.mount();
      if (this.#ports.signal.aborted || this.#ports.requested() !== shrunk || !now) return;
      this.#ports.resize(now, current);
    }, REDRAW_RESTORE_MS);
    return true;
  }
}

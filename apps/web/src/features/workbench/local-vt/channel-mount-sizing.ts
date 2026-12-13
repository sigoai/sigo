import type { TerminalGrid } from "@sigo/terminals/contract";

import type { FromChannel } from "./channel-protocol.ts";

const same = (a: TerminalGrid | undefined, b: TerminalGrid | undefined) =>
  !!a && !!b && a.cols === b.cols && a.rows === b.rows;

interface SizingPorts {
  readonly mountId: number;
  mountEngine(grid: TerminalGrid): void;
  resizeEngine(grid: TerminalGrid): void;
  post(message: FromChannel): void;
}

// Engine grid ownership for one ChannelMount (ADR-0016 "local-first size"): local-first size wins until the
// PTY catches up, and every change is reported to the main thread so the view follows.

export class MountSizing {
  readonly #ports: SizingPorts;
  /** PTY size reported by core. */
  #pty: TerminalGrid | undefined;
  /** Local-first size: take or resize sent, PTY has not caught up yet. */
  #local: TerminalGrid | undefined;
  /** Current local engine grid (undefined before mounting). */
  #drawn: TerminalGrid | undefined;
  /** A layout size (take or Presize resize) was applied: the engine grid is the one the pane draws. */
  #sized = false;

  constructor(ports: SizingPorts) {
    this.#ports = ports;
  }

  get engineMounted(): boolean {
    return this.#drawn !== undefined;
  }

  get sized(): boolean {
    return this.#sized;
  }

  get drawn(): TerminalGrid | undefined {
    return this.#drawn;
  }

  /** Mark that the pane's layout size now drives the engine. */
  markSized() {
    this.#sized = true;
  }

  /** PTY size reported by core. */
  size(cols: number, rows: number) {
    this.#pty = { cols, rows };
    if (same(this.#local, this.#pty)) this.#local = undefined;
    this.#apply();
    this.#ports.post({ t: "size", mountId: this.#ports.mountId, cols, rows });
  }

  /** Take control + RESIZE reflowed locally to the target size. */
  takeTarget(grid: TerminalGrid) {
    this.#local = same(grid, this.#pty) ? undefined : grid;
    this.#sized = true;
    this.#apply();
  }

  /** Local-first resize while holding control. */
  resizeTarget(grid: TerminalGrid) {
    this.#local = same(grid, this.#pty) ? undefined : grid;
    this.#sized = true;
    this.#apply();
  }

  clearLocal() {
    this.#local = undefined;
  }

  /** Stream restart: the next size allocates a fresh screen. */
  resetScreen() {
    this.#drawn = undefined;
    this.#pty = undefined;
  }

  /** Re-apply the current target (for example after a rejected take). */
  refresh() {
    this.#apply();
  }

  /** Engine grid = local-first size, otherwise PTY size; update engine and notify main thread on change (view follows). */
  #apply() {
    if (!this.#pty) return;
    const target = this.#local ?? this.#pty;
    if (same(target, this.#drawn)) return;
    if (this.#drawn) this.#ports.resizeEngine(target);
    else this.#ports.mountEngine(target);
    this.#drawn = target;
    this.#ports.post({ t: "grid", mountId: this.#ports.mountId, ...target });
  }
}

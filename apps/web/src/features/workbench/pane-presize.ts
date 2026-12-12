// Presizes local terminals (SIGO-299, ADR-0016 2026-12-03 revision), aligned with herdr-app's `fit_hidden_tabs`:
// - Every layout pass reports each pane's grid to PresizePlanner; once grids stay unchanged for ~1 s
//   (window geometry settled), background terminal PTY sizes are presized to match layout so programs
//   redraw off-screen and display cleanly on first open. Unchanged sizes are not resent, and sizes
//   later reclaimed by another client (herdr-app) are not chased until the user clicks to open, so
//   clients never tug-of-war.
// - Prioritizes current tab, then current Space, then the rest in concurrent batches (Host daemon queues
//   per mount, SIGO-298).
// - awaitTabRedraw is the click fallback: terminals whose size still differs hold the previous frame
//   while waiting for the program to redraw at the new size (local-vt/redraw-wait.ts) before
//   presenting, capped at 150 ms.
// React-free; timers are injected via ports for fake-timer unit tests.
import type { TerminalGrid } from "@sigo/terminals/contract";

import type { WorkbenchStores } from "./workbench-stores.tsx";

/** How long window geometry must stay settled before presizing. */
export const PRESIZE_SETTLE_MS = 1000;
/** Number of terminals presized concurrently per batch. */
export const PRESIZE_BATCH = 8;
/** Click fallback wait cap: switch anyway on timeout (local reflow). */
export const REDRAW_WAIT_MS = 150;

type Schedule = (ms: number, run: () => void) => () => void;
/** Schedules a presize for one terminal; if it returns a Promise, the next batch waits for it to settle. */
export type PresizeRun = (grid: TerminalGrid) => Promise<void> | undefined;

export interface PresizePlannerPorts<K> {
  readonly schedule: Schedule;
  /** Priority order: 0 current tab, 1 current Space, 2 others. */
  rank(key: K): number;
  readonly batch?: number;
  readonly settleMs?: number;
}

const same = (a: TerminalGrid | undefined, b: TerminalGrid) =>
  !!a && a.cols === b.cols && a.rows === b.rows;

/** Schedules presizes by pane key `K` (stage uses the pane registration object itself as key). */
export class PresizePlanner<K> {
  readonly #ports: PresizePlannerPorts<K>;
  /** Panes whose grid changed and has not yet been presized. */
  readonly #pending = new Map<K, { grid: TerminalGrid; run: PresizeRun }>();
  /** Last size presized for each pane. */
  readonly #dispatched = new Map<K, TerminalGrid>();
  #cancel: (() => void) | undefined;
  /** Incremented on every geometry change: an in-flight flush stops if it sees the generation changed. */
  #generation = 0;
  /** Whether the workbench is visible: when hidden (mounted underneath a single-terminal view), its layout is not active on this device and is not presized. */
  #active = true;

  constructor(ports: PresizePlannerPorts<K>) {
    this.#ports = ports;
  }

  /** Reports a pane's grid from the layout engine (called on every layout pass). */
  note(key: K, grid: TerminalGrid, run: PresizeRun): void {
    if (!this.#active) return;
    if (same(this.#dispatched.get(key), grid)) {
      this.#pending.delete(key);
      return;
    }
    const pending = this.#pending.get(key);
    if (same(pending?.grid, grid)) {
      if (pending) pending.run = run;
      return;
    }
    this.#pending.set(key, { grid, run });
    this.#generation += 1;
    this.#cancel?.();
    this.#cancel = this.#ports.schedule(this.#ports.settleMs ?? PRESIZE_SETTLE_MS, () => {
      this.#cancel = undefined;
      void this.#flush();
    });
  }

  /** Unregisters a pane: cancels pending presizes and drops its remembered size. */
  forget(key: K): void {
    this.#pending.delete(key);
    this.#dispatched.delete(key);
  }

  /** Shows or hides the workbench. Cancels unsent presizes when hidden; the next layout pass re-reports grids when shown. */
  setActive(active: boolean): void {
    if (this.#active === active) return;
    this.#active = active;
    if (!active) this.dispose();
  }

  dispose(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#pending.clear();
    this.#generation += 1;
  }

  async #flush() {
    const generation = this.#generation;
    const order = [...this.#pending.keys()].sort(
      (a, b) => this.#ports.rank(a) - this.#ports.rank(b),
    );
    const size = this.#ports.batch ?? PRESIZE_BATCH;
    for (let start = 0; start < order.length; start += size) {
      const runs: Promise<void>[] = [];
      for (const key of order.slice(start, start + size)) {
        const entry = this.#pending.get(key);
        if (!entry) continue;
        this.#pending.delete(key);
        this.#dispatched.set(key, entry.grid);
        const result = entry.run(entry.grid);
        if (result) runs.push(result);
      }
      if (runs.length) await Promise.allSettled(runs);
      if (generation !== this.#generation) return;
    }
  }
}

/**
 * Decides whether switching to a tab should wait (click fallback, SIGO-299): returns false when
 * `prepare` returns undefined (all sizes already match) to switch on the same frame; otherwise holds
 * the previous frame until the program finishes redrawing or the 150 ms cap expires, then calls
 * `present` (which switches synchronously) and returns true. Clicking again cancels the previous wait.
 */
export function awaitTabRedraw(
  stores: WorkbenchStores,
  prepare: (signal: AbortSignal) => Promise<void> | undefined,
  present: () => void,
): boolean {
  const { attachments } = stores;
  attachments.redraw?.abort();
  attachments.redraw = undefined;
  const controller = new AbortController();
  const wait = prepare(controller.signal);
  if (!wait) return false;
  attachments.redraw = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REDRAW_WAIT_MS);
  });
  controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  void Promise.race([wait, expired]).then(() => {
    clearTimeout(timer);
    if (attachments.redraw !== controller || controller.signal.aborted) return;
    attachments.redraw = undefined;
    present();
    // Cancel any remaining waits after switching (when the cap expired before the program finished redrawing).
    controller.abort();
  });
  return true;
}

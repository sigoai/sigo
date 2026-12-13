import {
  findReading,
  reflowFragment,
  reflowReading,
  type HistoryReading,
  type HistoryRows,
} from "./terminal-viewport-history.ts";

// Reading-position tracker for `TerminalViewport`: remembers the history line being read while reviewing so
// a width reflow can put it back on the same viewport row, and records it again once the new page arrives.

export interface ReadingPorts {
  readonly viewport: HTMLElement;
  readonly historyRows: Pick<
    HistoryRows,
    "scrollbackText" | "findCachedHistoryRow" | "sequenceOfRow"
  >;
  readonly following: () => boolean;
  readonly cols: () => number;
  readonly rows: () => number;
  readonly history: () => number;
  readonly lineHeight: () => number;
  /** Scroll position currently being read (viewport row offset in history text). */
  readonly readingTop: () => number;
  /** Record a pending history anchor and lay out at the new width. */
  readonly restore: (anchor: { sequence: number; fraction: number }) => void;
}

export class ReadingTracker {
  readonly #ports: ReadingPorts;
  #reading: HistoryReading | undefined;

  constructor(ports: ReadingPorts) {
    this.#ports = ports;
  }

  /** Record visible history text before reflow. Restores the text to its original viewport row once the new page arrives and uniquely matches. */
  rememberReflow(cols: number): (() => boolean) | undefined {
    const reading = reflowReading({
      following: this.#ports.following(),
      cols,
      reading: this.#reading,
      terminalCols: this.#ports.cols(),
    });
    if (!reading) return;
    const { index, top } = reading;
    const first = Math.floor(top);
    const fragment = reflowFragment(reading, cols);
    return () => {
      if (
        this.#ports.following() ||
        Math.abs(this.#ports.readingTop() / this.#ports.lineHeight() - top) > 1
      )
        return true;
      const matched = this.#ports.historyRows.findCachedHistoryRow(fragment);
      if (matched === undefined) return false;
      const row = Math.max(0, matched - index);
      this.#ports.restore({
        sequence: this.#ports.historyRows.sequenceOfRow(row),
        fraction: top - first,
      });
      return true;
    };
  }

  /** Record the first non-empty history line in the viewport while reviewing so reflow can restore it. */
  remember(): void {
    const { viewport } = this.#ports;
    if (this.#ports.following()) {
      this.#reading = undefined;
      return;
    }
    const found = findReading({
      scrollTop: viewport.scrollTop,
      line: this.#ports.lineHeight(),
      rows: this.#ports.rows(),
      clientHeight: viewport.clientHeight,
      history: this.#ports.history(),
      cols: this.#ports.cols(),
      scrollbackText: (offset) => this.#ports.historyRows.scrollbackText(offset),
    });
    if (found) {
      this.#reading = found;
      return;
    }
    // History page for this screen has not arrived yet: keep the previous record (still valid at the same width).
    if (this.#reading && this.#reading.cols !== this.#ports.cols()) this.#reading = undefined;
  }

  /** Local screen caught up by one frame (including history page arrival): record reading position if still unrecorded while reviewing. */
  synced(): void {
    if (!this.#ports.following() && this.#reading?.cols !== this.#ports.cols()) this.remember();
  }
}

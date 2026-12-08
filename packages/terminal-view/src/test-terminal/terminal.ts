// Local test terminal (`@sigo/terminal-view/testing`): same-thread wasm libghostty-vt (@sigo/terminal-vt VtTerminal)
// parses VT text written by tests, captures and publishes each write to the screen SAB (ScreenWriter), view reads {@link VtScreenModel}, and renderer attaches to the same
// SAB. Uses the same format as the workbench local presentation path (ADR-0028), just without a parser worker.
import { ScreenWriter } from "@sigo/terminal-vt/screen";
import type { VtRuntime, VtTerminal } from "@sigo/terminal-vt/vt";

import type { TerminalSearchOutcome } from "../view-api.ts";
import { VtScreenModel } from "./model.ts";

/** SAB capacity: test grids fit within this; replaced with a larger buffer when exceeded. */
const MIN_CAPACITY = { cols: 256, rows: 128 } as const;

const encoder = new TextEncoder();

export class VtTestTerminal {
  readonly #terminal: VtTerminal;
  #writer: ScreenWriter;
  readonly model: VtScreenModel;
  /** Notified when the screen swaps to a new SAB (renderer re-runs attachScreen). */
  onReplace: ((buffer: SharedArrayBuffer) => void) | undefined;

  constructor(runtime: VtRuntime, cols: number, rows: number) {
    this.#terminal = runtime.createTerminal(cols, rows);
    this.#writer = new ScreenWriter(
      Math.max(cols, MIN_CAPACITY.cols),
      Math.max(rows, MIN_CAPACITY.rows),
    );
    this.#publish(true);
    this.model = new VtScreenModel(this.#writer.buffer, (start, count) =>
      this.#terminal.history(start, count),
    );
  }

  /** Screen SAB (passed to renderer's attachScreen). */
  get buffer(): SharedArrayBuffer {
    return this.#writer.buffer;
  }

  /** Capture screen and publish to SAB (capture must run before reading history: both share terminal dirty flags). */
  #publish(full: boolean) {
    const frame = this.#terminal.capture(full);
    this.#terminal.takeEvents();
    if (!this.#writer.fits(frame.cols, frame.rows)) {
      this.#writer = new ScreenWriter(
        Math.max(frame.cols, this.#writer.capCols),
        Math.max(frame.rows, this.#writer.capRows),
      );
      this.#writer.publish(this.#terminal.capture(true), this.#terminal.title);
      this.model.replace(this.#writer.buffer);
      this.onReplace?.(this.#writer.buffer);
      return;
    }
    this.#writer.publish(frame, this.#terminal.title);
  }

  /** Write VT output and publish; model syncs immediately (view still needs refresh). */
  write(text: string | Uint8Array): void {
    this.#terminal.write(typeof text === "string" ? encoder.encode(text) : text);
    this.#publish(false);
    this.model.sync();
  }

  /** Resize like PTY resize, then publish full screen. */
  resize(cols: number, rows: number): void {
    this.#terminal.resize(cols, rows);
    this.#publish(true);
    this.model.sync();
  }

  /** Scrollback search (libghostty-vt search): coordinates use view row numbers (history 0.. followed by screen rows). */
  search(query: string, caseSensitive = false): TerminalSearchOutcome {
    const found = this.#terminal.search(query, { caseSensitive });
    return {
      total: found.total,
      matches: found.matches.map(({ start, end }) => ({
        start: { row: start.y, col: start.x },
        end: { row: end.y, col: end.x },
        rectangle: false,
      })),
    };
  }

  free(): void {
    this.#terminal.free();
  }
}

// Main-thread cache for local scrollback history (ADR-0028, SIGO-287): history is not in the screen SAB and is requested by page from the parse worker;
// the view renders blank lines until arrival, then redraws the full screen (same "blank-then-fill" pattern as the original Host mirror).
//
// Line numbers: 0 is the oldest line, matching the engine's `history(start)` and search coordinates. New output only appends at the end so cached line numbers stay valid;
// when history shrinks (screen clear, reflow), invalidate everything. Once history reaches the engine cap, oldest lines are trimmed and line numbers shift forward;
// since the shift amount cannot be inferred from line count, mark cache stale: render old content as usual and re-fetch accessed pages (aligning next frame without blank flash).
import {
  CELL_WORDS,
  decodeExtras,
  EXTRA_WORDS,
  rowText,
  type RowExtras,
} from "@sigo/terminal-vt/layout";

/** Lines per page. */
export const HISTORY_PAGE_LINES = 128;
/** Max pages kept in cache (LRU order). */
const MAX_PAGES = 120;

/** One history line: cells (cols x 4 u32 words) and decoded row extras. */
export interface HistoryLine {
  readonly cols: number;
  readonly cells: Uint32Array;
  readonly extras: RowExtras;
}

/** One page read back from parse worker (subset of `LocalHistory`). */
export interface HistoryPage {
  readonly start: number;
  readonly rows: number;
  readonly cols: number;
  readonly cells: Uint32Array;
  readonly extras: Uint32Array;
  readonly scrollback: number;
  readonly held: boolean;
}

interface CachedPage {
  readonly lines: readonly HistoryLine[];
  /** Cache generation when this page was read; stale if below current generation (still readable, re-fetched on access). */
  readonly generation: number;
}

export interface HistoryCacheOptions {
  /** Fetch `[start, start + count)` from the parse worker. */
  readonly fetch: (start: number, count: number) => Promise<HistoryPage>;
  /** A page arrived (view should redraw full screen). */
  readonly arrived: () => void;
  /** Line count at which oldest lines may start being trimmed. */
  readonly trimFrom: number;
}

export class HistoryCache {
  readonly #options: HistoryCacheOptions;
  /** First line index -> page; Map order tracks LRU order. */
  readonly #pages = new Map<number, CachedPage>();
  /** First line indices of in-flight page requests. */
  readonly #requested = new Set<number>();
  #length = 0;
  #cols = 0;
  /** Incremented on full invalidation: discard replies from earlier requests. */
  #epoch = 0;
  /** Incremented on staleness: re-fetch cached pages on access. */
  #generation = 0;

  constructor(options: HistoryCacheOptions) {
    this.#options = options;
  }

  get length(): number {
    return this.#length;
  }

  /**
   * Track SAB history line count and column count for this frame (called when frame changes). `changed` true means new output arrived this frame:
   * once history reaches the line or byte cap (`trimmed`), new output shifts line numbers, so mark cached pages stale.
   */
  observe(length: number, cols: number, changed: boolean, trimmed = false): void {
    if (cols !== this.#cols || length < this.#length) this.clear();
    else if (changed && (length >= this.#options.trimFrom || trimmed) && this.#pages.size > 0)
      this.#generation += 1;
    this.#cols = cols;
    this.#length = length;
  }

  /** Full invalidation (screen buffer switched, reflow, screen clear). */
  clear(): void {
    this.#pages.clear();
    this.#requested.clear();
    this.#epoch += 1;
  }

  /** Line at `index` (0 is oldest); undefined when uncached and triggers a page fetch. Stale pages return normally and re-fetch. */
  line(index: number): HistoryLine | undefined {
    if (index < 0 || index >= this.#length) return undefined;
    const first = index - (index % HISTORY_PAGE_LINES);
    const page = this.#pages.get(first);
    if (page) {
      this.#pages.delete(first);
      this.#pages.set(first, page);
      const line = page.lines[index - first];
      // New output can extend a cached partial page without shifting its existing lines.
      if (!line || page.generation < this.#generation) this.#request(first);
      return line;
    }
    this.#request(first);
    return undefined;
  }

  /** Text of line `index` (trimmed trailing whitespace); undefined when uncached and triggers a fetch. */
  text(index: number): string | undefined {
    const line = this.line(index);
    return line && rowText(line.cells, line.cols, line.extras);
  }

  /** Find the unique line containing `fragment` among cached lines only, without fetching. */
  findCached(fragment: string): number | undefined {
    if (!fragment.trim()) return undefined;
    let found: number | undefined;
    for (const [first, page] of this.#pages)
      for (const [offset, line] of page.lines.entries()) {
        if (!rowText(line.cells, line.cols, line.extras).includes(fragment)) continue;
        if (found !== undefined) return undefined;
        found = first + offset;
      }
    return found;
  }

  #request(first: number): void {
    if (this.#requested.has(first)) return;
    this.#requested.add(first);
    const epoch = this.#epoch;
    const generation = this.#generation;
    const count = Math.min(HISTORY_PAGE_LINES, this.#length - first);
    this.#options.fetch(first, count).then(
      (page) => {
        if (epoch !== this.#epoch) return;
        this.#requested.delete(first);
        // When sync-output holds publishing, line numbers read do not match the visible screen: drop and re-fetch on next access.
        if (page.held || page.cols !== this.#cols) return;
        this.#store(first, page, generation);
        this.#options.arrived();
      },
      () => {
        if (epoch === this.#epoch) this.#requested.delete(first);
      },
    );
  }

  #store(first: number, page: HistoryPage, generation: number): void {
    const lines: HistoryLine[] = [];
    const rowWords = page.cols * CELL_WORDS;
    for (let row = 0; row < page.rows; row += 1)
      lines.push({
        cols: page.cols,
        cells: page.cells.subarray(row * rowWords, (row + 1) * rowWords),
        extras: decodeExtras(page.extras, row * EXTRA_WORDS),
      });
    this.#pages.delete(first);
    this.#pages.set(first, { lines, generation });
    for (const key of this.#pages.keys()) {
      if (this.#pages.size <= MAX_PAGES) break;
      this.#pages.delete(key);
    }
  }
}

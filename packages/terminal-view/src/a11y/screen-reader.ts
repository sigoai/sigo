// Terminal screen-reader layer (SIGO-188): rendering lives inside canvas / Worker, invisible to screen readers.
// This mounts a visually hidden DOM mirror inside the view root: a visible line list (for line-by-line screen-reader navigation) and an aria-live region (for incremental output announcements).
//
// Updates stay off the rendering hot path: the view calls invalidate() only on content, scroll, or resize changes; this layer throttles via a timer (SYNC_MS), reads text once,
// and updates only changed lines. Announcements coalesce after QUIET_MS of silence or at most MAX_WAIT_MS, summarizing floods as line count plus the last line.
// Hidden views neither sync nor announce; on re-show or resize, the baseline is rebuilt silently instead of reading the whole screen as new output.
import type { TerminalModel } from "../model.ts";
import { newOutput, screenLines, viewportLines } from "./screen-text.ts";

/** Delay after content changes before syncing the DOM mirror (throttle window). */
export const SYNC_MS = 100;
/** Silence period after new output stops before announcing. */
const QUIET_MS = 150;
/** Maximum wait during continuous output before forcing an announcement. */
const MAX_WAIT_MS = 1000;
/** Maximum lines and characters to read verbatim in one announcement; beyond this, fall back to a summary. */
const MAX_LINES = 10;
const MAX_CHARS = 500;
/** Maximum characters of the "last line" included in a summary announcement. */
const MAX_LAST_CHARS = 200;
/** Number of recent entries kept in the live region (removing old entries does not re-announce because aria-relevant is additions-only). */
const KEEP_ANNOUNCEMENTS = 3;
/** How long and how many characters of typed user input are retained for echo stripping. */
const TYPED_TTL_MS = 2000;
const TYPED_MAX = 256;

export interface ScreenReaderSource {
  terminal(): TerminalModel;
  cols(): number;
  rows(): number;
  offset(): number;
}

const VISUALLY_HIDDEN: Partial<CSSStyleDeclaration> = {
  position: "absolute",
  left: "0",
  top: "0",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  pointerEvents: "none",
};

/** Keep only printable characters; inputs with control characters (arrow keys, Ctrl combos, bracketed paste) do not echo verbatim, so return empty string. */
function printable(data: string): string {
  // oxlint-disable-next-line no-control-regex -- intentionally matching control characters
  return /[\u0000-\u001f\u007f]/u.test(data) ? "" : data;
}

function commonPrefix(a: string, b: string): number {
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index++;
  return index;
}

export class ScreenReaderLayer {
  readonly #source: ScreenReaderSource;
  readonly #root: HTMLDivElement;
  readonly #list: HTMLDivElement;
  readonly #live: HTMLDivElement;
  #rowTexts: string[] = [];
  /** Screen text and scrollback length from last sync; null = next sync builds baseline silently without announcing. */
  #baseline: { lines: string[]; scrollback: number } | null = null;
  #needsSnapshot = false;
  #visible = true;
  #syncTimer: ReturnType<typeof setTimeout> | undefined;
  #announceTimer: ReturnType<typeof setTimeout> | undefined;
  #pendingSince = 0;
  #pendingChunks: string[] = [];
  #pendingLines = 0;
  #typed = "";
  #typedAt = 0;

  constructor(parent: HTMLElement, source: ScreenReaderSource) {
    this.#source = source;
    this.#root = document.createElement("div");
    this.#root.dataset["terminalScreenReader"] = "";
    Object.assign(this.#root.style, VISUALLY_HIDDEN);
    this.#list = document.createElement("div");
    this.#list.setAttribute("role", "list");
    this.#list.setAttribute("aria-label", "Terminal output");
    this.#live = document.createElement("div");
    this.#live.setAttribute("aria-live", "polite");
    this.#live.setAttribute("aria-atomic", "false");
    this.#live.setAttribute("aria-relevant", "additions");
    this.#root.append(this.#list, this.#live);
    parent.append(this.#root);
    this.invalidate();
  }

  /** Content, scroll position, or dimensions changed: sync once after throttle delay. */
  invalidate(frame?: "snapshot"): void {
    if (!this.#visible) return;
    // Grid clears first on resize. Capture the reflowed text as soon as the full snapshot arrives so the next diff still announces.
    if (frame === "snapshot" && (!this.#baseline || this.#needsSnapshot)) {
      this.#baseline = this.#screen();
      this.#needsSnapshot = false;
    }
    if (this.#syncTimer !== undefined) return;
    this.#syncTimer = setTimeout(() => {
      this.#syncTimer = undefined;
      this.#sync();
    }, SYNC_MS);
  }

  /** Screen was replaced wholesale (resize, terminal state reset): build baseline silently on next sync. */
  reset(): void {
    this.#baseline = null;
    this.#needsSnapshot = true;
    this.invalidate();
  }

  setVisible(visible: boolean): void {
    if (visible === this.#visible) return;
    this.#visible = visible;
    if (visible) {
      this.reset();
      return;
    }
    // Hidden panes do not announce: drop queued announcements and rebuild baseline when shown again.
    this.#clearTimers();
    this.#pendingChunks = [];
    this.#pendingLines = 0;
  }

  /** Record characters typed by the user (keystrokes and IME commits) so their echo is not announced again (screen reader already spoke the keystrokes). */
  noteTyped(data: string): void {
    const text = printable(data);
    if (!text) return;
    const now = performance.now();
    if (now - this.#typedAt > TYPED_TTL_MS) this.#typed = "";
    this.#typed = (this.#typed + text).slice(-TYPED_MAX);
    this.#typedAt = now;
  }

  dispose(): void {
    this.#clearTimers();
    this.#root.remove();
  }

  #clearTimers() {
    if (this.#syncTimer !== undefined) clearTimeout(this.#syncTimer);
    if (this.#announceTimer !== undefined) clearTimeout(this.#announceTimer);
    this.#syncTimer = undefined;
    this.#announceTimer = undefined;
  }

  #screen() {
    const terminal = this.#source.terminal();
    return {
      lines: screenLines(terminal, this.#source.cols(), this.#source.rows()),
      scrollback: terminal.getScrollbackLength(),
    };
  }

  #sync() {
    const terminal = this.#source.terminal();
    const cols = this.#source.cols();
    const rows = this.#source.rows();
    this.#syncRows(viewportLines(terminal, cols, rows, this.#source.offset()));
    const previous = this.#baseline;
    this.#baseline = this.#screen();
    const { lines, scrollback } = this.#baseline;
    if (!previous || previous.lines.length !== lines.length) return;
    const output = newOutput(previous.lines, lines, Math.max(0, scrollback - previous.scrollback));
    if (!output.lines) return;
    if (!this.#pendingLines) this.#pendingSince = performance.now();
    this.#pendingChunks.push(...output.chunks);
    this.#pendingLines += output.lines;
    this.#scheduleAnnounce();
  }

  #syncRows(texts: string[]) {
    const items = this.#list.children;
    while (items.length > texts.length) items[items.length - 1]?.remove();
    while (items.length < texts.length) {
      const item = document.createElement("div");
      item.setAttribute("role", "listitem");
      this.#list.append(item);
    }
    for (const [y, text] of texts.entries()) {
      if (this.#rowTexts[y] === text) continue;
      const item = items[y];
      if (item) item.textContent = text;
    }
    this.#rowTexts = texts;
  }

  #scheduleAnnounce() {
    if (this.#announceTimer !== undefined) clearTimeout(this.#announceTimer);
    const waited = performance.now() - this.#pendingSince;
    const delay = Math.max(0, Math.min(QUIET_MS, MAX_WAIT_MS - waited));
    this.#announceTimer = setTimeout(() => {
      this.#announceTimer = undefined;
      this.#announce();
    }, delay);
  }

  #announce() {
    const chunks = this.#stripEcho(this.#pendingChunks);
    const lines = this.#pendingLines;
    this.#pendingChunks = [];
    this.#pendingLines = 0;
    const message = this.#message(chunks, lines);
    if (!message) return;
    const entry = document.createElement("div");
    entry.textContent = message;
    this.#live.append(entry);
    while (this.#live.children.length > KEEP_ANNOUNCEMENTS) this.#live.firstElementChild?.remove();
  }

  /** Strip leading text matching recent user input (echo); stop matching once it diverges. */
  #stripEcho(chunks: readonly string[]): string[] {
    if (performance.now() - this.#typedAt > TYPED_TTL_MS) this.#typed = "";
    const result: string[] = [];
    for (const chunk of chunks) {
      if (!this.#typed) {
        result.push(chunk);
        continue;
      }
      // Trailing whitespace is stripped when reading lines, so a continuation fragment may start with the space after a prompt ("$" -> "$ ls" yields " ls").
      const body = commonPrefix(chunk, this.#typed) ? chunk : chunk.trimStart();
      const echoed = commonPrefix(body, this.#typed);
      this.#typed = echoed ? this.#typed.slice(echoed) : "";
      result.push(body.slice(echoed));
    }
    return result.map((chunk) => chunk.trim()).filter(Boolean);
  }

  #message(chunks: readonly string[], lines: number): string {
    const text = chunks.join("\n");
    if (lines <= MAX_LINES && text.length <= MAX_CHARS) return text;
    const last = (chunks.at(-1) ?? "").slice(0, MAX_LAST_CHARS);
    return last
      ? `${lines} new lines of output, last line: ${last}`
      : `${lines} new lines of output`;
  }
}

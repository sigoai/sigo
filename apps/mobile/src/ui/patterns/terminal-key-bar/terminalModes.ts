// Terminal mode tracking: mirrors modes needed by the key bar and bracketed paste without replacing the native surface's own parser.
//
// - DECCKM (application cursor keys, `ESC [ ? 1 h` / `l`): plain arrow keys switch from CSI (`ESC [ A`) to SS3 (`ESC O A`).
// - kitty keyboard protocol (`ESC [ > flags u`, etc.): when enabled, Ctrl / Alt + Tab, Enter, Esc, and Backspace use
//   CSI-u encoding instead of legacy ESC prefixes or control characters.
//
// Terminal output arrives in chunks and escape sequences may split across boundaries, so any trailing incomplete CSI is buffered and prepended to the next chunk.

export interface TerminalModes {
  /** DECCKM: application cursor keys mode. */
  readonly applicationCursorKeys: boolean;
  /** Current kitty keyboard protocol flags; 0 means disabled. */
  readonly kittyKeyboardFlags: number;
}

export const DEFAULT_TERMINAL_MODES: TerminalModes = {
  applicationCursorKeys: false,
  kittyKeyboardFlags: 0,
};

const MAX_PENDING = 64;

function isCsiFinal(code: number): boolean {
  return code >= 0x40 && code <= 0x7e;
}

export interface TerminalModeTracker {
  readonly state: TerminalModes;
  readonly bracketedPaste: boolean;
  reset(): void;
  consume(data: string): boolean;
}

class ModeTracker implements TerminalModeTracker {
  private applicationCursorKeys = false;
  bracketedPaste = false;
  private kittyStack: number[] = [0];
  private pending = "";

  get state(): TerminalModes {
    return {
      applicationCursorKeys: this.applicationCursorKeys,
      kittyKeyboardFlags: this.kittyStack[this.kittyStack.length - 1] ?? 0,
    };
  }

  reset(): void {
    this.applicationCursorKeys = false;
    this.bracketedPaste = false;
    this.kittyStack = [0];
    this.pending = "";
  }

  /** Consume one chunk of output; returns true if modes changed. `data` is a Latin-1 decoded string of raw bytes. */
  consume(data: string): boolean {
    const before = this.state;
    const text = this.pending + data;
    this.pending = "";
    let offset = 0;
    while (offset < text.length) {
      const start = text.indexOf(`\x1b[`, offset);
      if (start === -1) {
        if (text.endsWith("\x1b")) this.pending = "\x1b";
        break;
      }
      let end = start + 2;
      while (end < text.length && !isCsiFinal(text.charCodeAt(end))) end += 1;
      if (end >= text.length) {
        // Incomplete sequence: hold until the next chunk, capped to avoid unbounded buffering on malformed output.
        this.pending = text.slice(start, start + MAX_PENDING);
        break;
      }
      this.applyCsi(text.slice(start + 2, end), text.charCodeAt(end));
      offset = end + 1;
    }
    const after = this.state;
    return (
      before.applicationCursorKeys !== after.applicationCursorKeys ||
      before.kittyKeyboardFlags !== after.kittyKeyboardFlags
    );
  }

  private applyCsi(parameters: string, final: number): void {
    if (final === 0x68 || final === 0x6c) {
      // h / l: DEC private modes. Tracks only DECCKM and bracketed paste, supporting combined parameters.
      if (!parameters.startsWith("?")) return;
      for (const mode of parameters.slice(1).split(";")) {
        if (mode === "1") this.applicationCursorKeys = final === 0x68;
        if (mode === "2004") this.bracketedPaste = final === 0x68;
      }
      return;
    }
    if (final !== 0x75) return; // u: kitty keyboard protocol
    if (parameters.startsWith(">")) {
      const flags = Number.parseInt(parameters.slice(1).split(";")[0] ?? "", 10);
      if (Number.isFinite(flags)) this.kittyStack.push(flags);
      return;
    }
    if (parameters.startsWith("<")) {
      const count = Number.parseInt(parameters.slice(1).split(";")[0] ?? "1", 10);
      const pops = Number.isFinite(count) && count > 0 ? count : 1;
      for (let index = 0; index < pops; index += 1) {
        if (this.kittyStack.length > 1) this.kittyStack.pop();
      }
      return;
    }
    if (parameters.startsWith("=")) {
      const [flagsText, modeText] = parameters.slice(1).split(";");
      const flags = Number.parseInt(flagsText ?? "", 10);
      const mode = Number.parseInt(modeText ?? "1", 10);
      if (!Number.isFinite(flags)) return;
      const current = this.kittyStack[this.kittyStack.length - 1] ?? 0;
      const next = mode === 2 ? current | flags : mode === 3 ? current & ~flags : flags;
      this.kittyStack[this.kittyStack.length - 1] = next;
    }
  }
}

/** Terminal mode tracker: one instance per observer connection; do not share across connections. */
export function createTerminalModeTracker(): TerminalModeTracker {
  return new ModeTracker();
}

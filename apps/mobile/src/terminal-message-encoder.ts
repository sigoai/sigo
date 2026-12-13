import { MAX_TERMINAL_INPUT_CHUNK_BYTES } from "@sigo/terminals/contract";

// Message box send encoding (decision 0129 section 3): turns one draft into the bytes the terminal receives.
//
// - Single-line draft: the text, then Enter.
// - Multi-line draft with bracketed paste on: one bracketed paste, then Enter outside the brackets.
// - Multi-line draft with bracketed paste off: newlines become carriage returns, then Enter.
// - `enter: false` produces the same bytes without the trailing Enter (`Insert without Enter`).
//
// The result is split into chunks of at most `maxChunkBytes` (one transport record each). A chunk never ends inside a
// paste bracket or a UTF-8 encoded code point, so every record is valid text and the brackets reach the PTY intact.

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const ENTER = "\r";

const utf8 = new TextEncoder();

export interface TerminalMessageOptions {
  /** Whether the program enabled bracketed paste (DEC mode 2004). */
  readonly bracketedPaste: boolean;
  /** Append Enter after the text; false for `Insert without Enter`. */
  readonly enter: boolean;
  /** Largest chunk in bytes; defaults to the transport's per-record input limit. */
  readonly maxChunkBytes?: number;
}

/** Encode a message box draft into transport-sized byte chunks; an empty draft (after cleaning) yields no chunks. */
export function encodeTerminalMessage(
  draft: string,
  options: TerminalMessageOptions,
): Uint8Array[] {
  const body = withoutPasteBrackets(draft).replace(/\r?\n/g, "\r");
  if (!body) return [];
  const bracketed = options.bracketedPaste && body.includes("\r");
  const text = `${bracketed ? PASTE_START : ""}${body}${bracketed ? PASTE_END : ""}${options.enter ? ENTER : ""}`;
  const bytes = utf8.encode(text);
  // Byte ranges a chunk must not end inside: the two paste brackets.
  const brackets: (readonly [number, number])[] = bracketed
    ? [
        [0, PASTE_START.length],
        [bytes.byteLength - PASTE_END.length - (options.enter ? 1 : 0), PASTE_END.length],
      ]
    : [];
  return split(bytes, options.maxChunkBytes ?? MAX_TERMINAL_INPUT_CHUNK_BYTES, brackets);
}

/** Remove paste start and end markers until none remain, so removing one cannot join its neighbors into another. */
function withoutPasteBrackets(text: string): string {
  let current = text;
  for (;;) {
    const next = current.replaceAll(PASTE_START, "").replaceAll(PASTE_END, "");
    if (next === current) return current;
    current = next;
  }
}

/** Split at the latest boundary within `limit` that is neither a UTF-8 continuation byte nor inside a protected range. */
function split(
  bytes: Uint8Array,
  limit: number,
  protectedRanges: readonly (readonly [number, number])[],
): Uint8Array[] {
  const splittable = (at: number) =>
    !isContinuation(bytes[at] ?? 0) &&
    protectedRanges.every(([start, length]) => at <= start || at >= start + length);
  const chunks: Uint8Array[] = [];
  let start = 0;
  while (start < bytes.byteLength) {
    let end = Math.min(start + limit, bytes.byteLength);
    if (end < bytes.byteLength) {
      while (end > start && !splittable(end)) end -= 1;
      // A limit smaller than one unit cannot be honored; fall back to the raw limit rather than loop forever.
      if (end === start) end = Math.min(start + limit, bytes.byteLength);
    }
    chunks.push(bytes.slice(start, end));
    start = end;
  }
  return chunks;
}

function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

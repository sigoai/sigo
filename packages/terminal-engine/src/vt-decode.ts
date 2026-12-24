// Pure decoding helpers for packed VT rows and cursor state. These read copied buffers, so they are
// safe to call after the wasm runtime has moved on.
import {
  CELL_WORDS,
  CURSOR,
  CURSOR_STYLES,
  EXTRA_WORDS,
  INFO,
  decodeExtras,
  rawRowText,
} from "@sigo/terminal-vt/layout";

import type { VtCursor } from "./vt-types.ts";

/** Cursor state from a screen capture. */
export function frameCursor(info: Uint32Array): VtCursor {
  const flags = info[INFO.cursorFlags] ?? 0;
  return {
    x: info[INFO.cursorX] ?? 0,
    y: info[INFO.cursorY] ?? 0,
    inViewport: (flags & CURSOR.inViewport) !== 0,
    visible: (flags & CURSOR.visible) !== 0,
    blinking: (flags & CURSOR.blinking) !== 0,
    style: CURSOR_STYLES[info[INFO.cursorStyle] ?? 1] ?? "block",
  };
}

/**
 * Text of packed rows (for tests and copy), with trailing whitespace trimmed. When `unwrap` is true, soft-wrapped lines
 * are joined with the following row into a single logical line (matching core's `terminal.read`).
 */
export function packedLines(
  cells: Uint32Array,
  extras: Uint32Array,
  cols: number,
  rows: number,
  { unwrap = false }: { unwrap?: boolean } = {},
): string[] {
  const lines: string[] = [];
  let carry: string | undefined;
  for (let y = 0; y < rows; y += 1) {
    const row = decodeExtras(extras, y * EXTRA_WORDS);
    const offset = y * cols * CELL_WORDS;
    if (unwrap && row.wrapped) {
      carry = (carry ?? "") + rawRowText(cells, cols, row, offset);
      continue;
    }
    lines.push(((carry ?? "") + rawRowText(cells, cols, row, offset)).trimEnd());
    carry = undefined;
  }
  if (carry !== undefined) lines.push(carry.trimEnd());
  return lines;
}

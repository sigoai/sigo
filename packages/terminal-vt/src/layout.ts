// Packed cell and row-extra layout (must match zig/sigo_vt.zig; keep both sides in sync). React-free, shared by renderer and parser worker.

/** 4 u32 words per cell: codepoint, foreground, background, style. */
export const CELL_WORDS = 4;
/** Number of u32 words per row extra section (multi-codepoint graphemes, hyperlinks, output directories). */
export const EXTRA_WORDS = 256;
/** Low 30 bits of row extra header word: payload u32 count (top 2 bits are truncated and wrapped flags). */
export const EXTRA_USED_MASK = 0x3fff_ffff;

/** Slots in the wasm-side info array. */
export const INFO = {
  cols: 0,
  rows: 1,
  dirtyRows: 2,
  full: 3,
  cursorX: 4,
  cursorY: 5,
  cursorFlags: 6,
  cursorStyle: 7,
  modes: 8,
  kitty: 9,
  altScreen: 10,
  scrollback: 11,
  historyCols: 13,
  /** Non-DEC mode state needed for key encoding; bits defined in {@link KEY_FLAGS}. */
  keyFlags: 14,
  /** Number of kitty image placements packed with this capture (SIGO-304). */
  placements: 15,
  /** 1 when local scrollback evicted older lines due to line or byte retention limits; 0 otherwise. */
  scrollbackTrimmed: 16,
} as const;

/** Bits in info.keyFlags. */
export const KEY_FLAGS = {
  /** xterm modifyOtherKeys level 2 (CSI > 4 ; 2 m). */
  modifyOtherKeys2: 1,
} as const;
export const INFO_WORDS = 32;

/** Bit order for info.modes: bit i corresponds to DEC private mode TRACKED_MODES[i]. */
export const TRACKED_MODES = [
  1, 66, 2004, 9, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 25, 1016, 2026, 7, 6, 12, 45, 67, 1035,
  1036, 1007,
] as const;
export type TrackedMode = (typeof TRACKED_MODES)[number];

export function modeBit(mode: TrackedMode): number {
  return 1 << TRACKED_MODES.indexOf(mode);
}

/** Style bit flags. */
export const STYLE = {
  bold: 1,
  italic: 2,
  underline: 4,
  strikethrough: 8,
  inverse: 16,
  invisible: 32,
  blink: 64,
  faint: 128,
  hyperlink: 1024,
  grapheme: 2048,
  overline: 4096,
} as const;

export const WIDTH: {
  readonly narrow: 0;
  readonly wide: 1;
  readonly spacerTail: 2;
  readonly spacerHead: 3;
} = {
  narrow: 0,
  wide: 1,
  spacerTail: 2,
  spacerHead: 3,
};

export function cellWidth(style: number): number {
  return (style >>> 8) & 3;
}

/** Underline style: 0 none, 1 single, 2 double, 3 curly, 4 dotted, 5 dashed. */
export function underlineStyle(style: number): number {
  return (style >>> 13) & 7;
}

export type CellColor =
  | { readonly kind: "default" }
  | { readonly kind: "palette"; readonly index: number }
  | { readonly kind: "rgb"; readonly rgb: number };

export function encodeRgbColor(rgb: number): number {
  return 0x0200_0000 | (rgb & 0xff_ffff);
}

export function decodeColor(word: number): CellColor {
  const tag = (word >>> 24) & 3;
  if (tag === 1) return { kind: "palette", index: word & 0xff };
  if (tag === 2) return { kind: "rgb", rgb: word & 0xffffff };
  return { kind: "default" };
}

/** Cursor flags (info.cursorFlags). */
export const CURSOR = {
  inViewport: 1,
  visible: 2,
  blinking: 4,
  wideTail: 8,
  passwordInput: 16,
} as const;

export const CURSOR_STYLES = ["bar", "block", "underline", "block_hollow"] as const;
export type CursorStyle = (typeof CURSOR_STYLES)[number];

/** Hyperlink entry in row extras: spans `x..xEnd` (inclusive). */
export interface RowLink {
  readonly x: number;
  readonly xEnd: number;
  readonly uri: string;
}

/** Decoded row extras. `truncated` means wasm-side overflow dropped entries; `wrapped` means this row soft-wrapped onto the next row. */
export interface RowExtras {
  readonly wrapped: boolean;
  readonly graphemes: ReadonlyMap<number, readonly number[]>;
  readonly links: readonly RowLink[];
  readonly directories: readonly RowLink[];
  readonly truncated: boolean;
}

const decoder = new TextDecoder();

/** Decode one row's extras. `extras` starts at that row's extra section (at least EXTRA_WORDS u32s). */
export function decodeExtras(extras: Uint32Array, offset = 0): RowExtras {
  const head = extras[offset] ?? 0;
  const used = Math.min(head & EXTRA_USED_MASK, EXTRA_WORDS - 1);
  const graphemes = new Map<number, number[]>();
  const links: RowLink[] = [];
  const directories: RowLink[] = [];
  let at = offset + 1;
  const end = offset + 1 + used;
  while (at + 2 <= end) {
    const kindLen = extras[at] ?? 0;
    const span = extras[at + 1] ?? 0;
    const kind = kindLen >>> 24;
    const len = kindLen & 0xff_ffff;
    const x = span & 0xffff;
    const payload = at + 2;
    if (kind === 1) {
      graphemes.set(x, Array.from(extras.subarray(payload, payload + len)));
      at = payload + len;
    } else if (kind === 2 || kind === 3) {
      const words = Math.ceil(len / 4);
      const bytes = new Uint8Array(words * 4);
      new Uint32Array(bytes.buffer).set(extras.subarray(payload, payload + words));
      const entries = kind === 2 ? links : directories;
      entries.push({ x, xEnd: span >>> 16, uri: decoder.decode(bytes.subarray(0, len)) });
      at = payload + words;
    } else break;
  }
  return {
    graphemes,
    links,
    directories,
    truncated: (head & 0x8000_0000) !== 0,
    wrapped: (head & 0x4000_0000) !== 0,
  };
}

/**
 * Text of a row: skips wide-character spacer tails and wrap spacers, treats empty cells as spaces, reassembles multi-codepoint graphemes, and trims trailing whitespace.
 * `cells` starts at the first cell of the row (cols * CELL_WORDS u32s).
 */
export function rowText(cells: Uint32Array, cols: number, extras: RowExtras, offset = 0): string {
  return rawRowText(cells, cols, extras, offset).trimEnd();
}

/** Same as rowText, but preserves trailing whitespace (trailing spaces belong to the logical line when unwrapping soft-wrapped lines). */
export function rawRowText(
  cells: Uint32Array,
  cols: number,
  extras: RowExtras,
  offset = 0,
): string {
  let text = "";
  for (let x = 0; x < cols; x += 1) {
    const base = offset + x * CELL_WORDS;
    const style = cells[base + 3] ?? 0;
    const width = cellWidth(style);
    if (width === WIDTH.spacerTail || width === WIDTH.spacerHead) continue;
    const codepoint = cells[base] ?? 0;
    if (codepoint === 0) {
      text += " ";
      continue;
    }
    text += String.fromCodePoint(codepoint);
    if ((style & STYLE.grapheme) !== 0)
      for (const extra of extras.graphemes.get(x) ?? []) text += String.fromCodePoint(extra);
  }
  return text;
}

/** Most kitty image placements packed per capture (SIGO-304); beyond this, the ones closest to the screen bottom are kept. */
export const MAX_PLACEMENTS = 64;
/** u32 words per packed kitty placement. */
export const PLACEMENT_WORDS = 16;

/**
 * Packed kitty placement fields (must match zig/sigo_vt.zig `Placement`). `col` / `row` / `z` are i32 stored as u32; `row` is relative to the
 * first screen row (negative once scrolled into history). Pixel fields are device pixels at the cell size given with the VT resize.
 * `sourceX..sourceHeight` are in original image pixels (`imageWidth` x `imageHeight`).
 */
export const PLACEMENT = {
  image: 0,
  generation: 1,
  col: 2,
  row: 3,
  xOffset: 4,
  yOffset: 5,
  width: 6,
  height: 7,
  sourceX: 8,
  sourceY: 9,
  sourceWidth: 10,
  sourceHeight: 11,
  z: 12,
  gridRows: 13,
  imageWidth: 14,
  imageHeight: 15,
} as const;

/** One decoded kitty placement (see {@link PLACEMENT}). */
export interface KittyPlacement {
  readonly image: number;
  readonly generation: number;
  readonly col: number;
  readonly row: number;
  readonly xOffset: number;
  readonly yOffset: number;
  readonly width: number;
  readonly height: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly z: number;
  readonly gridRows: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

/** Decode `count` packed placements starting at `offset`. */
export function decodePlacements(words: Uint32Array, count: number, offset = 0): KittyPlacement[] {
  const placements: KittyPlacement[] = [];
  for (let index = 0; index < Math.min(count, MAX_PLACEMENTS); index += 1) {
    const base = offset + index * PLACEMENT_WORDS;
    const word = (field: number) => words[base + field] ?? 0;
    placements.push({
      image: word(PLACEMENT.image),
      generation: word(PLACEMENT.generation),
      col: word(PLACEMENT.col) | 0,
      row: word(PLACEMENT.row) | 0,
      xOffset: word(PLACEMENT.xOffset),
      yOffset: word(PLACEMENT.yOffset),
      width: word(PLACEMENT.width),
      height: word(PLACEMENT.height),
      sourceX: word(PLACEMENT.sourceX),
      sourceY: word(PLACEMENT.sourceY),
      sourceWidth: word(PLACEMENT.sourceWidth),
      sourceHeight: word(PLACEMENT.sourceHeight),
      z: word(PLACEMENT.z) | 0,
      gridRows: word(PLACEMENT.gridRows),
      imageWidth: word(PLACEMENT.imageWidth),
      imageHeight: word(PLACEMENT.imageHeight),
    });
  }
  return placements;
}

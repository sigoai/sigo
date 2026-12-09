// Main-thread mouse reporting encoder (ADR-0049 decision 5): a stateless TypeScript port of libghostty-vt's mouse encoder
// (src/input/mouse_encode.zig at the pinned commit, without motion de-duplication, as the wasm encoder was configured). Reporting mode
// and format come from the screen SAB mode bits (`mouseModesFromInfo`). Pixel conversion follows the legacy terminal host rules
// (SIGO-295 removed): cell dimensions are rounded, and position scales as cell index plus intra-cell fraction. Byte parity with the
// wasm encoder is pinned by `input-parity.test.ts`. React-free.

/** Semantic mouse event: position is in CSS pixels relative to the grid's top-left corner, along with current renderer cell size. */
export interface MouseInput {
  readonly action: "press" | "release" | "motion";
  /** Omitted for motion with no button pressed. */
  readonly button?: "left" | "middle" | "right" | "wheelUp" | "wheelDown" | undefined;
  /** Modifier bitmask (Shift 1, Ctrl 2, Alt 4, Super 8), matching key input. */
  readonly mods: number;
  readonly x: number;
  readonly y: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/** Terminal state needed for encoding (read from screen SAB). */
export interface MouseModes {
  /** 9 -> x10, 1000 -> normal, 1002 -> button, 1003 -> any. */
  readonly tracking: "none" | "x10" | "normal" | "button" | "any";
  /** 1005 -> utf8, 1006 -> sgr, 1015 -> urxvt, 1016 -> sgrPixels; x10 if none enabled. */
  readonly format: "x10" | "utf8" | "sgr" | "urxvt" | "sgrPixels";
  readonly cols: number;
  readonly rows: number;
}

export interface MouseEncoder {
  /** Encode a mouse event per `modes`; returns empty array if reporting is off or this event kind is not reported. */
  encode(input: MouseInput, modes: MouseModes): Uint8Array;
}

const EMPTY = new Uint8Array(0);
const BUTTON_CODES = { left: 0, middle: 1, right: 2, wheelUp: 64, wheelDown: 65 } as const;
const SHIFT = 1;
const CTRL = 2;
const ALT = 4;
const textEncoder = new TextEncoder();

/** Rounded cell size the host reports to the encoder (`u32`, at least 1). */
export function roundCell(size: number): number {
  return Number.isFinite(size) && size >= 1 ? Math.min(Math.round(size), 0xffff) : 1;
}

/** CSS pixels -> encoder pixels: cell index plus intra-cell fraction at the rounded cell size, stored as `f32`. */
function scale(position: number, cell: number, rounded: number): number {
  if (!Number.isFinite(position) || !Number.isFinite(cell) || cell <= 0) return 0;
  return Math.fround((position / cell) * rounded);
}

/** Zig `@round`: half away from zero. */
function roundHalfAway(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

function shouldReport(input: MouseInput, tracking: MouseModes["tracking"]): boolean {
  switch (tracking) {
    case "none":
      return false;
    case "x10":
      return (
        input.action === "press" &&
        (input.button === "left" || input.button === "middle" || input.button === "right")
      );
    case "normal":
      return input.action !== "motion";
    case "button":
      return input.button !== undefined;
    case "any":
      return true;
  }
}

function buttonCode(input: MouseInput, modes: MouseModes): number {
  const sgr = modes.format === "sgr" || modes.format === "sgrPixels";
  let code =
    input.button === undefined || (input.action === "release" && !sgr)
      ? 3
      : BUTTON_CODES[input.button];
  if (modes.tracking !== "x10") {
    if ((input.mods & SHIFT) !== 0) code += 4;
    if ((input.mods & ALT) !== 0) code += 8;
    if ((input.mods & CTRL) !== 0) code += 16;
  }
  if (input.action === "motion") code += 32;
  return code;
}

/** Encode one mouse event (stateless; same bytes as libghostty-vt's mouse encoder for these modes). */
export function encodeMouse(input: MouseInput, modes: MouseModes): Uint8Array {
  if (!shouldReport(input, modes.tracking)) return EMPTY;
  const cellWidth = roundCell(input.cellWidth);
  const cellHeight = roundCell(input.cellHeight);
  // Screen size is a u32 in the encoder's size struct.
  const width = (cellWidth * Math.max(1, modes.cols)) >>> 0;
  const height = (cellHeight * Math.max(1, modes.rows)) >>> 0;
  const x = scale(input.x, input.cellWidth, cellWidth);
  const y = scale(input.y, input.cellHeight, cellHeight);
  const pressed = input.button !== undefined && input.action !== "release";
  if (input.action !== "release" && (x < 0 || y < 0 || x > width || y > height)) {
    // Outside the viewport only motion-tracking modes report, and only while a button is held (drag out of the surface).
    if (modes.tracking !== "button" && modes.tracking !== "any") return EMPTY;
    if (!pressed) return EMPTY;
  }
  const columns = Math.max(1, Math.trunc(width / cellWidth));
  const rows = Math.max(1, Math.trunc(height / cellHeight));
  const col = Math.min(Math.trunc(Math.max(0, x) / cellWidth), columns - 1);
  const row = Math.min(Math.trunc(Math.max(0, y) / cellHeight), rows - 1);
  const code = buttonCode(input, modes);
  const final = input.action === "release" ? "m" : "M";
  switch (modes.format) {
    case "x10":
      if (col > 222 || row > 222) return EMPTY;
      return Uint8Array.of(0x1b, 0x5b, 0x4d, 32 + code, 33 + col, 33 + row);
    case "utf8":
      return textEncoder.encode(`\x1b[M${String.fromCodePoint(32 + code, col + 33, row + 33)}`);
    case "sgr":
      return textEncoder.encode(`\x1b[<${code};${col + 1};${row + 1}${final}`);
    case "urxvt":
      return textEncoder.encode(`\x1b[${32 + code};${col + 1};${row + 1}M`);
    case "sgrPixels":
      return textEncoder.encode(`\x1b[<${code};${roundHalfAway(x)};${roundHalfAway(y)}${final}`);
  }
}

/** Stateless mouse encoder object (for callers that take a `MouseEncoder`). */
export const mouseEncoder: MouseEncoder = { encode: encodeMouse };

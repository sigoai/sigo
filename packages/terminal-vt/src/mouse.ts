// Main-thread mouse reporting encoder (ADR-0028, SIGO-288): shares the main-thread wasm instance with the key encoder and uses libghostty-vt's
// mouse encoder. Current reporting mode and format are read from the screen SAB mode bits (converted to `MouseModes` by the caller) without cross-thread waiting.
// Pixel conversion follows the legacy terminal host rules (SIGO-295 removed): cell dimensions are rounded, and position scales as cell index plus intra-cell fraction.
// React-free, WebAssembly-only.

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

/** Wasm exports used for mouse encoding (same instance as key encoding). */
export interface MouseExports {
  readonly memory: WebAssembly.Memory;
  ghostty_wasm_alloc(len: number): number;
  ghostty_mouse_encoder_new(allocator: number, out: number): number;
  ghostty_mouse_encoder_setopt(encoder: number, option: number, value: number): void;
  ghostty_mouse_encoder_encode(
    encoder: number,
    event: number,
    buf: number,
    len: number,
    written: number,
  ): number;
  ghostty_mouse_event_new(allocator: number, out: number): number;
  ghostty_mouse_event_set_action(event: number, action: number): void;
  ghostty_mouse_event_set_button(event: number, button: number): void;
  ghostty_mouse_event_clear_button(event: number): void;
  ghostty_mouse_event_set_mods(event: number, mods: number): void;
  /** Struct-by-value parameters are passed as pointers in the wasm32 C ABI. */
  ghostty_mouse_event_set_position(event: number, position: number): void;
}

export const MOUSE_FUNCTIONS = [
  "ghostty_mouse_encoder_new",
  "ghostty_mouse_encoder_setopt",
  "ghostty_mouse_encoder_encode",
  "ghostty_mouse_event_new",
  "ghostty_mouse_event_set_action",
  "ghostty_mouse_event_set_button",
  "ghostty_mouse_event_clear_button",
  "ghostty_mouse_event_set_mods",
  "ghostty_mouse_event_set_position",
] as const;

// Enum values from include/ghostty/vt/mouse/encoder.h and mouse/event.h (pinned commit).
const OPT = { event: 0, format: 1, size: 2, anyButtonPressed: 3 } as const;
const TRACKING = { none: 0, x10: 1, normal: 2, button: 3, any: 4 } as const;
const FORMAT = { x10: 0, utf8: 1, sgr: 2, urxvt: 3, sgrPixels: 4 } as const;
const ACTIONS = { press: 0, release: 1, motion: 2 } as const;
const BUTTONS = { left: 1, right: 2, middle: 3, wheelUp: 4, wheelDown: 5 } as const;
const MODS_MASK = 0x0f;
/** GhosttyMouseEncoderSize: 4-byte size_t on wasm32 plus 8 u32s. */
const SIZE_BYTES = 36;
const OUT_BYTES = 128;

function roundCell(size: number): number {
  return Number.isFinite(size) && size >= 1 ? Math.min(Math.round(size), 0xffff) : 1;
}

function scale(position: number, cell: number, rounded: number): number {
  if (!Number.isFinite(position) || !Number.isFinite(cell) || cell <= 0) return 0;
  return (position / cell) * rounded;
}

function handle(wasm: MouseExports, slot: number, create: (out: number) => number): number {
  if (create(slot) !== 0) throw new Error("Failed to create mouse encoder.");
  return new DataView(wasm.memory.buffer).getUint32(slot, true);
}

/** Create a mouse encoder on an instantiated wasm module (`slot` is 4-byte scratch; encoder is reusable once created). */
export function mouseEncoderFor(wasm: MouseExports, slot: number): MouseEncoder {
  const encoder = handle(wasm, slot, (out) => wasm.ghostty_mouse_encoder_new(0, out));
  const event = handle(wasm, slot, (out) => wasm.ghostty_mouse_event_new(0, out));
  const option = wasm.ghostty_wasm_alloc(SIZE_BYTES);
  const position = wasm.ghostty_wasm_alloc(8);
  const written = wasm.ghostty_wasm_alloc(4);
  const out = wasm.ghostty_wasm_alloc(OUT_BYTES);

  const setInt = (name: number, value: number) => {
    new DataView(wasm.memory.buffer).setInt32(option, value, true);
    wasm.ghostty_mouse_encoder_setopt(encoder, name, option);
  };

  return {
    encode(input, modes) {
      if (modes.tracking === "none") return new Uint8Array(0);
      const cellWidth = roundCell(input.cellWidth);
      const cellHeight = roundCell(input.cellHeight);
      setInt(OPT.event, TRACKING[modes.tracking]);
      setInt(OPT.format, FORMAT[modes.format]);
      let view = new DataView(wasm.memory.buffer);
      const size = [
        SIZE_BYTES,
        cellWidth * Math.max(1, modes.cols),
        cellHeight * Math.max(1, modes.rows),
        cellWidth,
        cellHeight,
        0,
        0,
        0,
        0,
      ];
      size.forEach((value, index) => view.setUint32(option + index * 4, value, true));
      wasm.ghostty_mouse_encoder_setopt(encoder, OPT.size, option);
      view.setUint8(option, input.button !== undefined && input.action !== "release" ? 1 : 0);
      wasm.ghostty_mouse_encoder_setopt(encoder, OPT.anyButtonPressed, option);
      wasm.ghostty_mouse_event_set_action(event, ACTIONS[input.action]);
      if (input.button) wasm.ghostty_mouse_event_set_button(event, BUTTONS[input.button]);
      else wasm.ghostty_mouse_event_clear_button(event);
      wasm.ghostty_mouse_event_set_mods(event, input.mods & MODS_MASK);
      view = new DataView(wasm.memory.buffer);
      view.setFloat32(position, scale(input.x, input.cellWidth, cellWidth), true);
      view.setFloat32(position + 4, scale(input.y, input.cellHeight, cellHeight), true);
      wasm.ghostty_mouse_event_set_position(event, position);
      const result = wasm.ghostty_mouse_encoder_encode(encoder, event, out, OUT_BYTES, written);
      // Mouse sequences are at most a few dozen bytes and fit in 128 bytes; treat encoding failure as no output.
      if (result !== 0) return new Uint8Array(0);
      const length = new DataView(wasm.memory.buffer).getUint32(written, true);
      return new Uint8Array(wasm.memory.buffer, out, length).slice();
    },
  };
}

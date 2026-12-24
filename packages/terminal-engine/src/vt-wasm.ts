// Raw libghostty-vt wasm export surface and numeric clamps used by the VT wrapper.
export interface VtExports {
  readonly memory: WebAssembly.Memory;
  ghostty_wasm_alloc(len: number): number;
  ghostty_wasm_free(ptr: number, len: number): void;
  sigo_vt_new(
    cols: number,
    rows: number,
    scrollback: number,
    scrollbackBytes: number,
    trackOutputCwd: boolean,
  ): number;
  sigo_vt_free(term: number): void;
  sigo_vt_set_scrollback(term: number, lines: number, maxBytes: number): void;
  sigo_vt_write(term: number, ptr: number, len: number): void;
  sigo_vt_resize(
    term: number,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): number;
  sigo_vt_placements(term: number): number;
  sigo_vt_image(term: number, id: number, maxSide: number, maxBytes: number): number;
  sigo_vt_image_info(term: number): number;
  sigo_vt_info(term: number): number;
  sigo_vt_events(term: number): number;
  sigo_vt_events_len(term: number): number;
  sigo_vt_events_clear(term: number): void;
  sigo_vt_answers(term: number): number;
  sigo_vt_answers_len(term: number): number;
  sigo_vt_answers_clear(term: number): void;
  sigo_vt_buffer(term: number, which: number, history: number): number;
  sigo_vt_capture(term: number, full: number): number;
  sigo_vt_has_history_state(term: number): number;
  sigo_vt_history(term: number, start: number, count: number): number;
  sigo_vt_search(
    term: number,
    needle: number,
    len: number,
    caseSensitive: number,
    out: number,
    cap: number,
  ): number;
  /** Ghostty's own terminal handle, for its C interface below. */
  sigo_vt_raw(term: number): number;
  ghostty_terminal_get(terminal: number, data: number, out: number): number;
  ghostty_key_encoder_new(allocator: number, out: number): number;
  ghostty_key_encoder_setopt(encoder: number, option: number, value: number): void;
  ghostty_key_encoder_setopt_from_terminal(encoder: number, terminal: number): void;
  ghostty_key_encoder_encode(
    encoder: number,
    event: number,
    buffer: number,
    length: number,
    written: number,
  ): number;
  ghostty_key_event_new(allocator: number, out: number): number;
  ghostty_key_event_set_action(event: number, action: number): void;
  ghostty_key_event_set_key(event: number, key: number): void;
  ghostty_key_event_set_mods(event: number, mods: number): void;
  ghostty_key_event_set_utf8(event: number, text: number, length: number): void;
  ghostty_key_event_set_unshifted_codepoint(event: number, codepoint: number): void;
  ghostty_mouse_encoder_new(allocator: number, out: number): number;
  ghostty_mouse_encoder_free(encoder: number): void;
  ghostty_mouse_encoder_setopt(encoder: number, option: number, value: number): void;
  ghostty_mouse_encoder_setopt_from_terminal(encoder: number, terminal: number): void;
  ghostty_mouse_encoder_encode(
    encoder: number,
    event: number,
    buffer: number,
    length: number,
    written: number,
  ): number;
  ghostty_mouse_event_new(allocator: number, out: number): number;
  ghostty_mouse_event_free(event: number): void;
  ghostty_mouse_event_set_action(event: number, action: number): void;
  ghostty_mouse_event_set_button(event: number, button: number): void;
  ghostty_mouse_event_clear_button(event: number): void;
  ghostty_mouse_event_set_mods(event: number, mods: number): void;
  /** `position` points to two floats: the C interface passes the structure by value. */
  ghostty_mouse_event_set_position(event: number, position: number): void;
  /** `point` points to a GhosttyPoint: the C interface passes the structure by value. */
  ghostty_terminal_grid_ref_track(terminal: number, point: number, out: number): number;
  ghostty_tracked_grid_ref_point(reference: number, tag: number, out: number): number;
  ghostty_tracked_grid_ref_free(reference: number): void;
}

export const FUNCTIONS = [
  "ghostty_wasm_alloc",
  "ghostty_wasm_free",
  "sigo_vt_new",
  "sigo_vt_free",
  "sigo_vt_set_scrollback",
  "sigo_vt_write",
  "sigo_vt_resize",
  "sigo_vt_info",
  "sigo_vt_events",
  "sigo_vt_events_len",
  "sigo_vt_events_clear",
  "sigo_vt_answers",
  "sigo_vt_answers_len",
  "sigo_vt_answers_clear",
  "sigo_vt_buffer",
  "sigo_vt_capture",
  "sigo_vt_has_history_state",
  "sigo_vt_history",
  "sigo_vt_search",
  "sigo_vt_placements",
  "sigo_vt_image",
  "sigo_vt_image_info",
  "sigo_vt_raw",
  "ghostty_terminal_get",
  "ghostty_key_encoder_new",
  "ghostty_key_encoder_setopt",
  "ghostty_key_encoder_setopt_from_terminal",
  "ghostty_key_encoder_encode",
  "ghostty_key_event_new",
  "ghostty_key_event_set_action",
  "ghostty_key_event_set_key",
  "ghostty_key_event_set_mods",
  "ghostty_key_event_set_utf8",
  "ghostty_key_event_set_unshifted_codepoint",
  "ghostty_mouse_encoder_new",
  "ghostty_mouse_encoder_free",
  "ghostty_mouse_encoder_setopt",
  "ghostty_mouse_encoder_setopt_from_terminal",
  "ghostty_mouse_encoder_encode",
  "ghostty_mouse_event_new",
  "ghostty_mouse_event_free",
  "ghostty_mouse_event_set_action",
  "ghostty_mouse_event_set_button",
  "ghostty_mouse_event_clear_button",
  "ghostty_mouse_event_set_mods",
  "ghostty_mouse_event_set_position",
  "ghostty_terminal_grid_ref_track",
  "ghostty_tracked_grid_ref_point",
  "ghostty_tracked_grid_ref_free",
] as const;

export function clampSize(value: number): number {
  return Math.max(1, Math.min(0xffff, Math.floor(value)));
}

export function clampU32(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(0xffff_ffff, Math.floor(value))) : 0;
}

export function clampPixels(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(0xffff, Math.round(value))) : 0;
}

/** Proportional default byte cap matching Herdr.app (1000 bytes per line: 10 MB for 10,000 lines, 2 MB for 2,000 lines, 0 for 0). */
export function defaultScrollbackBytes(lines: number): number {
  const DEFAULT_BYTES_PER_SCROLLBACK_LINE = 1000;
  return clampU32(clampU32(lines) * DEFAULT_BYTES_PER_SCROLLBACK_LINE);
}

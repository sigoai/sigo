/**
 * A single cell: colors are resolved RGB, with default background as 0,0,0 (renderer skips filling background);
 * `width` 0 marks the trailing cell of a wide character; when `grapheme_len > 0`, the full string is retrieved
 * via `getGraphemeString`. `flags` holds style bits (matching the low 8 bits of packed cells in @sigo/terminal-vt:
 * bold 1, italic 2, underline 4, strikethrough 8, inverse 16, invisible 32, faint 128).
 */
export interface TerminalCell {
  codepoint: number;
  fg_r: number;
  fg_g: number;
  fg_b: number;
  bg_r: number;
  bg_g: number;
  bg_b: number;
  flags: number;
  width: number;
  hyperlink_id: number;
  grapheme_len: number;
}

/**
 * Terminal state read by the view: screen model (local rendering path reads @sigo/terminal-vt screen SAB, ADR-0028).
 * Lists only the members actually used by the view, pointer layer, and screen reader layer.
 */
export interface TerminalModel {
  readonly cols: number;
  /** Active screen kitty keyboard flags. */
  readonly kittyKeyboardFlags: number;
  getViewport(): TerminalCell[];
  getLine(y: number): TerminalCell[] | null;
  getCursor(): { x: number; y: number; visible: boolean };
  getDimensions(): { cols: number; rows: number };
  isRowDirty(y: number): boolean;
  needsFullRedraw(): boolean;
  clearDirty(): void;
  getGraphemeString(row: number, col: number): string;
  getScrollbackLength(): number;
  getScrollbackLine(offset: number): TerminalCell[] | null;
  getScrollbackGraphemeString(offset: number, col: number): string;
  isAlternateScreen(): boolean;
  hasBracketedPaste(): boolean;
  getMode(mode: number, isAnsi?: boolean): boolean;
  /** OSC 8 link target for cell `hyperlink_id` (SIGO-193); models without this capability only match URLs in text. */
  hyperlinkUri?(id: number): string | undefined;
  /** Wrap and output directory information for an absolute row, including any visible scrollback. */
  fileRow?(row: number):
    | {
        readonly wrapped: boolean;
        readonly truncated: boolean;
        readonly columns: number;
        readonly directories: readonly {
          readonly x: number;
          readonly xEnd: number;
          readonly uri: string;
        }[];
      }
    | undefined;
}

/** Theme colors (0xRRGGBB): default foreground and 16-color palette in ANSI slot order. */
export interface TerminalModelColors {
  readonly foreground?: number;
  readonly palette?: readonly number[];
}

/**
 * Externally owned terminal state (screen model): the view neither parses VT nor recreates it, only passing theme colors
 * when the theme changes; the owner calls `TerminalView.refresh()` to request a redraw when content changes.
 */
export interface ExternalTerminalModel extends TerminalModel {
  setColors(colors: TerminalModelColors): void;
}

/**
 * Appearance passed to the external renderer (SIGO-182): cell metrics are in CSS pixels (measured by the view from
 * the same source as `cellSize`, plus baseline), colors are 0xRRGGBB, palette is in ANSI slot order, and `background`
 * is the actual default background to paint (pane surface takes precedence over theme background).
 */
export interface ExternalRendererLook {
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly baseline: number;
  readonly dpr: number;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly foreground: number;
  readonly background: number;
  readonly cursor: number;
  readonly palette: readonly number[];
  readonly cursorStyle: "block" | "bar" | "underline";
  readonly focused: boolean;
  /** Cursor blink (SIGO-185): the renderer toggles on/off on a 530ms beat and redraws only the cursor. */
  readonly cursorBlink: boolean;
  /** Selection background and foreground colors (0xRRGGBB; defaults to #d4d4d4 / #1e1e1e when omitted by theme). */
  readonly selectionBackground: number;
  readonly selectionForeground: number;
}

/**
 * Interactive overlay passed to the external renderer (SIGO-185): all state belongs to the view (pointer layer, input layer,
 * scroll position) and is pushed as a whole whenever it changes. Coordinates are viewport cell coordinates (0-based) or
 * CSS pixels within the viewport; any absent item is null.
 *
 * - `history`: top `rows` lines of `cols` cells of scrollback when scrolled back (fetched on the main thread from the
 *   screen model with theme-resolved colors). Each cell is 3 words `[fg 0xRRGGBB, bg 0xRRGGBB, flags | width << 8 | codeUnits << 16]`,
 *   with cell text concatenated in `text` by code units. Carrying `cols` explicitly decouples history decoding from
 *   transient screen SAB resize races. Screen rows shift down by `rows` lines; the cursor is not drawn when history
 *   is present (matching CanvasRenderer).
 * - `selection`: selection range (closed interval, start first). `link`: hovered link row and column span (closed interval).
 * - `scrollbar`: vertical bar left edge, track/thumb vertical positions (CSS pixels, sharing geometry with pointer hit-testing),
 *   and opacity.
 * - `preedit`: preedit graphemes laid out on the grid, 3 words each `[col, row, width | imeSelected << 8 | codeUnits << 16]`.
 * - `scroll` (SIGO-192): sub-line scroll, CSS pixels scrolled further up above `history` (less than one row). When > 0, the
 *   first row of `history` is the row above viewport row 0 (the renderer draws it above the viewport, shifting cells and
 *   glyphs down by `scroll` while the scrollbar stays fixed). Optional (defaults to 0).
 * - `matches` (SIGO-192): scrollback search matches; `spans` has 4 words each `[startRow, startCol, endRow, endCol]`
 *   (viewport coordinates, closed interval), and `active` is the active match index (-1 = active match is outside viewport).
 *   Optional (defaults to null).
 * - `selection.rectangle` (SIGO-192): rectangular selection (endpoints are top-left and bottom-right corners).
 * - `offset` (SIGO-304): whole lines scrolled back into history; screen row r shows on viewport row r + offset, and kitty
 *   images packed with the screen move by the same amount. Optional (defaults to 0).
 * - `prediction` (SIGO-191): locally predicted echo text, 3 words each `[col, row, width | codeUnits << 16]` (screen cell
 *   coordinates) plus predicted cursor; the renderer draws with prediction style (text + thin underline) and draws the
 *   cursor at `cursor`. Not pushed while scrolled back. Optional (defaults to null).
 */
export interface ExternalRendererOverlay {
  readonly history: {
    readonly rows: number;
    readonly cols: number;
    readonly cells: Uint32Array;
    readonly text: string;
  } | null;
  readonly selection: {
    readonly startRow: number;
    readonly startCol: number;
    readonly endRow: number;
    readonly endCol: number;
    readonly rectangle?: boolean;
  } | null;
  readonly link: {
    readonly row: number;
    readonly startCol: number;
    readonly endCol: number;
  } | null;
  readonly scrollbar: {
    readonly left: number;
    readonly trackTop: number;
    readonly trackHeight: number;
    readonly thumbTop: number;
    readonly thumbHeight: number;
    readonly opacity: number;
    readonly scrolled: boolean;
  } | null;
  readonly preedit: { readonly cells: Uint32Array; readonly text: string } | null;
  readonly offset?: number;
  readonly prediction?: {
    readonly cells: Uint32Array;
    readonly text: string;
    readonly cursor: { readonly col: number; readonly row: number } | null;
  } | null;
  readonly scroll?: number;
  readonly matches?: { readonly spans: Uint32Array; readonly active: number } | null;
}

/**
 * Local prediction echo (SIGO-191): under high latency, typed keys are drawn at the cursor with prediction style and
 * cleared once the program echoes them back. Coordinates are screen cell coordinates (0-based, matching viewport
 * coordinates when pinned at bottom); `cursor` is where the cursor should appear (after the last predicted char), or null when idle.
 */
export interface TerminalPrediction {
  readonly cells: readonly { readonly col: number; readonly row: number; readonly text: string }[];
  readonly cursor: { readonly col: number; readonly row: number } | null;
}

/**
 * Renderer (Rust + wgpu renderer running in a Worker, ADR-0018): the view gives it a grid-sized container and it creates
 * its own canvas inside (and may swap canvases on resize). The view does not draw; it only pushes look when appearance,
 * size, or focus changes. Screen content is passed directly to the renderer by the owner (sharing the same screen SAB
 * as the model). Owned by the caller: the view does not dispose it.
 */
export interface ExternalTerminalRenderer {
  attach(container: HTMLElement): void;
  configure(look: ExternalRendererLook): void;
  /** Interactive overlay changed (SIGO-185): shares the same channel as screen content and applies in send order. */
  overlay(state: ExternalRendererOverlay): void;
}

import type { TerminalAppearanceUpdate } from "./appearance.ts";
import type {
  ExternalRendererOverlay,
  ExternalTerminalModel,
  ExternalTerminalRenderer,
  TerminalPrediction,
} from "./model.ts";

// Public interface shapes for the terminal view; implementation lives in view.ts.

/**
 * A key event (semantic, SIGO-186): describes only what was pressed without encoding bytes. Same shape as @sigo/terminal-vt/input `KeyInput` (plus `legacyEdit`).
 * - `code`: W3C `KeyboardEvent.code` (physical key).
 * - `mods`: bitmask -- shift 1, ctrl 2, alt 4, super 8, capsLock 16, numLock 32.
 * - `text`: text produced by this key press, preserving shifted glyph; omitted for function keys and release.
 * - `unshifted`: codepoint of this key without Shift; omitted when unknown to the view (encoder falls back to US layout).
 */
export interface TerminalKeyEvent {
  readonly action: "press" | "repeat" | "release";
  readonly code: string;
  readonly mods: number;
  readonly text?: string;
  readonly unshifted?: number;
  /** Applied only if the host is still in legacy mode when finally writing. */
  readonly legacyEdit?: TerminalLegacyEdit;
}

export type TerminalLegacyEdit =
  | "word-left"
  | "word-right"
  | "delete-word"
  | "line-start"
  | "line-end"
  | "delete-line";

export type TerminalOptionMode = "native" | "leftAlt" | "rightAlt" | "bothAlt";

export interface TerminalOptionKey {
  readonly text: string;
  readonly unshifted: number;
}

/**
 * A mouse event (semantic, SIGO-186): position in CSS pixels relative to grid top-left, paired with current cell dimensions.
 * Motion without buttons omits `button`; wheel events are `wheelUp` / `wheelDown` presses.
 */
export interface TerminalMouseEvent {
  readonly action: "press" | "release" | "motion";
  readonly button?: "left" | "middle" | "right" | "wheelUp" | "wheelDown";
  readonly mods: number;
  readonly x: number;
  readonly y: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/**
 * User input. `kind` distinguishes the source so Local workbench can decide control takeover:
 * - `key`: non-composition key event (semantic, see `key`; host encodes bytes).
 * - `paste`: paste text; already wrapped when bracketed paste is enabled on the terminal.
 * - `text`: committed text -- IME candidate commit (emitted once per segment), or text arriving without key events such as emoji picker or dictation.
 *   In-progress preedit strings are not emitted; composition itself does not count as input.
 * - `mouse`: clicks, drags, and wheel when the program enables mouse reporting (semantic, see `mouse`; SIGO-152).
 * - `wheel`: semantic arrow keys translated from wheel when the program handles scrolling without mouse reporting.
 *
 * `mouse` and `wheel` originate from pointer gestures rather than intentional keyboard input; Local workbench sends them only while already holding control without implicitly taking control.
 */
export interface TerminalInput {
  readonly kind: "key" | "paste" | "text" | "mouse" | "wheel";
  /**
   * For `paste` and `text`, the bytes to write to the program; for `key`, `data` is only the typed character (empty for function keys, Ctrl chords, and releases,
   * for hints), and empty for pointer inputs. Key and pointer inputs are encoded by the host from `key` / `mouse`.
   */
  readonly data: string;
  /** DEC 2004 state used for pasting (present when `kind` is `paste`). */
  readonly pasteMode?: TerminalPasteMode;
  /** Semantic key event (present when `kind` is `key` or `wheel`). */
  readonly key?: TerminalKeyEvent;
  /** Semantic mouse event (present when `kind` is `mouse`). */
  readonly mouse?: TerminalMouseEvent;
  /** DOM event timestamp that triggered this input (`performance.now()` timebase); currently attached only to `key` as the start point for key latency tracking. */
  readonly at?: number;
}

/** Viewport scroll position. `offset` is how many lines the viewport top is scrolled back from the bottom (0 = following latest output). */
export interface TerminalScroll {
  readonly offset: number;
  readonly scrollbackLength: number;
}

/** Reason why the viewport cannot currently scroll back into local history. */
export type TerminalHistoryScrollBlock = "alternate-screen";

export type TerminalPasteBlock = "inactive" | "composing";
export type TerminalPasteFailure = TerminalPasteBlock | "empty" | "unsafe-paste";
export type TerminalPasteMode = "plain" | "bracketed";

export interface TerminalViewEvents {
  input: TerminalInput;
  /** A paste was rejected before submitting input; no need to query write receipt. */
  pasteRejected: TerminalPasteFailure;
  scroll: TerminalScroll;
  /** Selection changed (drag end, double-click word selection, or cleared); value is selected text, or empty string when cleared. */
  selection: string;
  /** Scrollback search state changed (SIGO-192): results arrived, active item changed, or search ended. */
  search: TerminalSearchState;
  /** Search host swapped or re-announced search capability. */
  searchAvailability: boolean;
  /**
   * Terminal gained / lost focus (SIGO-193): gained when input box is focused and window is in foreground. Host reports focus to the program accordingly (DEC 1004).
   */
  focus: boolean;
}

/** One search match (view row numbers, inclusive at both ends, start before end). */
export interface TerminalRange {
  readonly start: { readonly row: number; readonly col: number };
  readonly end: { readonly row: number; readonly col: number };
  readonly rectangle: boolean;
}

/** Scrollback search outcome: total count and current page (newest first). */
export interface TerminalSearchOutcome {
  readonly total: number;
  readonly matches: readonly TerminalRange[];
  readonly range?: { readonly start: number; readonly end: number } | undefined;
  readonly snapshot?: string | undefined;
  readonly status?: "unavailable" | "error" | "stale" | "pending" | undefined;
  /** Same subscription and screen confirmed; re-check before applying results. Optional. */
  readonly isCurrent?: () => boolean;
}

export interface TerminalViewSearchPage {
  readonly index: number;
  readonly snapshot: string;
}

export interface TerminalViewSearchOptions {
  readonly caseSensitive?: boolean | undefined;
}

/**
 * Host scrollback search (SIGO-192; local presentation path uses libghostty-vt search, SIGO-287): results use view row numbers (history 0..length-1
 * followed by screen rows). Omit when search is unavailable. Selection is always computed by the view using local rules.
 */
export interface TerminalViewHost {
  search(
    query: string,
    options?: TerminalViewSearchOptions,
    signal?: AbortSignal,
    page?: TerminalViewSearchPage,
  ): Promise<TerminalSearchOutcome | null>;
  searchAvailable?(): boolean;
}

/** Scrollback search state: query, total (all host matches), active index (0 is newest, increasing toward older; null if none). */
export interface TerminalSearchState {
  readonly query: string;
  readonly total: number;
  readonly index: number | null;
  readonly status:
    | "idle"
    | "loading"
    | "ready"
    | "unavailable"
    | "error"
    | "page-loading"
    | "page-error"
    | "refresh-error";
  /** Half-open range of the current page. Hosts returning a single page may omit pagination. */
  readonly range: { readonly start: number; readonly end: number };
  readonly paged?: true;
  readonly targetIndex?: number | undefined;
  readonly waitingForScreen?: true | undefined;
  readonly refreshed?: true | undefined;
}

export interface TerminalFileLink {
  readonly target:
    | { readonly kind: "path" | "file-uri"; readonly value: string }
    | { readonly kind: "relative"; readonly value: string; readonly directoryUri: string };
  /** Exact unstripped token (including `:line` / `:line:col`) when a line suffix was split, so the host can prefer a literal filename containing `:digits`. */
  readonly rawValue?: string;
  /** Optional 1-based line number extracted from a `path:line` or `path:line:col` suffix. */
  readonly line?: number | undefined;
  /** Optional 1-based column number extracted from a `path:line:col` suffix. */
  readonly column?: number | undefined;
  /** Absolute row and closed column range in the terminal model. */
  readonly row: number;
  readonly startCol: number;
  readonly endCol: number;
}

export type TerminalFileAction = (
  action: "check" | "open",
  link: TerminalFileLink,
  signal?: AbortSignal,
) => Promise<boolean>;

export interface TerminalViewOptions {
  /** Optional host capability for native terminal file links. */
  fileLinks?: TerminalFileAction | undefined;
  cols: number;
  rows: number;
  appearance?: TerminalAppearanceUpdate;
  /** Accessible label for the input box. */
  label?: string;
  /** When host manages input entry, explicitly focus the input box from outside. */
  inputTabIndex?: -1 | 0;
  /** When host provides a unified native scroll area, disable engine scrollbar and normal history wheel; program mouse reporting remains active. */
  externalScroll?: boolean;
  /** Optional host action for an unmodified screen click while normal mouse reports are suspended. */
  screenClick?: {
    readonly pending: () => boolean;
    readonly activate: (press: TerminalMouseEvent, release: TerminalMouseEvent) => void;
  };
  /**
   * Host key pre-check: returning false lets the view ignore this key event so it bubbles normally to the host
   * (e.g., Local workbench Shift+Esc returning to viewport).
   */
  shouldHandleKey?: (event: KeyboardEvent) => boolean;
  /** Single press explicitly delegated to the terminal by the host. Repeat and release still follow key ownership held by the view. */
  allowHostKey?: (event: KeyboardEvent) => boolean;
  /** Terminal editing action already resolved by application bindings. View decides whether to attach to raw key based on current model mode. */
  legacyEdit?: (event: KeyboardEvent) => TerminalLegacyEdit | undefined;
  optionMode?: () => TerminalOptionMode;
  /** Current layout character confirmed by the host; keeps browser-produced character when unknown. */
  optionKey?: (event: KeyboardEvent) => TerminalOptionKey | undefined;
  /** Real modifier key press/release observed within the same input focus. */
  optionSideObserved?: (side: "left" | "right") => void;
  /**
   * Screen model (local presentation path reads screen SAB, ADR-0028): the view does not parse VT and reads terminal state only from the model; callers call
   * {@link TerminalView.refresh} when content changes. Key and mouse inputs emit semantic events encoded by the host per current terminal mode (SIGO-186).
   */
  model: ExternalTerminalModel;
  /**
   * Renderer (Rust renderer in Worker, ADR-0018): the view hands over the container, does no drawing itself, and pushes only appearance and interaction overlays.
   * Screen content is handed directly to the renderer by the owner (reads the same screen SAB as the model).
   */
  renderer: ExternalTerminalRenderer;
  /** Host scrollback search (SIGO-192). */
  host?: TerminalViewHost;
}

export interface TerminalView {
  readonly cols: number;
  readonly rows: number;
  /** Alternate-screen programs use a separate buffer with no scrollable primary-screen history. */
  readonly alternateScreen: boolean;
  readonly historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  /** Current cell dimensions (CSS pixels); changes with font family and font size. */
  readonly cellSize: { readonly width: number; readonly height: number };
  /** Sync interaction overlays after model changes. Full snapshots establish screen-reader baseline; cursor-only or title updates may skip search. */
  refresh(options?: "snapshot" | { readonly frame?: "snapshot"; readonly search?: boolean }): void;
  resize(cols: number, rows: number): void;
  /** Prepare scrollback row and IME overlays using new snapshot coordinates while the visible grid is unchanged. */
  overlayForGrid(
    cols: number,
    rows: number,
    cursor: { x: number; y: number },
    alternate: boolean,
  ): ExternalRendererOverlay;
  readonly pasteBlocked: TerminalPasteBlock | undefined;
  readonly pasteMode: TerminalPasteMode;
  /** Construct a paste input per terminal mode; `submitted` means handed to subscribers. */
  paste(text: string): "submitted" | TerminalPasteFailure;
  /** Emit one press and release under the current modes. Enhanced-only keys require the kitty keyboard protocol. */
  tapKey(event: KeyboardEvent, options?: { enhancedOnly?: boolean }): boolean;
  /** When disabled, prevents focusing and submitting keyboard, composition, and paste while output, selection, and scrolling stay active. */
  setInputEnabled(enabled: boolean): void;
  focus(): void;
  blur(): void;
  cancelComposition(): void;
  hasFocus(): boolean;
  /** Current input backend is handling composition; host should leave these keystrokes to the IME. */
  isComposing(): boolean;
  /** Current write channel became invalid; clear stale key ownership while keeping input focus. */
  resetKeyOwnership(): void;
  /** Pause overlay pushes and exit input while hidden; refresh screen with latest state when shown. */
  setVisible(visible: boolean): void;
  /** Partially update appearance after validating input. Changing theme updates only model color-resolution theme colors without altering screen content. */
  setAppearance(update: TerminalAppearanceUpdate): void;
  /**
   * Change only the default background color (cells without an explicit background) without rebuilding terminal state or clearing the screen.
   * Used when pane cards switch surface by focus (Decision 0023); color must be `#rgb` / `#rrggbb`.
   */
  setSurface(color: string): void;
  /**
   * Local echo prediction (SIGO-191): under high latency, host computes predicted characters to overlay and hands them to the external renderer to draw with prediction style; null clears.
   * Effective only with an external renderer (existing Canvas renderer does not draw predictions).
   */
  setPrediction(prediction: TerminalPrediction | null): void;
  getScroll(): TerminalScroll;
  /** Set viewport row offset from bottom; clamped to [0, scrollbackLength] when out of range. */
  scrollTo(offset: number): void;
  /** Currently selected text; empty string when there is no selection. */
  getSelection(): string;
  clearSelection(): void;
  /**
   * Scrollback search (SIGO-192): asks the host to search history and screen (ASCII case-insensitive), highlights matches in viewport, and scrolls the newest active match into view.
   * Results refresh as output continues. Empty string is equivalent to {@link clearSearch}.
   */
  search(query: string, options?: TerminalViewSearchOptions): Promise<TerminalSearchState>;
  searchAvailable(): boolean;
  updateSearchAvailability(): void;
  /** Move to next (`1`, older) or previous (`-1`, newer) match and scroll into view, wrapping around ends. */
  searchStep(direction: 1 | -1): TerminalSearchState;
  retrySearchPage(): void;
  /** End search and clear highlights. */
  clearSearch(): void;
  on<K extends keyof TerminalViewEvents>(
    type: K,
    listener: (payload: TerminalViewEvents[K]) => void,
  ): () => void;
  dispose(): void;
}

/** Terminal columns and rows must be positive integers (input validation for view constructor and resize). */
export function assertTerminalGrid(cols: number, rows: number): void {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    throw new RangeError(`Terminal columns and rows must be positive integers: ${cols}×${rows}`);
  }
}

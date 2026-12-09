import { ScreenReaderLayer } from "./a11y/screen-reader.ts";
import type { TerminalAppearanceUpdate } from "./appearance.ts";
import { Emitter } from "./emitter.ts";
import { buildOverlay } from "./external-overlay.ts";
import type { CreateInputBackend } from "./input/backend.ts";
import { createTextareaBackend } from "./input/textarea-backend.ts";
import type { ExternalTerminalModel, TerminalPrediction } from "./model.ts";
import { PointerController } from "./pointer/controller.ts";
import { metricsOnlyPaint } from "./pointer/paint.ts";
import {
  assertTerminalGrid,
  type TerminalHistoryScrollBlock,
  type TerminalScroll,
  type TerminalSearchState,
  type TerminalView,
  type TerminalViewEvents,
  type TerminalViewSearchOptions,
  type TerminalViewHost,
  type TerminalViewOptions,
} from "./view-api.ts";
import { ViewAppearance } from "./view-appearance.ts";
import { ViewGestures } from "./view-gestures.ts";
import { ViewInput } from "./view-input.ts";
import { ViewLayers } from "./view-layers.ts";
import type { LayerFrame } from "./view-layers.ts";
import { ViewLoop } from "./view-loop.ts";
import { ViewRenderer } from "./view-renderer.ts";
import { ScrollPosition } from "./view-scroll.ts";
import { ViewSearch } from "./view-search.ts";

// Terminal view (ADR-0013 / ADR-0018): reads terminal state from the host-provided screen model (ADR-0028) and delegates drawing to the Rust renderer in a Worker;
// the view manages only input, pointer, and screen-reader layers, pushing appearance and interaction overlays to the renderer (no local VT parser or main-thread canvas since SIGO-187).
// Responsibilities live in view-input / view-scroll / view-search / view-look / view-renderer / view-layers / view-gestures / view-loop.

export function mountTerminalView(host: HTMLElement, options: TerminalViewOptions): TerminalView {
  return new View(host, options, createTextareaBackend);
}

class View implements TerminalView {
  readonly #events = new Emitter<TerminalViewEvents>();
  readonly #root: HTMLDivElement;
  /** Container handed to the renderer (renderer creates/swaps canvases inside it). Pointer layer maps coordinates against it. */
  readonly #screen: HTMLDivElement;
  readonly #input: ViewInput;
  readonly #pointer: PointerController;
  /** Host provides a unified native scroll area (SIGO-195): disable the engine's own history wheel and scrollbar. */
  readonly #externalScroll: boolean;
  /** Last observed scrollback range and block reason, notifying host only when changed. */
  #lastScrollback = 0;
  #lastHistoryScrollBlock: TerminalHistoryScrollBlock | undefined;
  /** Screen model (local presentation path reads from the screen SAB). */
  readonly #terminal: ExternalTerminalModel;
  readonly #renderer: ViewRenderer;
  readonly #look: ViewAppearance;
  readonly #gestures: ViewGestures;
  #cols: number;
  #rows: number;
  readonly #host: TerminalViewHost | undefined;
  readonly #scroll: ScrollPosition;
  readonly #search: ViewSearch;
  readonly #layers: ViewLayers;
  readonly #loop: ViewLoop;
  #disposed = false;
  /** Screen-reader layer (SIGO-188): hidden DOM mirror of visible lines and throttled output announcements, excluded from drawing. */
  readonly #reader: ScreenReaderLayer;

  constructor(host: HTMLElement, options: TerminalViewOptions, createInput: CreateInputBackend) {
    assertTerminalGrid(options.cols, options.rows);
    this.#cols = options.cols;
    this.#rows = options.rows;
    this.#externalScroll = options.externalScroll ?? false;
    this.#terminal = options.model;
    this.#host = options.host;
    this.#lastScrollback = this.#scrollbackLength();
    this.#lastHistoryScrollBlock = this.historyScrollBlocked;

    this.#root = document.createElement("div");
    this.#root.dataset["terminalView"] = "";
    Object.assign(this.#root.style, {
      position: "relative",
      width: "max-content",
      height: "max-content",
    } satisfies Partial<CSSStyleDeclaration>);
    this.#screen = document.createElement("div");
    this.#screen.style.display = "block";
    this.#root.append(this.#screen);
    host.append(this.#root);

    this.#input = new ViewInput(
      {
        shouldHandleKey: options.shouldHandleKey,
        allowHostKey: options.allowHostKey,
        legacyEdit: options.legacyEdit,
        legacyEditingAvailable: () => this.#terminal.kittyKeyboardFlags === 0,
        optionMode: options.optionMode,
        optionKey: options.optionKey,
        optionSideObserved: options.optionSideObserved,
        bracketedPaste: () => this.#terminal.hasBracketedPaste(),
        reportsAllKeys: () => (this.#terminal.kittyKeyboardFlags & 8) !== 0,
        scrolledBack: () => this.#scroll.scrolledBack,
        returnToBottom: () => {
          this.#scroll.stop();
          this.#scroll.setOffset(0);
        },
        placeCaret: () => this.#placeCaret(),
        overlayChanged: () => this.#layers.publish(this.#layerFrame()),
        emitInput: (input) => this.#events.emit("input", input),
        rejectPaste: (reason) => this.#events.emit("pasteRejected", reason),
        emitFocus: (focused) => this.#events.emit("focus", focused),
        focusChanged: () => {
          if (!this.#loop.visible) return;
          this.#syncRenderer();
          this.#loop.request();
        },
      },
      this.#root,
      options.label ?? "Terminal input",
      createInput,
    );
    this.#input.element.tabIndex = options.inputTabIndex ?? 0;

    this.#renderer = new ViewRenderer(options.renderer, this.#screen);
    this.#look = new ViewAppearance(this.#renderer, this.#terminal, options.appearance);
    this.#input.setFont(this.#look.appearance.fontFamily, this.#look.appearance.fontSize);
    options.renderer.attach(this.#screen);
    this.#syncRenderer();

    this.#scroll = new ScrollPosition({
      scrollbackLength: () => this.#scrollbackLength(),
      offsetChanged: () => {
        this.#pointer.onScroll();
        this.#reader.invalidate();
        this.#loop.request();
        this.#events.emit("scroll", this.getScroll());
      },
      fractionChanged: () => {
        this.#pointer.onScroll();
        this.#loop.request();
      },
      requestRender: () => this.#loop.request(),
    });

    this.#pointer = new PointerController({
      root: this.#root,
      canvas: this.#screen,
      input: this.#input.element,
      inputComposing: () => this.#input.isComposing(),
      paint: metricsOnlyPaint(() => this.#look.cell),
      terminal: () => this.#terminal,
      historyScrollbackLength: () => this.#scrollbackLength(),
      offset: () => this.#scroll.offset,
      fraction: () => this.#scroll.fraction,
      setOffset: (offset) => this.#scroll.setOffset(offset),
      rows: () => this.#rows,
      cols: () => this.#cols,
      focusInput: () => this.#input.focus(),
      placeCaret: () => this.#placeCaret(),
      requestRender: () => this.#loop.request(),
      emitSelection: (text) => this.#events.emit("selection", text),
      emitMouse: (mouse) => this.#events.emit("input", { kind: "mouse", data: "", mouse }),
      fileLinks: options.fileLinks,
      externalScroll: this.#externalScroll,
      ...(options.screenClick && { screenClick: options.screenClick }),
    });

    this.#layers = new ViewLayers(options.renderer);
    this.#search = new ViewSearch({
      host: this.#host,
      disposed: () => this.#disposed,
      offset: () => this.#scroll.offset,
      fraction: () => this.#scroll.fraction,
      rows: () => this.#rows,
      cols: () => this.#cols,
      scrollbackLength: () => this.#terminal.getScrollbackLength(),
      jump: (offset) => {
        this.#scroll.stop();
        this.#scroll.setOffset(offset);
      },
      changed: (state) => {
        if (this.#loop.visible) this.#layers.publish(this.#layerFrame());
        this.#loop.request();
        this.#events.emit("search", state);
      },
    });

    this.#reader = new ScreenReaderLayer(this.#root, {
      terminal: () => this.#terminal,
      cols: () => this.#cols,
      rows: () => this.#rows,
      offset: () => this.#scroll.offset,
    });
    this.#events.on("input", (input) => {
      if (input.kind === "key" || input.kind === "text") this.#reader.noteTyped(input.data);
    });

    this.#gestures = new ViewGestures(this.#root, {
      pointer: this.#pointer,
      scroll: this.#scroll,
      cellHeight: () => this.#look.cell.height,
      rows: () => this.#rows,
      focusInput: () => this.#input.focus(),
      historyScrollBlocked: () => this.historyScrollBlocked,
      wheelArrow: (code) => this.#input.wheelArrow(code),
      externalScroll: this.#externalScroll,
    });
    this.#loop = new ViewLoop({
      disposed: () => this.#disposed,
      step: (now) => this.#scroll.step(now),
      draw: () => this.#draw(),
      setReaderVisible: (visible) => this.#reader.setVisible(visible),
    });
    this.#loop.request();
  }

  get cols(): number {
    return this.#cols;
  }

  get rows(): number {
    return this.#rows;
  }

  get alternateScreen(): boolean {
    return this.#terminal.isAlternateScreen();
  }

  get historyScrollBlocked(): TerminalHistoryScrollBlock | undefined {
    return this.alternateScreen ? "alternate-screen" : undefined;
  }

  get cellSize(): { readonly width: number; readonly height: number } {
    const { width, height } = this.#look.cell;
    return { width, height };
  }

  refresh(options?: "snapshot" | { readonly frame?: "snapshot"; readonly search?: boolean }): void {
    const { frame, search = true } = options === "snapshot" ? { frame: options } : (options ?? {});
    this.#assertOpen();
    const block = this.historyScrollBlocked;
    if ((block === "alternate-screen") !== (this.#lastHistoryScrollBlock === "alternate-screen"))
      this.#search.resetForScreen();
    const scrollback = this.#scrollbackLength();
    const previousOffset = this.#scroll.offset;
    if (block) {
      this.#scroll.stop();
      this.#scroll.setOffset(0);
    }
    // Follow newly added history lines when scrolled back. When mode changes, update the external viewport's scroll range even if already at the bottom.
    this.#scroll.followScrollback(scrollback);
    if (scrollback !== this.#lastScrollback || block !== this.#lastHistoryScrollBlock) {
      this.#lastScrollback = scrollback;
      this.#lastHistoryScrollBlock = block;
      if (previousOffset === this.#scroll.offset) this.#events.emit("scroll", this.getScroll());
    }
    if (search && this.#search.active) this.#search.scheduleRefresh();
    this.#reader.invalidate(frame);
    this.#pointer.refresh();
    if (this.#loop.visible) {
      // Renderer draws on its own from the same screen SAB: update input box and layers immediately (same task as frame) instead of waiting for next frame.
      const layers = this.#layerFrame();
      this.#placeCaret();
      this.#layers.publish(layers, frame === "snapshot");
    }
    this.#loop.request();
  }

  overlayForGrid(cols: number, rows: number, cursor: { x: number; y: number }, alternate: boolean) {
    const offset = alternate ? 0 : this.#scroll.offset;
    const preedit = this.#input.preedit;
    return buildOverlay({
      terminal: this.#terminal,
      cols,
      rows,
      offset,
      cellWidth: this.cellSize.width,
      cellHeight: this.cellSize.height,
      fraction: alternate ? 0 : this.#scroll.fraction,
      selection: null,
      link: null,
      scrollbarOpacity: 0,
      preedit: preedit ? { value: preedit, col: cursor.x, row: cursor.y + offset } : null,
    });
  }

  resize(cols: number, rows: number): void {
    this.#assertOpen();
    assertTerminalGrid(cols, rows);
    if (cols === this.#cols && rows === this.#rows) return;
    this.#cols = cols;
    this.#rows = rows;
    this.#pointer.reset();
    this.#scroll.setOffset(this.#scroll.offset);
    this.#syncRenderer();
    this.#reader.reset();
    this.#search.scheduleRefresh();
    this.#loop.request();
  }

  get pasteBlocked() {
    return this.#input.pasteBlocked;
  }

  get pasteMode() {
    return this.#input.pasteMode;
  }

  paste(text: string) {
    this.#assertOpen();
    return this.#input.paste(text);
  }

  tapKey(event: KeyboardEvent, { enhancedOnly = false } = {}): boolean {
    this.#assertOpen();
    // Legacy encoding can turn a Super chord into an ordinary printable key.
    if (enhancedOnly && this.#terminal.kittyKeyboardFlags === 0) return false;
    return this.#input.tapKey(event);
  }

  setInputEnabled(enabled: boolean): void {
    this.#assertOpen();
    this.#input.setEnabled(enabled);
  }

  focus(): void {
    this.#assertOpen();
    this.#input.focus();
  }

  cancelComposition(): void {
    if (!this.#disposed) this.#input.cancelComposition();
  }

  blur(): void {
    this.#assertOpen();
    this.#input.blur();
  }

  hasFocus(): boolean {
    return !this.#disposed && this.#input.hasFocus();
  }

  isComposing(): boolean {
    return !this.#disposed && this.#input.isComposing();
  }

  resetKeyOwnership(): void {
    if (!this.#disposed) this.#input.resetKeyOwnership();
  }

  setVisible(visible: boolean): void {
    this.#assertOpen();
    if (!visible) {
      this.#search.clear();
      this.#pointer.onScroll();
    }
    this.#input.setVisible(visible);
    this.#loop.setVisible(visible);
  }

  setAppearance(input: TerminalAppearanceUpdate): void {
    this.#assertOpen();
    const change = this.#look.update(input);
    if (!change.changed) return;
    const { appearance } = this.#look;
    if (change.fontChanged) this.#input.setFont(appearance.fontFamily, appearance.fontSize);
    this.#syncRenderer();
    this.#loop.request();
  }

  setSurface(color: string): void {
    this.#assertOpen();
    // Change only the renderer default background color: empty cells and cells without an explicit background follow it while screen content stays intact.
    if (this.#look.setSurface(color)) this.#syncRenderer();
  }

  setPrediction(prediction: TerminalPrediction | null): void {
    this.#assertOpen();
    this.#layers.setPrediction(prediction);
    // Push in the same task as the new frame so prediction retracts on the confirmed-echo frame without flicker.
    if (this.#loop.visible) this.#layers.publish(this.#layerFrame());
  }

  getScroll(): TerminalScroll {
    return { offset: this.#scroll.offset, scrollbackLength: this.#scrollbackLength() };
  }

  scrollTo(offset: number): void {
    this.#assertOpen();
    if (!Number.isFinite(offset)) throw new RangeError(`Scroll offset must be finite: ${offset}`);
    this.#scroll.stop();
    const before = this.#scroll.offset;
    this.#scroll.setOffset(Math.round(offset));
    // The host shifts the pane origin in this same task and the surface redraws it at once; rows a frame late jump a full line.
    if (this.#scroll.offset !== before && this.#loop.visible)
      this.#layers.publish(this.#layerFrame());
  }

  async search(query: string, options?: TerminalViewSearchOptions): Promise<TerminalSearchState> {
    this.#assertOpen();
    return this.#search.search(query, options);
  }

  searchAvailable(): boolean {
    return this.#search.available;
  }

  updateSearchAvailability(): void {
    if (this.#disposed) return;
    this.#search.updateAvailability();
    this.#events.emit("searchAvailability", this.#search.available);
  }

  searchStep(direction: 1 | -1): TerminalSearchState {
    this.#assertOpen();
    return this.#search.step(direction);
  }

  retrySearchPage(): void {
    this.#assertOpen();
    this.#search.retryPage();
  }

  clearSearch(): void {
    this.#assertOpen();
    this.#search.clear();
  }

  getSelection(): string {
    return this.#disposed ? "" : this.#pointer.getSelection();
  }

  clearSelection(): void {
    this.#assertOpen();
    this.#pointer.clearSelection();
  }

  on<K extends keyof TerminalViewEvents>(
    type: K,
    listener: (payload: TerminalViewEvents[K]) => void,
  ): () => void {
    return this.#events.on(type, listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#search.dispose();
    this.#loop.cancel();
    this.#gestures.dispose();
    this.#pointer.dispose();
    this.#reader.dispose();
    this.#input.dispose();
    this.#root.remove();
    this.#events.clear();
  }

  #assertOpen() {
    if (this.#disposed) throw new Error("Terminal view has been disposed");
  }

  #scrollbackLength() {
    return this.#disposed || this.historyScrollBlocked ? 0 : this.#terminal.getScrollbackLength();
  }

  /** Push appearance to the renderer and size container CSS dimensions to cell metrics. */
  #syncRenderer() {
    this.#look.configure(this.#cols, this.#rows, this.#input.focused);
  }

  /** Layer state for one frame. */
  #layerFrame(): LayerFrame {
    const { selection, link } = this.#pointer.layers();
    return {
      terminal: this.#terminal,
      cols: this.#cols,
      rows: this.#rows,
      cell: this.#look.cell,
      offset: this.#scroll.offset,
      fraction: this.#scroll.fraction,
      selection,
      link,
      preedit: this.#input.preedit,
      matches: this.#search.viewportMatches(),
    };
  }

  /** Per frame: renderer draws screen content in Worker; main thread only tracks cursor with the input box and pushes interaction layers (cursor blink is also owned by renderer). */
  #draw() {
    if (this.#disposed) return;
    this.#layers.nextScrollbarOpacity(this.#pointer.scrollbarFrame().opacity);
    const frame = this.#layerFrame();
    this.#placeCaret();
    this.#layers.publish(frame);
  }

  /** Keep input box aligned with the real cursor (even when cursor is hidden by the program); renderer draws preedit at cursor cell (overlay). */
  #placeCaret() {
    this.#input.followCursor(
      this.#terminal.getCursor(),
      this.#look.cell,
      this.#scroll.offset,
      this.#scroll.fraction,
      this.#pointer.holdsCaret,
    );
  }
}

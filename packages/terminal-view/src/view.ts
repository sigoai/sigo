import type { TerminalAppearanceUpdate } from "./appearance.ts";
import { buildOverlay } from "./external-overlay.ts";
import type { CreateInputBackend } from "./input/backend.ts";
import { createTextareaBackend } from "./input/textarea-backend.ts";
import type { TerminalPrediction } from "./model.ts";
import {
  assertTerminalGrid,
  type TerminalScroll,
  type TerminalSearchState,
  type TerminalView,
  type TerminalViewEvents,
  type TerminalViewSearchOptions,
  type TerminalViewOptions,
} from "./view-api.ts";
import { ViewBase } from "./view-base.ts";

// Terminal view (ADR-0013 / ADR-0018): reads terminal state from the host-provided screen model (ADR-0028) and delegates drawing to the Rust renderer in a Worker;
// the view manages only input, pointer, and screen-reader layers, pushing appearance and interaction overlays to the renderer (no local VT parser or main-thread canvas since SIGO-187).
// Responsibilities live in view-base (state and component wiring), view-input / view-scroll / view-search / view-look / view-renderer / view-layers / view-gestures / view-loop.

export function mountTerminalView(host: HTMLElement, options: TerminalViewOptions): TerminalView {
  return new View(host, options, createTextareaBackend);
}

class View extends ViewBase implements TerminalView {
  constructor(host: HTMLElement, options: TerminalViewOptions, createInput: CreateInputBackend) {
    super(host, options, createInput);
  }

  get cols(): number {
    return this.gridCols;
  }

  get rows(): number {
    return this.gridRows;
  }

  get alternateScreen(): boolean {
    return this.terminal.isAlternateScreen();
  }

  get cellSize(): { readonly width: number; readonly height: number } {
    const { width, height } = this.look.cell;
    return { width, height };
  }

  refresh(options?: "snapshot" | { readonly frame?: "snapshot"; readonly search?: boolean }): void {
    const { frame, search = true } = options === "snapshot" ? { frame: options } : (options ?? {});
    this.assertOpen();
    const block = this.historyScrollBlocked;
    if ((block === "alternate-screen") !== (this.lastHistoryScrollBlock === "alternate-screen"))
      this.searchView.resetForScreen();
    const scrollback = this.scrollbackLength();
    const previousOffset = this.scroll.offset;
    if (block) {
      this.scroll.stop();
      this.scroll.setOffset(0);
    }
    // Follow newly added history lines when scrolled back. When mode changes, update the external viewport's scroll range even if already at the bottom.
    this.scroll.followScrollback(scrollback);
    if (scrollback !== this.lastScrollback || block !== this.lastHistoryScrollBlock) {
      this.lastScrollback = scrollback;
      this.lastHistoryScrollBlock = block;
      if (previousOffset === this.scroll.offset) this.events.emit("scroll", this.getScroll());
    }
    if (search && this.searchView.active) this.searchView.scheduleRefresh();
    this.reader.invalidate(frame);
    this.pointer.refresh();
    if (this.loop.visible) {
      // Renderer draws on its own from the same screen SAB: update input box and layers immediately (same task as frame) instead of waiting for next frame.
      const layers = this.layerFrame();
      this.placeCaret();
      this.layers.publish(layers, frame === "snapshot");
    }
    this.loop.request();
  }

  overlayForGrid(cols: number, rows: number, cursor: { x: number; y: number }, alternate: boolean) {
    const offset = alternate ? 0 : this.scroll.offset;
    const preedit = this.input.preedit;
    return buildOverlay({
      terminal: this.terminal,
      cols,
      rows,
      offset,
      cellWidth: this.cellSize.width,
      cellHeight: this.cellSize.height,
      fraction: alternate ? 0 : this.scroll.fraction,
      selection: null,
      link: null,
      scrollbarOpacity: 0,
      preedit: preedit ? { value: preedit, col: cursor.x, row: cursor.y + offset } : null,
    });
  }

  resize(cols: number, rows: number): void {
    this.assertOpen();
    assertTerminalGrid(cols, rows);
    if (cols === this.gridCols && rows === this.gridRows) return;
    this.gridCols = cols;
    this.gridRows = rows;
    this.pointer.reset();
    this.scroll.setOffset(this.scroll.offset);
    this.syncRenderer();
    this.reader.reset();
    this.searchView.scheduleRefresh();
    this.loop.request();
  }

  get pasteBlocked() {
    return this.input.pasteBlocked;
  }

  get pasteMode() {
    return this.input.pasteMode;
  }

  paste(text: string) {
    this.assertOpen();
    return this.input.paste(text);
  }

  tapKey(event: KeyboardEvent, { enhancedOnly = false } = {}): boolean {
    this.assertOpen();
    // Legacy encoding can turn a Super chord into an ordinary printable key.
    if (enhancedOnly && this.terminal.kittyKeyboardFlags === 0) return false;
    return this.input.tapKey(event);
  }

  setInputEnabled(enabled: boolean): void {
    this.assertOpen();
    this.input.setEnabled(enabled);
  }

  focus(): void {
    this.assertOpen();
    this.input.focus();
  }

  cancelComposition(): void {
    if (!this.disposed) this.input.cancelComposition();
  }

  blur(): void {
    this.assertOpen();
    this.input.blur();
  }

  hasFocus(): boolean {
    return !this.disposed && this.input.hasFocus();
  }

  isComposing(): boolean {
    return !this.disposed && this.input.isComposing();
  }

  resetKeyOwnership(): void {
    if (!this.disposed) this.input.resetKeyOwnership();
  }

  setVisible(visible: boolean): void {
    this.assertOpen();
    if (!visible) {
      this.searchView.clear();
      this.pointer.onScroll();
    }
    this.input.setVisible(visible);
    this.loop.setVisible(visible);
  }

  setAppearance(input: TerminalAppearanceUpdate): void {
    this.assertOpen();
    const change = this.look.update(input);
    if (!change.changed) return;
    const { appearance } = this.look;
    if (change.fontChanged) this.input.setFont(appearance.fontFamily, appearance.fontSize);
    this.syncRenderer();
    this.loop.request();
  }

  setSurface(color: string): void {
    this.assertOpen();
    // Change only the renderer default background color: empty cells and cells without an explicit background follow it while screen content stays intact.
    if (this.look.setSurface(color)) this.syncRenderer();
  }

  setPrediction(prediction: TerminalPrediction | null): void {
    this.assertOpen();
    this.layers.setPrediction(prediction);
    // Push in the same task as the new frame so prediction retracts on the confirmed-echo frame without flicker.
    if (this.loop.visible) this.layers.publish(this.layerFrame());
  }

  getScroll(): TerminalScroll {
    return { offset: this.scroll.offset, scrollbackLength: this.scrollbackLength() };
  }

  scrollTo(offset: number): void {
    this.assertOpen();
    if (!Number.isFinite(offset)) throw new RangeError(`Scroll offset must be finite: ${offset}`);
    this.scroll.stop();
    const before = this.scroll.offset;
    this.scroll.setOffset(Math.round(offset));
    // The host shifts the pane origin in this same task and the surface redraws it at once; rows a frame late jump a full line.
    if (this.scroll.offset !== before && this.loop.visible) this.layers.publish(this.layerFrame());
  }

  async search(query: string, options?: TerminalViewSearchOptions): Promise<TerminalSearchState> {
    this.assertOpen();
    return this.searchView.search(query, options);
  }

  searchAvailable(): boolean {
    return this.searchView.available;
  }

  updateSearchAvailability(): void {
    if (this.disposed) return;
    this.searchView.updateAvailability();
    this.events.emit("searchAvailability", this.searchView.available);
  }

  searchStep(direction: 1 | -1): TerminalSearchState {
    this.assertOpen();
    return this.searchView.step(direction);
  }

  retrySearchPage(): void {
    this.assertOpen();
    this.searchView.retryPage();
  }

  clearSearch(): void {
    this.assertOpen();
    this.searchView.clear();
  }

  getSelection(): string {
    return this.disposed ? "" : this.pointer.getSelection();
  }

  clearSelection(): void {
    this.assertOpen();
    this.pointer.clearSelection();
  }

  on<K extends keyof TerminalViewEvents>(
    type: K,
    listener: (payload: TerminalViewEvents[K]) => void,
  ): () => void {
    return this.events.on(type, listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.searchView.dispose();
    this.loop.cancel();
    this.gestures.dispose();
    this.pointer.dispose();
    this.reader.dispose();
    this.input.dispose();
    this.root.remove();
    this.events.clear();
  }
}

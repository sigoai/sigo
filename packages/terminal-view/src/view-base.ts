import { ScreenReaderLayer } from "./a11y/screen-reader.ts";
import { Emitter } from "./emitter.ts";
import type { CreateInputBackend } from "./input/backend.ts";
import type { ExternalTerminalModel } from "./model.ts";
import { PointerController } from "./pointer/controller.ts";
import { metricsOnlyPaint } from "./pointer/paint.ts";
import {
  assertTerminalGrid,
  type TerminalHistoryScrollBlock,
  type TerminalViewEvents,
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

/** State and component wiring shared by the terminal view API surface (view.ts). */
export abstract class ViewBase {
  protected readonly events: Emitter<TerminalViewEvents> = new Emitter<TerminalViewEvents>();
  protected readonly root: HTMLDivElement;
  /** Container handed to the renderer (renderer creates/swaps canvases inside it). Pointer layer maps coordinates against it. */
  protected readonly screen: HTMLDivElement;
  protected readonly input: ViewInput;
  protected readonly pointer: PointerController;
  /** Host provides a unified native scroll area (SIGO-195): disable the engine's own history wheel and scrollbar. */
  protected readonly externalScroll: boolean;
  /** Last observed scrollback range and block reason, notifying host only when changed. */
  protected lastScrollback = 0;
  protected lastHistoryScrollBlock: TerminalHistoryScrollBlock | undefined;
  /** Screen model (local presentation path reads from the screen SAB). */
  protected readonly terminal: ExternalTerminalModel;
  protected readonly renderer: ViewRenderer;
  protected readonly look: ViewAppearance;
  protected readonly gestures: ViewGestures;
  protected gridCols: number;
  protected gridRows: number;
  protected readonly host: TerminalViewHost | undefined;
  protected readonly scroll: ScrollPosition;
  protected readonly searchView: ViewSearch;
  protected readonly layers: ViewLayers;
  protected readonly loop: ViewLoop;
  protected disposed = false;
  /** Screen-reader layer (SIGO-188): hidden DOM mirror of visible lines and throttled output announcements, excluded from drawing. */
  protected readonly reader: ScreenReaderLayer;

  constructor(host: HTMLElement, options: TerminalViewOptions, createInput: CreateInputBackend) {
    assertTerminalGrid(options.cols, options.rows);
    this.gridCols = options.cols;
    this.gridRows = options.rows;
    this.externalScroll = options.externalScroll ?? false;
    this.terminal = options.model;
    this.host = options.host;
    this.lastScrollback = this.scrollbackLength();
    this.lastHistoryScrollBlock = this.historyScrollBlocked;

    this.root = document.createElement("div");
    this.root.dataset["terminalView"] = "";
    Object.assign(this.root.style, {
      position: "relative",
      width: "max-content",
      height: "max-content",
    } satisfies Partial<CSSStyleDeclaration>);
    this.screen = document.createElement("div");
    this.screen.style.display = "block";
    this.root.append(this.screen);
    host.append(this.root);

    this.input = new ViewInput(
      {
        shouldHandleKey: options.shouldHandleKey,
        allowHostKey: options.allowHostKey,
        legacyEdit: options.legacyEdit,
        legacyEditingAvailable: () => this.terminal.kittyKeyboardFlags === 0,
        optionMode: options.optionMode,
        optionKey: options.optionKey,
        optionSideObserved: options.optionSideObserved,
        bracketedPaste: () => this.terminal.hasBracketedPaste(),
        reportsAllKeys: () => (this.terminal.kittyKeyboardFlags & 8) !== 0,
        scrolledBack: () => this.scroll.scrolledBack,
        returnToBottom: () => {
          this.scroll.stop();
          this.scroll.setOffset(0);
        },
        placeCaret: () => this.placeCaret(),
        overlayChanged: () => this.layers.publish(this.layerFrame()),
        emitInput: (input) => this.events.emit("input", input),
        rejectPaste: (reason) => this.events.emit("pasteRejected", reason),
        emitFocus: (focused) => this.events.emit("focus", focused),
        focusChanged: () => {
          if (!this.loop.visible) return;
          this.syncRenderer();
          this.loop.request();
        },
      },
      this.root,
      options.label ?? "Terminal input",
      createInput,
    );
    this.input.element.tabIndex = options.inputTabIndex ?? 0;

    this.renderer = new ViewRenderer(options.renderer, this.screen);
    this.look = new ViewAppearance(this.renderer, this.terminal, options.appearance);
    this.input.setFont(this.look.appearance.fontFamily, this.look.appearance.fontSize);
    options.renderer.attach(this.screen);
    this.syncRenderer();

    this.scroll = new ScrollPosition({
      scrollbackLength: () => this.scrollbackLength(),
      offsetChanged: () => {
        this.pointer.onScroll();
        this.reader.invalidate();
        this.loop.request();
        this.events.emit("scroll", {
          offset: this.scroll.offset,
          scrollbackLength: this.scrollbackLength(),
        });
      },
      fractionChanged: () => {
        this.pointer.onScroll();
        this.loop.request();
      },
      requestRender: () => this.loop.request(),
    });

    this.pointer = new PointerController({
      root: this.root,
      canvas: this.screen,
      input: this.input.element,
      inputComposing: () => this.input.isComposing(),
      paint: metricsOnlyPaint(() => this.look.cell),
      terminal: () => this.terminal,
      historyScrollbackLength: () => this.scrollbackLength(),
      offset: () => this.scroll.offset,
      fraction: () => this.scroll.fraction,
      setOffset: (offset) => this.scroll.setOffset(offset),
      rows: () => this.gridRows,
      cols: () => this.gridCols,
      focusInput: () => this.input.focus(),
      placeCaret: () => this.placeCaret(),
      requestRender: () => this.loop.request(),
      emitSelection: (text) => this.events.emit("selection", text),
      emitMouse: (mouse) => this.events.emit("input", { kind: "mouse", data: "", mouse }),
      fileLinks: options.fileLinks,
      externalScroll: this.externalScroll,
      ...(options.screenClick && { screenClick: options.screenClick }),
    });

    this.layers = new ViewLayers(options.renderer);
    this.searchView = new ViewSearch({
      host: this.host,
      disposed: () => this.disposed,
      offset: () => this.scroll.offset,
      fraction: () => this.scroll.fraction,
      rows: () => this.gridRows,
      cols: () => this.gridCols,
      scrollbackLength: () => this.terminal.getScrollbackLength(),
      jump: (offset) => {
        this.scroll.stop();
        this.scroll.setOffset(offset);
      },
      changed: (state) => {
        if (this.loop.visible) this.layers.publish(this.layerFrame());
        this.loop.request();
        this.events.emit("search", state);
      },
    });

    this.reader = new ScreenReaderLayer(this.root, {
      terminal: () => this.terminal,
      cols: () => this.gridCols,
      rows: () => this.gridRows,
      offset: () => this.scroll.offset,
    });
    this.events.on("input", (input) => {
      if (input.kind === "key" || input.kind === "text") this.reader.noteTyped(input.data);
    });

    this.gestures = new ViewGestures(this.root, {
      pointer: this.pointer,
      scroll: this.scroll,
      cellHeight: () => this.look.cell.height,
      rows: () => this.gridRows,
      focusInput: () => this.input.focus(),
      historyScrollBlocked: () => this.historyScrollBlocked,
      wheelArrow: (code) => this.input.wheelArrow(code),
      externalScroll: this.externalScroll,
    });
    this.loop = new ViewLoop({
      disposed: () => this.disposed,
      step: (now) => this.scroll.step(now),
      draw: () => this.draw(),
      setReaderVisible: (visible) => this.reader.setVisible(visible),
    });
    this.loop.request();
  }

  protected abstract get alternateScreen(): boolean;

  get historyScrollBlocked(): TerminalHistoryScrollBlock | undefined {
    return this.alternateScreen ? "alternate-screen" : undefined;
  }

  protected assertOpen(): void {
    if (this.disposed) throw new Error("Terminal view has been disposed");
  }

  protected scrollbackLength(): number {
    return this.disposed || this.historyScrollBlocked ? 0 : this.terminal.getScrollbackLength();
  }

  /** Push appearance to the renderer and size container CSS dimensions to cell metrics. */
  protected syncRenderer(): void {
    this.look.configure(this.gridCols, this.gridRows, this.input.focused);
  }

  /** Layer state for one frame. */
  protected layerFrame(): LayerFrame {
    const { selection, link } = this.pointer.layers();
    return {
      terminal: this.terminal,
      cols: this.gridCols,
      rows: this.gridRows,
      cell: this.look.cell,
      offset: this.scroll.offset,
      fraction: this.scroll.fraction,
      selection,
      link,
      preedit: this.input.preedit,
      matches: this.searchView.viewportMatches(),
    };
  }

  /** Per frame: renderer draws screen content in Worker; main thread only tracks cursor with the input box and pushes interaction layers (cursor blink is also owned by renderer). */
  protected draw(): void {
    if (this.disposed) return;
    this.layers.nextScrollbarOpacity(this.pointer.scrollbarFrame().opacity);
    const frame = this.layerFrame();
    this.placeCaret();
    this.layers.publish(frame);
  }

  /** Keep input box aligned with the real cursor (even when cursor is hidden by the program); renderer draws preedit at cursor cell (overlay). */
  protected placeCaret(): void {
    this.input.followCursor(
      this.terminal.getCursor(),
      this.look.cell,
      this.scroll.offset,
      this.scroll.fraction,
      this.pointer.holdsCaret,
    );
  }
}

import {
  loadBindings,
  type RendererBackend,
  type TerminalRenderer,
} from "@sigo/terminal-engine/bindings";
import { INFO } from "@sigo/terminal-engine/layout";

import { recordDrawnRows } from "./screen-probe.ts";
import type { CaretRect, Preedit } from "./terminal-input.ts";
import type { CellSize, PointerPlace } from "./terminal-pointer.ts";
import type { TerminalScreen, TerminalWindow } from "./terminal-port.ts";

export interface TerminalLook {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly foreground: number;
  readonly background: number;
  readonly cursor: number;
  readonly palette: readonly number[];
}

/** Where the window is in the output. */
export interface TerminalPosition {
  readonly atLatest: boolean;
  readonly atEarliest: boolean;
}

/** What fits in the container, and the size of one cell in device pixels. */
export interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/** The lines on the canvas. */
export interface VisibleLines {
  readonly top: number;
  readonly rows: number;
  readonly cols: number;
}

interface SurfaceEvents {
  window(window: TerminalWindow): void;
  drawn(): void;
  /** A new canvas needs every row. */
  redraw(): void;
  moved(position: TerminalPosition): void;
  /** The container or the font changed size. */
  measured(grid: TerminalGrid): void;
  /** Where the cursor's cell is, while the terminal has the keyboard. */
  caret(rect: CaretRect): void;
  /** Set what is marked on these lines; they are drawn next. */
  mark(renderer: TerminalRenderer, lines: VisibleLines): void;
  /** The GPU failed several times in a row. */
  failed(): void;
}

const MAX_FAILURES = 3;

/**
 * Draws one terminal in a native scroll container: a spacer as tall as the whole output, and a
 * sticky canvas that holds the visible lines. Output is drawn when it arrives; only a second screen
 * in the same animation frame waits for that frame.
 */
export class TerminalSurface {
  readonly #host: HTMLElement;
  readonly #events: SurfaceEvents;
  readonly #spacer = document.createElement("div");
  readonly #abort = new AbortController();
  readonly #resizes: ResizeObserver;
  #backend: RendererBackend;
  #look: TerminalLook;
  #canvas: HTMLCanvasElement | undefined;
  #renderer: TerminalRenderer | undefined;
  /** Counts renderer replacements, so a slow one never overwrites a newer one. */
  #generation = 0;
  #failures = 0;
  #dpr = 1;
  #top = 0;
  #following = true;
  /** Stay at the same lines, also at the end of the output. */
  #held = false;
  #shown: (VisibleLines & Pick<TerminalScreen, "first" | "numbering">) | undefined;
  #drewThisFrame = false;
  #waiting: TerminalScreen | undefined;
  /** The renderer holds rows that are not on the canvas yet. */
  #undrawn = false;
  #focused = false;
  #preedit: Preedit | undefined;
  #cursor = { x: 0, y: 0 };

  constructor(
    host: HTMLElement,
    options: { backend: RendererBackend; look: TerminalLook; events: SurfaceEvents },
  ) {
    this.#host = host;
    this.#backend = options.backend;
    this.#look = options.look;
    this.#events = options.events;
    // Reduced motion gives every element a very short transition, and a height in transition still
    // measures as the old one. Following the output needs the new height at once.
    this.#spacer.className = "transition-none";
    host.replaceChildren(this.#spacer);
    host.addEventListener("scroll", () => this.#scrolled(), {
      passive: true,
      signal: this.#abort.signal,
    });
    this.#resizes = new ResizeObserver(() => {
      this.#place();
      if (this.#renderer && host.clientHeight > 0) this.#measure(this.#renderer);
    });
    this.#resizes.observe(host);
    void this.#replaceRenderer();
  }

  dispose(): void {
    this.#generation += 1;
    this.#abort.abort();
    this.#resizes.disconnect();
    this.#renderer?.free();
    this.#renderer = undefined;
    this.#host.replaceChildren();
  }

  setLook(look: TerminalLook): void {
    const sameFont =
      look.fontFamily === this.#look.fontFamily && look.fontSize === this.#look.fontSize;
    this.#look = look;
    if (!sameFont) {
      void this.#replaceRenderer();
      return;
    }
    if (!this.#renderer) return;
    this.#applyColors(this.#renderer);
    this.redraw();
  }

  setFocused(focused: boolean): void {
    this.#focused = focused;
    this.#renderer?.setFocused(focused);
    this.redraw();
  }

  setPreedit(preedit: Preedit): void {
    this.#preedit = preedit;
    this.#renderer?.setPreedit(preedit.text, preedit.start, preedit.length);
    this.redraw();
  }

  /** One cell in CSS pixels. */
  readonly cellSize = (): CellSize => ({
    cellWidth: (this.#renderer?.cellWidth ?? 0) / this.#dpr,
    cellHeight: this.#lineHeight(),
  });

  /** One cell in device pixels, whole as in `measured`. */
  deviceCell(): CellSize {
    const { cellWidth = 0, cellHeight = 0 } = this.#renderer ?? {};
    return { cellWidth: Math.round(cellWidth), cellHeight: Math.round(cellHeight) };
  }

  /** The cell at a point of the page, or the nearest one. */
  readonly place = (clientX: number, clientY: number): PointerPlace | undefined => {
    if (!this.#canvas || !this.#renderer || !this.#shown) return undefined;
    const { cellWidth, cellHeight } = this.#renderer;
    const { top, rows, cols } = this.#shown;
    const box = this.#canvas.getBoundingClientRect();
    const x = (clientX - box.left) * this.#dpr;
    const y = (clientY - box.top) * this.#dpr;
    const whole = this.deviceCell();
    return {
      x: (x / cellWidth) * whole.cellWidth,
      y: (y / cellHeight) * whole.cellHeight,
      line: top + nearestCell(y, cellHeight, rows),
      col: nearestCell(x, cellWidth, cols),
    };
  };

  /** Brings a line into view and stays there while output arrives. */
  readonly showLine = (line: number): void => {
    this.holdPosition(true);
    if (!this.#shown) return;
    const { top, rows, first } = this.#shown;
    if (line < top || line >= top + rows)
      this.#host.scrollTop = (line - first - Math.floor(rows / 2)) * this.#lineHeight();
    this.#place();
  };

  readonly holdPosition = (held: boolean): void => {
    if (this.#held === held) return;
    this.#held = held;
    this.#scrolled();
  };

  scrollToLatest(): void {
    this.#held = false;
    this.#following = true;
    this.#host.scrollTop = this.#host.scrollHeight;
    this.#place();
  }

  show(screen: TerminalScreen): void {
    this.#waiting = screen;
    if (!this.#drewThisFrame) this.#draw();
  }

  async #replaceRenderer(): Promise<void> {
    this.#generation += 1;
    const generation = this.#generation;
    const { fontFamily, fontSize } = this.#look;
    const dpr = window.devicePixelRatio;
    const canvas = document.createElement("canvas");
    canvas.className = "sticky top-0 block transition-none";
    canvas.width = Math.max(1, Math.round(this.#host.clientWidth * dpr));
    canvas.height = Math.max(1, Math.round(this.#host.clientHeight * dpr));
    try {
      // The renderer measures cells with the font, so it must be ready first.
      const [{ TerminalRenderer }] = await Promise.all([
        loadBindings(),
        document.fonts.load(`${fontSize}px ${fontFamily}`),
      ]);
      if (generation !== this.#generation) return;
      const renderer = await TerminalRenderer.create(
        canvas,
        this.#backend,
        fontFamily,
        fontSize,
        dpr,
      );
      if (generation !== this.#generation) {
        renderer.free();
        return;
      }
      this.#adopt(canvas, renderer, dpr);
    } catch {
      if (generation === this.#generation) this.#rendererFailed();
    }
  }

  #adopt(canvas: HTMLCanvasElement, renderer: TerminalRenderer, dpr: number): void {
    this.#renderer?.free();
    this.#renderer = renderer;
    this.#canvas = canvas;
    this.#dpr = dpr;
    this.#waiting = undefined;
    this.#undrawn = false;
    this.#applyColors(renderer);
    renderer.setFocused(this.#focused);
    if (this.#preedit)
      renderer.setPreedit(this.#preedit.text, this.#preedit.start, this.#preedit.length);
    // Moving the window to a display with another pixel ratio changes the cell size.
    window
      .matchMedia(`(resolution: ${dpr}dppx)`)
      .addEventListener("change", () => void this.#replaceRenderer(), {
        once: true,
        signal: this.#abort.signal,
      });
    this.#place();
    if (this.#host.clientHeight > 0) this.#measure(renderer);
    this.#events.redraw();
  }

  #rendererFailed(): void {
    this.#failures += 1;
    this.#renderer?.free();
    this.#renderer = undefined;
    if (this.#failures >= MAX_FAILURES) {
      this.#generation += 1;
      this.#events.failed();
      return;
    }
    // A browser can offer a WebGPU adapter that does not work; WebGL2 is the other way to draw.
    this.#backend = "webgl2";
    void this.#replaceRenderer();
  }

  #applyColors(renderer: TerminalRenderer): void {
    const { foreground, background, cursor, palette } = this.#look;
    renderer.setTheme(foreground, background, cursor, Uint32Array.from(palette));
  }

  /** One line's height in CSS pixels. */
  #lineHeight(): number {
    return (this.#renderer?.cellHeight ?? 0) / this.#dpr;
  }

  #scrolled(): void {
    const { scrollTop, scrollHeight, clientHeight } = this.#host;
    this.#following = !this.#held && scrollTop >= scrollHeight - clientHeight - 1;
    this.#place();
    this.#placeCaret();
  }

  #placeCaret(): void {
    const renderer = this.#renderer;
    if (!this.#focused || !this.#canvas || !renderer) return;
    const { left, top } = this.#canvas.getBoundingClientRect();
    const width = renderer.cellWidth / this.#dpr;
    const height = renderer.cellHeight / this.#dpr;
    const { x, y } = this.#cursor;
    this.#events.caret({ left: left + x * width, top: top + y * height, width, height });
  }

  #measure(renderer: TerminalRenderer): void {
    const { cellWidth, cellHeight } = renderer;
    const fits = (size: number, cell: number) => Math.max(1, Math.floor((size * this.#dpr) / cell));
    this.#events.measured({
      cols: fits(this.#host.clientWidth, cellWidth),
      rows: fits(this.#host.clientHeight, cellHeight),
      cellWidth: Math.round(cellWidth),
      cellHeight: Math.round(cellHeight),
    });
  }

  /** Report the lines the container shows now. */
  #place(): void {
    const height = this.#lineHeight();
    if (height === 0 || this.#host.clientHeight === 0) return;
    if (this.#following) this.#host.scrollTop = this.#host.scrollHeight;
    // Rounding up shows the last line whole at the bottom, and line 0 at the top.
    // Browsers round the position to device pixels, which must not add a line.
    this.#top = Math.ceil(this.#host.scrollTop / height - 0.05);
    this.#events.window({
      top: this.#following ? "latest" : this.#top + (this.#shown?.first ?? 0),
      rows: Math.max(1, Math.floor(this.#host.clientHeight / height)),
    });
    this.#events.moved({ atLatest: this.#following, atEarliest: this.#host.scrollTop <= 0 });
  }

  #draw(): void {
    const renderer = this.#renderer;
    const canvas = this.#canvas;
    if (!renderer || !canvas) return;
    const screen = this.#waiting;
    this.#waiting = undefined;
    if (screen) this.#apply(renderer, canvas, screen);
    if (this.#shown) this.#events.mark(renderer, this.#shown);
    try {
      this.#undrawn = !renderer.draw();
    } catch {
      this.#rendererFailed();
      return;
    }
    if (!this.#undrawn) this.#failures = 0;
    this.#drewThisFrame = true;
    this.#nextFrame();
    if (!screen) return;
    this.#events.drawn();
    this.#placeCaret();
  }

  /** Draw again without a new screen. */
  readonly redraw = (): void => {
    this.#undrawn = true;
    if (this.#drewThisFrame) return;
    this.#draw();
    this.#placeCaret();
  };

  #nextFrame(): void {
    requestAnimationFrame(() => {
      this.#drewThisFrame = false;
      if (this.#waiting || this.#undrawn) this.#draw();
    });
  }

  #apply(renderer: TerminalRenderer, canvas: HTMLCanvasElement, screen: TerminalScreen): void {
    const { info, rows, cells, extras } = screen.update;
    const width = Math.ceil((info[INFO.cols] ?? 0) * renderer.cellWidth);
    const height = Math.ceil((info[INFO.rows] ?? 0) * renderer.cellHeight);
    if (canvas.width !== width || canvas.height !== height) {
      renderer.resize(width, height);
      canvas.style.width = `${canvas.width / this.#dpr}px`;
      canvas.style.height = `${canvas.height / this.#dpr}px`;
    }
    renderer.applyScreen(info, rows, cells, extras);
    const { placements, offset, pixels } = screen.images;
    for (const image of pixels)
      renderer.setImage(image.id, image.generation, image.width, image.height, image.rgba);
    renderer.setPlacements(placements, offset);
    this.#cursor = { x: info[INFO.cursorX] ?? 0, y: info[INFO.cursorY] ?? 0 };
    recordDrawnRows(canvas, screen.update);
    this.#spacer.style.width = `${width / this.#dpr}px`;
    this.#spacer.style.height = `${screen.total * this.#lineHeight()}px`;
    if (canvas.parentElement !== this.#spacer) this.#spacer.replaceChildren(canvas);
    const { top, first, numbering } = screen;
    const before = this.#shown;
    this.#shown = { top, first, numbering, rows: info[INFO.rows] ?? 0, cols: info[INFO.cols] ?? 0 };
    // The spacer grew under the reader's position, or under the latest line while following.
    if (this.#following) this.#host.scrollTop = this.#host.scrollHeight;
    // It lost its oldest lines above the reader's position.
    else if (before?.numbering === numbering && first > before.first)
      this.#host.scrollTop -= (first - before.first) * this.#lineHeight();
    this.#events.moved({ atLatest: this.#following, atEarliest: top === first });
  }
}

function nearestCell(at: number, size: number, count: number): number {
  return Math.max(0, Math.min(Math.floor(at / size), count - 1));
}

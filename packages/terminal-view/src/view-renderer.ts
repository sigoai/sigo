// Renderer wiring (ADR-0018): size the container CSS dimensions to the grid and push appearance (font, metrics, colors, focus) to the renderer as a whole.
import type { TerminalAppearance } from "./appearance.ts";
import type { ExternalTerminalRenderer } from "./model.ts";
import type { CellMetrics } from "./pointer/paint.ts";
import { rendererLook } from "./view-look.ts";

export interface RendererState {
  readonly cols: number;
  readonly rows: number;
  readonly cell: CellMetrics;
  readonly appearance: TerminalAppearance;
  /** Override default background color (pane card surface); follows theme when undefined. */
  readonly surface: string | undefined;
  readonly focused: boolean;
}

export class ViewRenderer {
  readonly #renderer: ExternalTerminalRenderer;
  readonly #screen: HTMLDivElement;

  constructor(renderer: ExternalTerminalRenderer, screen: HTMLDivElement) {
    this.#renderer = renderer;
    this.#screen = screen;
  }

  /** Size the container to cell metrics and push appearance to the renderer. */
  configure(state: RendererState): void {
    const { width, height } = state.cell;
    this.#screen.style.width = `${state.cols * width}px`;
    this.#screen.style.height = `${state.rows * height}px`;
    this.#renderer.configure(
      rendererLook({
        cols: state.cols,
        rows: state.rows,
        cell: state.cell,
        appearance: state.appearance,
        surface: state.surface,
        focused: state.focused,
        dpr: window.devicePixelRatio || 1,
      }),
    );
  }
}

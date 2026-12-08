// Appearance and dimensions (SIGO-182): partial updates for font, theme, and default surface, cell metrics, and full appearance push to renderer.
import { applyAppearanceUpdate, DEFAULT_APPEARANCE, parseThemeColor } from "./appearance.ts";
import type { TerminalAppearance, TerminalAppearanceUpdate } from "./appearance.ts";
import { measureCell } from "./metrics.ts";
import type { ExternalTerminalModel } from "./model.ts";
import type { CellMetrics } from "./pointer/paint.ts";
import { modelColors } from "./view-look.ts";
import type { ViewRenderer } from "./view-renderer.ts";

/** Outcome of one appearance update: whether anything changed, whether font changed, and whether theme changed. */
export interface AppearanceChange {
  readonly changed: boolean;
  readonly fontChanged: boolean;
  readonly themeChanged: boolean;
}

export class ViewAppearance {
  readonly #renderer: ViewRenderer;
  readonly #terminal: ExternalTerminalModel;
  #appearance: TerminalAppearance;
  /** Override default background color (pane card surface); follows theme when undefined. Affects only renderer, not terminal state. */
  #surface: string | undefined;
  /** Cell metrics measured by the view itself (remeasured when font changes). */
  #cell: CellMetrics;

  constructor(
    renderer: ViewRenderer,
    terminal: ExternalTerminalModel,
    update: TerminalAppearanceUpdate | undefined,
  ) {
    this.#renderer = renderer;
    this.#terminal = terminal;
    this.#appearance = applyAppearanceUpdate(DEFAULT_APPEARANCE, update ?? {});
    this.#cell = measureCell(this.#appearance.fontFamily, this.#appearance.fontSize);
    // Screen mirror stores cells by color source: pass theme colors first while keeping content untouched.
    terminal.setColors(modelColors(this.#appearance.theme));
  }

  get appearance(): TerminalAppearance {
    return this.#appearance;
  }

  get cell(): CellMetrics {
    return this.#cell;
  }

  /** Partially update appearance; font changes sync input box size, and theme changes update screen mirror theme colors. */
  update(input: TerminalAppearanceUpdate): AppearanceChange {
    const previous = this.#appearance;
    const next = applyAppearanceUpdate(previous, input);
    const fontChanged =
      next.fontFamily !== previous.fontFamily || next.fontSize !== previous.fontSize;
    const themeChanged = next.theme !== previous.theme;
    if (
      !fontChanged &&
      !themeChanged &&
      next.cursorStyle === previous.cursorStyle &&
      next.cursorBlink === previous.cursorBlink
    ) {
      return { changed: false, fontChanged: false, themeChanged: false };
    }
    this.#appearance = next;
    if (fontChanged) this.#cell = measureCell(next.fontFamily, next.fontSize);
    // Screen mirror stores cells by color source: changing theme only updates resolved theme colors, keeping content untouched.
    if (themeChanged) this.#terminal.setColors(modelColors(next.theme));
    return { changed: true, fontChanged, themeChanged };
  }

  /** Change only the renderer default background color; returns false if unchanged. */
  setSurface(color: string): boolean {
    const next = parseThemeColor(color);
    if (next === this.#surface) return false;
    this.#surface = next;
    return true;
  }

  /** Push appearance to renderer and size container CSS dimensions to cell metrics. */
  configure(cols: number, rows: number, focused: boolean): void {
    this.#renderer.configure({
      cols,
      rows,
      cell: this.#cell,
      appearance: this.#appearance,
      surface: this.#surface,
      focused,
    });
  }
}

// Client side of native pane chrome (SIGO-529): turns a layout's structured title bars, divider accent lines, and drag dims plus the injected
// design tokens into device-pixel draws for the renderer module. Text is measured by the renderer's UI text engine (the same shaping that
// draws it), title bar layouts are cached per content and width, text widths per run, and each vector icon is sent to the surface once;
// nothing here reads the DOM.
import {
  chromeBold,
  layoutPaneChrome,
  type ChromeColor,
  type ChromePaint,
  type ChromeTextMeasure,
  type ChromeTokens,
  type ChromeVector,
  type PaneChrome,
  type PaneChromeLayout,
} from "./chrome.ts";
import type {
  SurfaceChromeDraw,
  SurfaceChromeFrame,
  SurfaceIcon,
  SurfaceIconPaint,
} from "./contract.ts";

/** CSS pixel rectangle relative to the surface container. */
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A pane title bar on the stage: its card rect (CSS px) and structured content. */
export interface SurfaceTitleBar {
  readonly rect: Rect;
  readonly chrome: PaneChrome;
  /** Position the DOM spinner in its reserved glyph box (CSS px from the card's left edge). */
  readonly placeActiveStatus?: (left: number) => void;
}

/** A split divider on the stage: its gap rect (CSS px), split axis (`row` splits side by side: a vertical line), and accent opacity (0-1). */
export interface SurfaceDivider {
  readonly rect: Rect;
  readonly axis: "row" | "column";
  readonly alpha: number;
}

/** Native chrome of one surface layout. */
export interface SurfaceChromeLayout {
  readonly titleBars?: readonly SurfaceTitleBar[] | undefined;
  readonly dividers?: readonly SurfaceDivider[] | undefined;
  /** Panes being dragged (card rects): washed with the ground color (Decision 0082). */
  readonly dims?: readonly Rect[] | undefined;
}

/** Pack a token color as `0xRRGGBBAA` with an extra opacity. */
export function packColor(color: ChromeColor, opacity = 1): number {
  const alpha = Math.round(Math.max(0, Math.min(1, color.alpha * opacity)) * 255);
  return ((color.r << 24) | (color.g << 16) | (color.b << 8) | alpha) >>> 0;
}

function wirePaint(paint: ChromePaint | undefined): SurfaceIconPaint | undefined {
  if (paint === undefined) return undefined;
  if (paint === "current") return paint;
  if ("stops" in paint)
    return {
      from: paint.from,
      to: paint.to,
      stops: paint.stops.map(({ offset, color }) => [offset, packColor(color)] as const),
    };
  return packColor(paint);
}

function wireIcon(vector: ChromeVector): SurfaceIcon {
  return {
    viewBox: vector.viewBox,
    layers: vector.layers.map(({ fill, stroke, ...layer }) => {
      const wireFill = wirePaint(fill);
      const wireStroke = wirePaint(stroke);
      return {
        ...layer,
        ...(wireFill !== undefined && { fill: wireFill }),
        ...(wireStroke !== undefined && { stroke: wireStroke }),
      };
    }),
  };
}

/** The renderer's UI text engine (wasm): measures title bar text exactly as the renderer draws it (CSS px). */
export interface ChromeTextEngine {
  width(text: string, bold: boolean, size: number): number;
  /** UI font ascent and descent. */
  metrics(size: number): { readonly ascent: number; readonly descent: number };
  /** Font family list for clusters the bundled fonts lack (CJK, emoji). */
  setFallbackFamily(family: string): void;
}

/** Engine measurement per text role, cached per run. */
function engineMeasure(engine: ChromeTextEngine): ChromeTextMeasure {
  const widths = new Map<string, number>();
  const metrics = new Map<number, { ascent: number; descent: number }>();
  return {
    width(text, font) {
      const bold = chromeBold(font);
      const key = `${font.size}\n${bold ? 1 : 0}\n${text}`;
      const known = widths.get(key);
      if (known !== undefined) return known;
      const width = engine.width(text, bold, font.size);
      if (widths.size > 4096) widths.clear();
      widths.set(key, width);
      return width;
    },
    metrics(font) {
      const known = metrics.get(font.size);
      if (known) return known;
      const value = engine.metrics(font.size);
      metrics.set(font.size, value);
      return value;
    },
  };
}

/** Per-surface painter: lays title bars out and converts everything to device-pixel draws. */
export class ChromePainter {
  #engine: ChromeTextEngine | undefined;
  #measure: ChromeTextMeasure | undefined;
  readonly #layouts = new Map<string, PaneChromeLayout>();
  readonly #icons = new Map<string, number>();
  #tokens: ChromeTokens | undefined;
  #stale = false;

  get tokens(): ChromeTokens | undefined {
    return this.#tokens;
  }

  /** New tokens (theme, UI font, or font loading changed): forget layouts, measurements, and sprites. */
  setTokens(tokens: ChromeTokens | undefined): void {
    this.#tokens = tokens;
    this.#layouts.clear();
    if (this.#engine) this.#measure = engineMeasure(this.#engine);
    if (tokens) this.#engine?.setFallbackFamily(tokens.fontFamily);
    this.#stale = true;
  }

  /** The renderer's UI text engine became available: title bars can be laid out from now on. */
  setTextEngine(engine: ChromeTextEngine): void {
    this.#engine = engine;
    this.#measure = engineMeasure(engine);
    if (this.#tokens) engine.setFallbackFamily(this.#tokens.fontFamily);
    this.#layouts.clear();
    this.#stale = true;
  }

  #layout(
    chrome: PaneChrome,
    tokens: ChromeTokens,
    width: number,
    measure: ChromeTextMeasure,
  ): PaneChromeLayout {
    const key = JSON.stringify([chrome, width]);
    const known = this.#layouts.get(key);
    if (known) return known;
    const layout = layoutPaneChrome(chrome, tokens, width, measure);
    if (this.#layouts.size > 512) this.#layouts.clear();
    this.#layouts.set(key, layout);
    return layout;
  }

  #icon(vector: ChromeVector, icons: SurfaceChromeFrame["icons"][number][]): number {
    let id = this.#icons.get(vector.key);
    if (id === undefined) {
      id = this.#icons.size + 1;
      this.#icons.set(vector.key, id);
      icons.push({ id, icon: wireIcon(vector) });
    }
    return id;
  }

  /** Device-pixel chrome for one layout at `dpr`. */
  paint(layout: SurfaceChromeLayout, dpr: number): SurfaceChromeFrame {
    const tokens = this.#tokens;
    const clear = this.#stale;
    this.#stale = false;
    const measure = this.#measure;
    if (!tokens) return { draws: [], icons: [], clear };
    const draws: SurfaceChromeDraw[] = [];
    const icons: SurfaceChromeFrame["icons"][number][] = [];
    const edge = (value: number) => Math.round(value * dpr);
    const rect = (
      box: Rect,
      radius: readonly [number, number, number, number],
      fill: number,
      stroke = 0,
      strokeWidth = 0,
    ) => {
      const x = edge(box.x);
      const y = edge(box.y);
      draws.push({
        kind: "rect",
        x,
        y,
        width: Math.max(0, edge(box.x + box.width) - x),
        height: Math.max(0, edge(box.y + box.height) - y),
        radius: [radius[0] * dpr, radius[1] * dpr, radius[2] * dpr, radius[3] * dpr],
        fill,
        stroke,
        strokeWidth: strokeWidth * dpr,
      });
    };
    // Title bars wait for the text engine (it loads with the renderer module, before any surface draws).
    const titleBars = measure ? (layout.titleBars ?? []) : [];
    for (const { rect: card, chrome, placeActiveStatus } of titleBars) {
      if (!measure) break;
      const { primitives, activeStatusX } = this.#layout(chrome, tokens, card.width, measure);
      if (activeStatusX !== undefined) placeActiveStatus?.(activeStatusX);
      for (const primitive of primitives) {
        const x = card.x + primitive.x;
        if (primitive.kind === "rect") {
          rect(
            { x, y: card.y + primitive.y, width: primitive.width, height: primitive.height },
            primitive.radius,
            primitive.fill ? packColor(primitive.fill) : 0,
            primitive.stroke ? packColor(primitive.stroke) : 0,
            primitive.strokeWidth ?? 0,
          );
        } else if (primitive.kind === "text") {
          draws.push({
            kind: "text",
            text: primitive.text,
            size: primitive.font.size * dpr,
            bold: chromeBold(primitive.font),
            color: packColor(primitive.color),
            x: x * dpr,
            baseline: (card.y + primitive.baseline) * dpr,
            clipLeft: card.x * dpr,
            clipRight: (card.x + primitive.clipRight) * dpr,
          });
        } else {
          draws.push({
            kind: "icon",
            icon: this.#icon(primitive.vector, icons),
            x: edge(x),
            y: edge(card.y + primitive.y),
            size: Math.max(1, Math.round(primitive.size * dpr)),
            tint: packColor(primitive.tint),
          });
        }
      }
    }
    const line = tokens.metrics.dividerLine;
    for (const { rect: box, axis, alpha } of layout.dividers ?? []) {
      if (alpha <= 0) continue;
      const accent =
        axis === "row"
          ? { x: box.x + box.width / 2 - line / 2, y: box.y, width: line, height: box.height }
          : { x: box.x, y: box.y + box.height / 2 - line / 2, width: box.width, height: line };
      rect(accent, [0, 0, 0, 0], packColor(tokens.colors.divider, alpha));
    }
    const radius = tokens.metrics.radius;
    for (const box of layout.dims ?? [])
      rect(
        box,
        [radius, radius, radius, radius],
        packColor(tokens.colors.ground, tokens.metrics.dragDim),
      );
    return { draws, icons, clear };
  }
}

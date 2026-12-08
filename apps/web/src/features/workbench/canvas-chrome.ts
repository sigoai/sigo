// Pane title bars and divider accent lines on the single canvas (SIGO-303, SIGO-352, ADR-0028 "One canvas"), React-free.
// The canvas paints the title bar surface (card background over the title bar, bottom rule) and its static ink -- elements marked `data-chrome-paint`
// (agent mark, title, subtitle, status glyph, captions, menu glyph). Once it does (`data-canvas-chrome` on the stage), the marked DOM ink turns
// `opacity: 0` and the DOM title bar keeps layout, semantics, and interaction: buttons and the In progress ping are lifted above the canvas, so focus
// rings, hover and open-menu fills, and controls without marks (Reconnect terminal) still paint from the DOM. Each relayout snapshots the DOM title bar
// (geometry, text, computed colors and fonts), paints it into a Canvas 2D bitmap, and hands it to the single canvas next to the pane, so the title bar and
// the terminal content present on the same frame while dragging dividers or resizing the window.
// Visual values therefore stay those of the design tokens as applied by the PaneCard component; nothing here hard-codes a color or size.
import type { SurfaceImage, TerminalRendererSurface } from "@sigo/terminal-renderer/client";

/** Attribute marking static title-bar ink that the canvas paints (the element and its descendants). */
export const CHROME_PAINT_ATTRIBUTE = "data-chrome-paint";
/** The PaneCard title bar. */
export const CHROME_HEADER_SELECTOR = '[data-slot="pane-card-head"]';
const CHROME_CARD_SELECTOR = '[data-slot="pane-card"]';

/**
 * The title bar's own surface: the card background over the title bar area (top corners curved like the card) and its bottom rule. Painted first and opaque,
 * so the title bar region is entirely canvas pixels and the DOM card frame trailing by a frame never shows through behind the title.
 */
interface BackdropOp {
  readonly kind: "backdrop";
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly fill: string | undefined;
  readonly rule: string | undefined;
  readonly ruleWidth: number;
}

/** Horizontal layout anchor inside a title bar (used to mathematically shift right-aligned chrome without DOM reflow). */
type ChromeAnchor = "left" | "right";

/** A filled and/or stroked box with corner radius (CSS px relative to the title bar). */
interface BoxOp {
  readonly kind: "box";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly fill: string | undefined;
  readonly stroke: string | undefined;
  readonly strokeWidth: number;
  readonly alpha: number;
  readonly anchor?: ChromeAnchor;
}

/** One run of text on its baseline, clipped (and ellipsized when the element truncates) at `right`. */
interface TextOp {
  readonly kind: "text";
  readonly text: string;
  readonly x: number;
  /** Top of the text's inline box (baseline = top + font ascent). */
  readonly top: number;
  readonly right: number;
  readonly ellipsis: boolean;
  readonly font: string;
  readonly letterSpacing: string;
  readonly color: string;
  readonly alpha: number;
  readonly anchor?: ChromeAnchor;
}

type ShapeGeometry =
  | { readonly kind: "path"; readonly d: string }
  | { readonly kind: "circle"; readonly cx: number; readonly cy: number; readonly r: number }
  | {
      readonly kind: "ellipse";
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
    }
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx: number;
    }
  | {
      readonly kind: "line";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | { readonly kind: "poly"; readonly points: readonly number[]; readonly closed: boolean };

interface LinearGradientFill {
  readonly kind: "linear";
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly stops: readonly { readonly offset: number; readonly color: string }[];
}

type ShapeFill = string | LinearGradientFill;

interface Shape {
  readonly geometry: ShapeGeometry;
  readonly fill: ShapeFill | undefined;
  readonly fillRule: CanvasFillRule;
  readonly clipPath: string | undefined;
  readonly blur: number;
  readonly stroke: string | undefined;
  readonly strokeWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
}

/** An inline SVG icon: viewBox mapped onto its box ("xMidYMid meet"), with each shape's computed paint. */
interface SvgOp {
  readonly kind: "svg";
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly shapes: readonly Shape[];
  readonly alpha: number;
  readonly anchor?: ChromeAnchor;
}

export type ChromeOp = BackdropOp | BoxOp | TextOp | SvgOp;

/** What the canvas draws for one title bar: its size (CSS px) and paint operations relative to its top-left. */
export interface ChromeSnapshot {
  readonly width: number;
  readonly height: number;
  /** Title bar offset inside its layout leaf (CSS px). */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly ops: readonly ChromeOp[];
}

const TRANSPARENT = /^(transparent|rgba\(0, 0, 0, 0\)|rgb\(0 0 0 \/ 0\))$/;

function paint(value: string): string | undefined {
  return !value || value === "none" || TRANSPARENT.test(value) ? undefined : value;
}

function length(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Corner radius of a box: px or % of the shorter side, never more than half of it (capsules). */
export function cornerRadius(value: string, width: number, height: number): number {
  const half = Math.min(width, height) / 2;
  const radius = value.trim().endsWith("%")
    ? (length(value) / 100) * Math.min(width, height)
    : length(value);
  return Math.max(0, Math.min(radius, half));
}

/** viewBox -> box mapping with the SVG default `xMidYMid meet`. */
export function fitViewBox(
  viewBox: { x: number; y: number; width: number; height: number },
  box: { width: number; height: number },
): { scale: number; dx: number; dy: number } {
  if (viewBox.width <= 0 || viewBox.height <= 0) return { scale: 1, dx: 0, dy: 0 };
  const scale = Math.min(box.width / viewBox.width, box.height / viewBox.height);
  return {
    scale,
    dx: (box.width - viewBox.width * scale) / 2 - viewBox.x * scale,
    dy: (box.height - viewBox.height * scale) / 2 - viewBox.y * scale,
  };
}

/**
 * Longest prefix of `text` that fits `width` once followed by an ellipsis (whole grapheme clusters, like CSS `text-overflow: ellipsis`);
 * returns the text unchanged when it fits.
 */
export function ellipsize(text: string, width: number, measure: (value: string) => number): string {
  if (measure(text) <= width + 0.5) return text;
  const points = Array.from(graphemes.segment(text), ({ segment }) => segment);
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${points.slice(0, middle).join("")}…`) <= width + 0.5) low = middle;
    else high = middle - 1;
  }
  return low ? `${points.slice(0, low).join("").trimEnd()}…` : "";
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function fontOf(style: CSSStyleDeclaration): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function attribute(element: Element, name: string): number {
  return length(element.getAttribute(name) ?? "");
}

function shapeGeometry(element: Element): ShapeGeometry | undefined {
  switch (element.localName) {
    case "path": {
      const d = element.getAttribute("d");
      return d ? { kind: "path", d } : undefined;
    }
    case "circle":
      return {
        kind: "circle",
        cx: attribute(element, "cx"),
        cy: attribute(element, "cy"),
        r: attribute(element, "r"),
      };
    case "ellipse":
      return {
        kind: "ellipse",
        cx: attribute(element, "cx"),
        cy: attribute(element, "cy"),
        rx: attribute(element, "rx"),
        ry: attribute(element, "ry"),
      };
    case "rect":
      return {
        kind: "rect",
        x: attribute(element, "x"),
        y: attribute(element, "y"),
        width: attribute(element, "width"),
        height: attribute(element, "height"),
        rx: attribute(element, "rx"),
      };
    case "line":
      return {
        kind: "line",
        x1: attribute(element, "x1"),
        y1: attribute(element, "y1"),
        x2: attribute(element, "x2"),
        y2: attribute(element, "y2"),
      };
    case "polyline":
    case "polygon":
      return {
        kind: "poly",
        points: (element.getAttribute("points") ?? "")
          .trim()
          .split(/[\s,]+/)
          .map(Number)
          .filter(Number.isFinite),
        closed: element.localName === "polygon",
      };
    default:
      return undefined;
  }
}

function urlRef(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const match = /url\(["']?[^#)]*#([^"')]+)["']?\)/.exec(value);
  return match?.[1];
}

function stopOffset(value: string | null): number {
  if (!value) return 0;
  const trimmed = value.trim();
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(1, trimmed.endsWith("%") ? parsed / 100 : parsed));
}

function resolveFill(svg: SVGSVGElement, value: string): ShapeFill | undefined {
  const color = paint(value);
  if (!color) return undefined;
  const id = urlRef(color);
  if (!id) return color;
  const gradient = svg.querySelector(`linearGradient[id="${CSS.escape(id)}"]`);
  if (!gradient) return undefined;
  const stops: { offset: number; color: string }[] = [];
  for (const stop of gradient.querySelectorAll("stop")) {
    const stopColor = paint(getComputedStyle(stop).stopColor);
    if (!stopColor) continue;
    stops.push({ offset: stopOffset(stop.getAttribute("offset")), color: stopColor });
  }
  if (!stops.length) return undefined;
  return {
    kind: "linear",
    x1: attribute(gradient, "x1"),
    y1: attribute(gradient, "y1"),
    x2: attribute(gradient, "x2"),
    y2: attribute(gradient, "y2"),
    stops,
  };
}

function maskClipPath(svg: SVGSVGElement, element: Element): string | undefined {
  const id = urlRef(element.closest("[mask]")?.getAttribute("mask"));
  if (!id) return undefined;
  const path = svg.querySelector(`mask[id="${CSS.escape(id)}"] path`);
  return path?.getAttribute("d") ?? undefined;
}

function filterBlur(svg: SVGSVGElement, element: Element): number {
  const id = urlRef(element.closest("[filter]")?.getAttribute("filter"));
  if (!id) return 0;
  const blur = svg.querySelector(`filter[id="${CSS.escape(id)}"] feGaussianBlur`);
  return blur ? attribute(blur, "stdDeviation") : 0;
}

function svgOp(
  svg: SVGSVGElement,
  origin: DOMRect,
  alpha: number,
  anchor: ChromeAnchor,
): SvgOp | undefined {
  const box = svg.getBoundingClientRect();
  if (!box.width || !box.height) return undefined;
  const base = svg.viewBox.baseVal;
  const viewBox =
    base && base.width > 0
      ? { x: base.x, y: base.y, width: base.width, height: base.height }
      : { x: 0, y: 0, width: box.width, height: box.height };
  const { scale, dx, dy } = fitViewBox(viewBox, box);
  const shapes: Shape[] = [];
  for (const element of svg.querySelectorAll(
    "path, circle, ellipse, rect, line, polyline, polygon",
  )) {
    if (element.closest("defs, mask, clipPath, pattern, symbol")) continue;
    const geometry = shapeGeometry(element);
    if (!geometry) continue;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const fill = resolveFill(svg, style.fill);
    const stroke = paint(style.stroke);
    if (!fill && !stroke) continue;
    shapes.push({
      geometry,
      fill,
      fillRule: style.fillRule === "evenodd" ? "evenodd" : "nonzero",
      clipPath: maskClipPath(svg, element),
      blur: filterBlur(svg, element),
      stroke,
      strokeWidth: length(style.strokeWidth) || 1,
      lineCap: (style.strokeLinecap || "butt") as CanvasLineCap,
      lineJoin: (style.strokeLinejoin || "miter") as CanvasLineJoin,
    });
  }
  return shapes.length
    ? {
        kind: "svg",
        x: box.left - origin.left + dx,
        y: box.top - origin.top + dy,
        scale,
        shapes,
        alpha,
        anchor,
      }
    : undefined;
}

function boxOp(
  element: Element,
  style: CSSStyleDeclaration,
  origin: DOMRect,
  alpha: number,
  anchor: ChromeAnchor,
): BoxOp | undefined {
  const fill = paint(style.backgroundColor);
  const strokeWidth = length(style.borderTopWidth);
  const stroke =
    strokeWidth > 0 && style.borderTopStyle !== "none" ? paint(style.borderTopColor) : undefined;
  if (!fill && !stroke) return undefined;
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height) return undefined;
  return {
    kind: "box",
    x: box.left - origin.left,
    y: box.top - origin.top,
    width: box.width,
    height: box.height,
    radius: cornerRadius(style.borderTopLeftRadius, box.width, box.height),
    fill,
    stroke,
    strokeWidth,
    alpha,
    anchor,
  };
}

function textOps(
  element: Element,
  style: CSSStyleDeclaration,
  origin: DOMRect,
  alpha: number,
  anchor: ChromeAnchor,
  ops: ChromeOp[],
) {
  const box = element.getBoundingClientRect();
  const clips = style.overflowX !== "visible";
  const right =
    box.left -
    origin.left +
    element.clientLeft +
    (clips ? element.clientWidth : box.width) -
    length(style.paddingRight);
  for (const node of element.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    range.detach();
    if (!rect.height) continue;
    ops.push({
      kind: "text",
      text,
      x: rect.left - origin.left,
      top: rect.top - origin.top,
      right: clips ? right : Number.POSITIVE_INFINITY,
      ellipsis: clips && style.textOverflow === "ellipsis",
      font: fontOf(style),
      letterSpacing: style.letterSpacing === "normal" ? "0px" : style.letterSpacing,
      color: style.color,
      alpha,
      anchor,
    });
  }
}

/** Collect paint operations for an element marked `data-chrome-paint` and its descendants (its own opacity is the DOM hiding switch and is ignored). */
function collect(
  element: Element,
  origin: DOMRect,
  alpha: number,
  root: boolean,
  anchor: ChromeAnchor,
  ops: ChromeOp[],
) {
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return;
  const own = root ? alpha : alpha * length(style.opacity || "1");
  if (own <= 0) return;
  if (element instanceof SVGSVGElement) {
    const op = svgOp(element, origin, own, anchor);
    if (op) ops.push(op);
    return;
  }
  const box = boxOp(element, style, origin, own, anchor);
  if (box) ops.push(box);
  textOps(element, style, origin, own, anchor, ops);
  for (const child of element.children) collect(child, origin, own, false, anchor, ops);
}

function backdropOp(header: HTMLElement, origin: DOMRect): BackdropOp {
  const style = getComputedStyle(header);
  const card = header.closest<HTMLElement>(CHROME_CARD_SELECTOR);
  const cardStyle = card && getComputedStyle(card);
  const cardBox = card?.getBoundingClientRect();
  const ruleWidth = style.borderBottomStyle === "none" ? 0 : length(style.borderBottomWidth);
  return {
    kind: "backdrop",
    width: origin.width,
    height: origin.height,
    radius:
      cardStyle && cardBox
        ? cornerRadius(cardStyle.borderTopLeftRadius, cardBox.width, cardBox.height)
        : 0,
    fill: paint(cardStyle?.backgroundColor ?? style.backgroundColor),
    rule: ruleWidth > 0 ? paint(style.borderBottomColor) : undefined,
    ruleWidth,
  };
}

/** Snapshot one title bar for the canvas: its surface and the ink marked `data-chrome-paint` (reads layout: call after positions are written). Undefined when not laid out. */
export function snapshotChrome(header: HTMLElement, leaf: HTMLElement): ChromeSnapshot | undefined {
  const origin = header.getBoundingClientRect();
  if (!origin.width || !origin.height) return undefined;
  const leafBox = leaf.getBoundingClientRect();
  const ops: ChromeOp[] = [backdropOp(header, origin)];
  const leftGroup = header.firstElementChild;
  for (const element of header.querySelectorAll(`[${CHROME_PAINT_ATTRIBUTE}]`)) {
    // Nested marks are painted with their outer mark.
    if (element.parentElement?.closest(`[${CHROME_PAINT_ATTRIBUTE}]`)) continue;
    const anchor: ChromeAnchor = leftGroup?.contains(element) ? "left" : "right";
    collect(element, origin, 1, true, anchor, ops);
  }
  return {
    width: origin.width,
    height: origin.height,
    offsetX: origin.left - leafBox.left,
    offsetY: origin.top - leafBox.top,
    ops,
  };
}

/**
 * Pure-math resize of a cached title-bar ChromeSnapshot to `nextWidth` (zero DOM reads / zero reflow).
 * Keeps left-anchored ink in place, shifts right-anchored actions/menu icons by the exact width delta,
 * and tightens left-anchored text clipping bounds while a shell rail animates or drags.
 */
export function resizeChromeSnapshot(base: ChromeSnapshot, nextWidth: number): ChromeSnapshot {
  const width = Math.max(0, nextWidth);
  const delta = width - base.width;
  if (Math.abs(delta) < 0.25) return base;
  const ops: ChromeOp[] = base.ops.map((op) => {
    if (op.kind === "backdrop") {
      return { ...op, width };
    }
    if (op.anchor === "right") {
      if (op.kind === "text") {
        return {
          ...op,
          x: op.x + delta,
          right: Number.isFinite(op.right) ? op.right + delta : op.right,
        };
      }
      return { ...op, x: op.x + delta };
    }
    if (op.kind === "text" && Number.isFinite(op.right)) {
      return { ...op, right: Math.max(op.x, op.right + delta) };
    }
    return op;
  });
  return {
    ...base,
    width,
    ops,
  };
}

/**
 * Snapshot a split divider's accent line for the canvas (SIGO-352): the line the divider's `::after` paints on hover, drag, and keyboard focus.
 * The DOM keeps the line's styling (tokens, state selectors, the opacity fade); the stage copies its computed box, color, and current opacity next
 * to the panes, so while dragging the line moves on the same frame as the terminal content. The pseudo-element's own `visibility` is the DOM hiding
 * switch (`data-canvas-chrome`) and is ignored. Undefined while the line is fully transparent or the divider is not laid out.
 */
export function snapshotDivider(divider: HTMLElement): ChromeSnapshot | undefined {
  if (!divider.isConnected || getComputedStyle(divider).display === "none") return undefined;
  const style = getComputedStyle(divider, "::after");
  const alpha = length(style.opacity || "1");
  const fill = paint(style.backgroundColor);
  const width = length(style.width);
  const height = length(style.height);
  if (style.display === "none" || alpha <= 0 || !fill || width <= 0 || height <= 0)
    return undefined;
  return {
    width,
    height,
    offsetX: length(style.left),
    offsetY: length(style.top),
    ops: [
      {
        kind: "box",
        x: 0,
        y: 0,
        width,
        height,
        radius: cornerRadius(style.borderTopLeftRadius, width, height),
        fill,
        stroke: undefined,
        strokeWidth: 0,
        alpha,
      },
    ],
  };
}

/** Opacity of the `--surface-ground` dim wash painted over the dragged source pane (Decision 0082). */
const DRAG_DIM_ALPHA = 0.55;

/**
 * Snapshot the 55% `--surface-ground` dim wash for the dragged source pane (Decision 0082, SIGO-436).
 * Reads color and corner radius from the live theme and PaneCard element so nothing hardcodes visual literals.
 */
export function snapshotDragDim(
  rect: { readonly width: number; readonly height: number },
  leaf: HTMLElement,
): ChromeSnapshot | undefined {
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  const card = leaf.querySelector<HTMLElement>(CHROME_CARD_SELECTOR) ?? leaf;
  const cardStyle = getComputedStyle(card);
  const fill =
    paint(cardStyle.getPropertyValue("--surface-ground").trim()) ??
    paint(getComputedStyle(document.documentElement).getPropertyValue("--surface-ground").trim());
  if (!fill) return undefined;
  return {
    width: rect.width,
    height: rect.height,
    offsetX: 0,
    offsetY: 0,
    ops: [
      {
        kind: "box",
        x: 0,
        y: 0,
        width: rect.width,
        height: rect.height,
        radius: cornerRadius(
          cardStyle.borderTopLeftRadius || cardStyle.borderRadius,
          rect.width,
          rect.height,
        ),
        fill,
        stroke: undefined,
        strokeWidth: 0,
        alpha: DRAG_DIM_ALPHA,
      },
    ],
  };
}

function trace(geometry: ShapeGeometry): Path2D {
  const path = new Path2D();
  switch (geometry.kind) {
    case "path":
      return new Path2D(geometry.d);
    case "circle":
      path.arc(geometry.cx, geometry.cy, geometry.r, 0, Math.PI * 2);
      return path;
    case "ellipse":
      path.ellipse(geometry.cx, geometry.cy, geometry.rx, geometry.ry, 0, 0, Math.PI * 2);
      return path;
    case "rect":
      path.roundRect(geometry.x, geometry.y, geometry.width, geometry.height, geometry.rx);
      return path;
    case "line":
      path.moveTo(geometry.x1, geometry.y1);
      path.lineTo(geometry.x2, geometry.y2);
      return path;
    case "poly": {
      const { points } = geometry;
      for (let index = 0; index + 1 < points.length; index += 2) {
        const x = points[index] ?? 0;
        const y = points[index + 1] ?? 0;
        if (index) path.lineTo(x, y);
        else path.moveTo(x, y);
      }
      if (geometry.closed) path.closePath();
      return path;
    }
  }
}

function drawOp(context: CanvasRenderingContext2D, op: ChromeOp, dpr: number) {
  context.save();
  if (op.kind === "backdrop") {
    if (op.fill) {
      context.beginPath();
      context.roundRect(0, 0, op.width, op.height, [op.radius, op.radius, 0, 0]);
      context.fillStyle = op.fill;
      context.fill();
    }
    if (op.rule) {
      context.fillStyle = op.rule;
      context.fillRect(0, op.height - op.ruleWidth, op.width, op.ruleWidth);
    }
    context.restore();
    return;
  }
  context.globalAlpha = op.alpha;
  if (op.kind === "box") {
    const inset = op.stroke ? op.strokeWidth / 2 : 0;
    if (op.fill) {
      context.beginPath();
      context.roundRect(op.x, op.y, op.width, op.height, op.radius);
      context.fillStyle = op.fill;
      context.fill();
    }
    if (op.stroke) {
      context.beginPath();
      context.roundRect(
        op.x + inset,
        op.y + inset,
        op.width - 2 * inset,
        op.height - 2 * inset,
        Math.max(0, op.radius - inset),
      );
      context.lineWidth = op.strokeWidth;
      context.strokeStyle = op.stroke;
      context.stroke();
    }
  } else if (op.kind === "text") {
    context.font = op.font;
    context.letterSpacing = op.letterSpacing;
    context.textBaseline = "alphabetic";
    context.textAlign = "left";
    context.fillStyle = op.color;
    const available = op.right - op.x;
    const text = op.ellipsis
      ? ellipsize(op.text, available, (value) => context.measureText(value).width)
      : op.text;
    if (Number.isFinite(op.right)) {
      context.beginPath();
      // Clip horizontally at the element's content edge only (glyph ascenders and descenders stay whole).
      context.rect(op.x - 1, op.top - 64, Math.max(0, available + 1), 256);
      context.clip();
    }
    const metrics = context.measureText(text);
    context.fillText(text, op.x, op.top + metrics.fontBoundingBoxAscent);
  } else {
    context.translate(op.x, op.y);
    context.scale(op.scale, op.scale);
    for (const shape of op.shapes) {
      const scoped = shape.clipPath !== undefined || shape.blur > 0;
      if (scoped) {
        context.save();
        if (shape.clipPath) context.clip(new Path2D(shape.clipPath));
        if (shape.blur > 0) context.filter = `blur(${shape.blur * op.scale * dpr}px)`;
      }
      const path = trace(shape.geometry);
      if (shape.fill) {
        if (typeof shape.fill === "string") {
          context.fillStyle = shape.fill;
        } else {
          const gradient = context.createLinearGradient(
            shape.fill.x1,
            shape.fill.y1,
            shape.fill.x2,
            shape.fill.y2,
          );
          for (const stop of shape.fill.stops) gradient.addColorStop(stop.offset, stop.color);
          context.fillStyle = gradient;
        }
        context.fill(path, shape.fillRule);
      }
      if (shape.stroke) {
        context.lineWidth = shape.strokeWidth;
        context.lineCap = shape.lineCap;
        context.lineJoin = shape.lineJoin;
        context.strokeStyle = shape.stroke;
        context.stroke(path);
      }
      if (scoped) context.restore();
    }
  }
  context.restore();
}

/**
 * One chrome image on the single canvas (a pane title bar or a divider accent line): repaints and re-uploads only when the snapshot, device pixel ratio, or sub-pixel
 * placement changed, so a static layout costs one DOM snapshot per relayout and nothing on the GPU.
 */
export class ChromeImage {
  readonly #image: SurfaceImage;
  readonly #canvas = document.createElement("canvas");
  #key = "";

  constructor(surface: TerminalRendererSurface) {
    this.#image = surface.createImage();
  }

  /**
   * Paint `snapshot` for chrome whose top-left lands at `x, y` (CSS px on the surface); returns where to place the image.
   * The image is aligned to device pixels like pane clips, with the sub-pixel remainder kept inside the bitmap so ink sits where the DOM laid it out.
   */
  update(snapshot: ChromeSnapshot, x: number, y: number, dpr: number) {
    const left = Math.round(x * dpr);
    const top = Math.round(y * dpr);
    const shiftX = x * dpr - left;
    const shiftY = y * dpr - top;
    const width = Math.ceil(snapshot.width * dpr + shiftX);
    const height = Math.ceil(snapshot.height * dpr + shiftY);
    const key = JSON.stringify([
      snapshot.ops,
      width,
      height,
      dpr,
      shiftX.toFixed(3),
      shiftY.toFixed(3),
    ]);
    if (key !== this.#key) {
      this.#key = key;
      this.#paint(snapshot, width, height, dpr, shiftX, shiftY);
    }
    return { image: this.#image, x: left / dpr, y: top / dpr };
  }

  #paint(
    snapshot: ChromeSnapshot,
    width: number,
    height: number,
    dpr: number,
    shiftX: number,
    shiftY: number,
  ) {
    const canvas = this.#canvas;
    if (canvas.width < width || canvas.height < height) {
      canvas.width = Math.max(canvas.width, width);
      canvas.height = Math.max(canvas.height, height);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(dpr, 0, 0, dpr, shiftX, shiftY);
    for (const op of snapshot.ops) drawOp(context, op, dpr);
    this.#image.update(canvas, width, height);
  }

  dispose(): void {
    this.#image.dispose();
  }
}

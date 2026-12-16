// Native pane chrome model (SIGO-529, ADR-0049 decision 2), React-free and DOM-free: design tokens and structured pane metadata in, title bar
// primitives out. The surface lays every visible title bar out with `layoutPaneChrome` and the renderer draws the primitives natively in the
// same pass as the terminal cells, so nothing is read back from the DOM: a pane with no mounted title bar (SIGO-530 keeps only the active Tab's
// DOM) draws exactly like one that has it.
//
// The geometry mirrors the PaneCard header (PaneCard board, decisions 0021-0027, 0062): one row of `headerHeight` with a bottom rule; leading
// agent mark, title, subtitle, status glyph; trailing caption and pane menu. Narrow cards shrink the subtitle before the title (both ellipsize).

/** sRGB color: channels 0-255, alpha 0-1. */
export interface ChromeColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
}

/** Linear gradient in the icon's user space. */
export interface ChromeGradient {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly stops: readonly { readonly offset: number; readonly color: ChromeColor }[];
}

/** Paint of a vector layer: a color, the icon tint (`currentColor`), or a gradient. */
export type ChromePaint = ChromeColor | "current" | ChromeGradient;

/** One shape of a vector icon: SVG path data in viewBox units with its paint. */
export interface ChromeVectorLayer {
  readonly path: string;
  readonly fill?: ChromePaint;
  readonly evenOdd?: boolean;
  readonly stroke?: ChromePaint;
  readonly strokeWidth?: number;
  readonly cap?: "butt" | "round" | "square";
  readonly join?: "miter" | "round" | "bevel";
  /** Gaussian blur standard deviation (viewBox units). */
  readonly blur?: number;
  /** Path data masking this layer (nonzero). */
  readonly clip?: string;
}

/** A vector icon fitted into a square (`xMidYMid meet`). `key` identifies its shapes and colors: equal keys must mean equal icons. */
export interface ChromeVector {
  readonly key: string;
  readonly viewBox: readonly [number, number, number, number];
  readonly layers: readonly ChromeVectorLayer[];
}

/** One text role: size and line height (CSS px) and weight. */
export interface ChromeFont {
  readonly size: number;
  readonly lineHeight: number;
  readonly weight: number;
}

/** Design tokens the renderer draws pane chrome with (built from `@sigo/design-tokens` for the active theme). */
export interface ChromeTokens {
  /**
   * CSS font family list of the UI font. Title bar text is drawn in the renderer's bundled Inter (identical on every platform); this list
   * draws only the clusters Inter and the terminal fonts lack (CJK, color emoji).
   */
  readonly fontFamily: string;
  readonly fonts: {
    readonly title: ChromeFont;
    readonly subtitle: ChromeFont;
    readonly caption: ChromeFont;
  };
  readonly colors: {
    readonly cardFocused: ChromeColor;
    readonly card: ChromeColor;
    readonly cardSolo?: ChromeColor | undefined;
    readonly rule: ChromeColor;
    readonly title: ChromeColor;
    readonly titleMuted: ChromeColor;
    readonly subtitle: ChromeColor;
    readonly caption: ChromeColor;
    /** Monochrome agent marks. */
    readonly iconMuted: ChromeColor;
    /** Monochrome agent marks drawn at full ink (`strong` tone). */
    readonly iconStrong: ChromeColor;
    readonly menu: ChromeColor;
    readonly attention: ChromeColor;
    readonly active: ChromeColor;
    readonly done: ChromeColor;
    /** Exited glyph: fill and cross ink. */
    readonly danger: ChromeColor;
    readonly ground: ChromeColor;
    /** Offline glyph ring. */
    readonly offline: ChromeColor;
    /** Divider accent line (hover, drag, keyboard focus). */
    readonly divider: ChromeColor;
  };
  /** CSS px. */
  readonly metrics: {
    readonly headerHeight: number;
    readonly rule: number;
    readonly padStart: number;
    readonly padEnd: number;
    readonly gap: number;
    readonly trailingGap: number;
    readonly icon: number;
    readonly statusBox: number;
    readonly dot: number;
    readonly exitedIcon: number;
    readonly offlineDot: number;
    readonly menuBox: number;
    readonly menuIcon: number;
    /** Card corner radius (top corners of the title bar backdrop, drag dim). */
    readonly radius: number;
    /** Divider accent line thickness. */
    readonly dividerLine: number;
    /** Opacity of the ground wash over a dragged pane (Decision 0082). */
    readonly dragDim: number;
  };
}

/** Agent states plus the card-only exited and offline glyphs. */
export type PaneChromeStatus = "attention" | "active" | "done" | "idle" | "exited" | "offline";

/** Structured title bar content of one pane (no DOM involved). */
export interface PaneChrome {
  readonly focused: boolean;
  /** True when this pane is the sole visible pane on the tab stage (single-pane tab or zoomed pane, decision 0138). */
  readonly solo?: boolean | undefined;
  readonly title: string;
  /** Width reserved by the live DOM title editor, measured from the normal title origin. */
  readonly titleEditorWidth?: number | undefined;
  /** Width of the title and subtitle group, held steady during rename. */
  readonly titleGroupWidth?: number | undefined;
  /** `agent · worktree · branch`, `<Device> just typed`, or the offline computer name. */
  readonly subtitle?: string | undefined;
  /** Leading agent mark: brand colors (`brand`), or monochrome tinted `muted` / `strong`. */
  readonly icon: { readonly vector: ChromeVector; readonly tone: "brand" | "muted" | "strong" };
  readonly status: PaneChromeStatus;
  /** Exited or offline: the title uses the muted ink. */
  readonly muted: boolean;
  /** Trailing short status text (`Opening…`). */
  readonly caption?: string | undefined;
  /** Trailing pane menu button. */
  readonly menu: boolean;
  /**
   * The `Terminal | Chat` switch (decision 0115), with the view shown. The card draws it in the DOM before the caption;
   * the renderer only keeps its width clear, so the title ends before it.
   */
  readonly views?: "terminal" | "chat" | undefined;
  /**
   * Core grid `cols x rows`: carried for parity with the DOM title bar, which keeps it for screen readers only (hidden to match Herdr App),
   * so it is not painted.
   */
  readonly grid?: { readonly cols: number; readonly rows: number } | undefined;
}

/** A title bar primitive in CSS px relative to the card's top-left. */
export type ChromePrimitive =
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      /** tl, tr, br, bl. */
      readonly radius: readonly [number, number, number, number];
      readonly fill?: ChromeColor;
      readonly stroke?: ChromeColor;
      readonly strokeWidth?: number;
    }
  | {
      readonly kind: "text";
      readonly text: string;
      readonly font: ChromeFont;
      readonly color: ChromeColor;
      readonly x: number;
      readonly baseline: number;
      readonly clipRight: number;
    }
  | {
      readonly kind: "icon";
      readonly vector: ChromeVector;
      readonly x: number;
      readonly y: number;
      readonly size: number;
      readonly tint: ChromeColor;
    };

/** Text measurement in CSS px for a text role (the renderer's UI text engine, which also draws the text; a fake in tests). */
export interface ChromeTextMeasure {
  width(text: string, font: ChromeFont): number;
  /** UI font ascent and descent. */
  metrics(font: ChromeFont): { readonly ascent: number; readonly descent: number };
}

/** Roles at weight 600 and above draw the bold (SemiBold) face. */
export function chromeBold(font: ChromeFont): boolean {
  return font.weight >= 600;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Longest whole-grapheme prefix of `text` that fits `width` with an ellipsis (CSS `text-overflow: ellipsis`); `text` itself when it fits. */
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

function hex(color: ChromeColor): string {
  return [color.r, color.g, color.b, Math.round(color.alpha * 255)]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("");
}

/** Lucide `circle-x` (exited glyph): danger disc with a ground-colored cross. */
export function exitedVector(tokens: ChromeTokens): ChromeVector {
  const { danger, ground } = tokens.colors;
  const stroke = { stroke: ground, strokeWidth: 2, cap: "round", join: "round" } as const;
  return {
    key: `circle-x:${hex(danger)}:${hex(ground)}`,
    viewBox: [0, 0, 24, 24],
    layers: [
      { path: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z", fill: danger, ...stroke },
      { path: "M15 9l-6 6", ...stroke },
      { path: "M9 9l6 6", ...stroke },
    ],
  };
}

/** Lucide `ellipsis` (pane menu glyph), tinted. */
export const MENU_VECTOR: ChromeVector = {
  key: "ellipsis",
  viewBox: [0, 0, 24, 24],
  layers: [
    "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
  ].map(
    (path) => ({ path, stroke: "current", strokeWidth: 2, cap: "round", join: "round" }) as const,
  ),
};

/** Baseline of a line box of `lineHeight` whose top is `top` (CSS inline layout: half-leading above the font box). */
function baselineIn(top: number, lineHeight: number, metrics: { ascent: number; descent: number }) {
  return top + (lineHeight - (metrics.ascent + metrics.descent)) / 2 + metrics.ascent;
}

/**
 * Width of the card's DOM `Terminal | Chat` switch (PaneCard `pane-view-switch`): a capsule with `p-0.5` around two
 * `px-2.5` caption labels, the shown view's label semibold.
 */
function viewSwitchWidth(
  shown: "terminal" | "chat",
  fonts: ChromeTokens["fonts"],
  measure: ChromeTextMeasure,
): number {
  const label = (text: string, selected: boolean) =>
    2 * VIEW_SWITCH_LABEL_PAD +
    measure.width(
      text,
      selected ? { ...fonts.caption, weight: fonts.title.weight } : fonts.caption,
    );
  return (
    2 * VIEW_SWITCH_PAD + label("Terminal", shown === "terminal") + label("Chat", shown === "chat")
  );
}
const VIEW_SWITCH_PAD = 2;
const VIEW_SWITCH_LABEL_PAD = 10;

function statusWidth(status: PaneChromeStatus, tokens: ChromeTokens): number {
  const { metrics } = tokens;
  if (status === "idle") return 0;
  if (status === "exited") return metrics.exitedIcon;
  if (status === "offline") return metrics.offlineDot;
  return metrics.statusBox;
}

function statusPrimitives(
  status: Exclude<PaneChromeStatus, "active">,
  x: number,
  middle: number,
  tokens: ChromeTokens,
): ChromePrimitive[] {
  const { metrics, colors } = tokens;
  if (status === "idle") return [];
  if (status === "exited") {
    const size = metrics.exitedIcon;
    return [
      {
        kind: "icon",
        vector: exitedVector(tokens),
        x,
        y: middle - size / 2,
        size,
        tint: colors.ground,
      },
    ];
  }
  if (status === "offline") {
    const size = metrics.offlineDot;
    const radius = size / 2;
    return [
      {
        kind: "rect",
        x,
        y: middle - radius,
        width: size,
        height: size,
        radius: [radius, radius, radius, radius],
        stroke: colors.offline,
        strokeWidth: 1,
      },
    ];
  }
  const dot = metrics.dot;
  const radius = dot / 2;
  return [
    {
      kind: "rect",
      x: x + (metrics.statusBox - dot) / 2,
      y: middle - radius,
      width: dot,
      height: dot,
      radius: [radius, radius, radius, radius],
      fill: colors[status],
    },
  ];
}

export interface PaneChromeLayout {
  readonly primitives: readonly ChromePrimitive[];
  readonly activeStatusX?: number;
}

/** Lay out one pane title bar of card width `width` (CSS px, relative to the card's top-left). */
export function layoutPaneChrome(
  chrome: PaneChrome,
  tokens: ChromeTokens,
  width: number,
  measure: ChromeTextMeasure,
): PaneChromeLayout {
  const { metrics, colors, fonts } = tokens;
  if (width <= 0) return { primitives: [] };
  const height = metrics.headerHeight;
  const middle = (height - metrics.rule) / 2;
  const radius = Math.min(metrics.radius, width / 2, height);
  const primitives: ChromePrimitive[] = [
    {
      kind: "rect",
      x: 0,
      y: 0,
      width,
      height,
      radius: [radius, radius, 0, 0],
      fill: chrome.solo
        ? (colors.cardSolo ?? colors.cardFocused)
        : chrome.focused
          ? colors.cardFocused
          : colors.card,
    },
    {
      kind: "rect",
      x: 0,
      y: height - metrics.rule,
      width,
      height: metrics.rule,
      radius: [0, 0, 0, 0],
      fill: colors.rule,
    },
  ];
  const text = (value: string, font: ChromeFont, color: ChromeColor, x: number, room: number) => {
    const shown = ellipsize(value, room, (candidate) => measure.width(candidate, font));
    if (!shown) return;
    primitives.push({
      kind: "text",
      text: shown,
      font,
      color,
      x,
      baseline: baselineIn(middle - font.lineHeight / 2, font.lineHeight, measure.metrics(font)),
      clipRight: x + room,
    });
  };
  // Trailing group, right to left: pane menu, then the caption.
  let right = width - metrics.padEnd;
  let trailing = false;
  if (chrome.menu) {
    right -= metrics.menuBox;
    primitives.push({
      kind: "icon",
      vector: MENU_VECTOR,
      x: right + (metrics.menuBox - metrics.menuIcon) / 2,
      y: middle - metrics.menuIcon / 2,
      size: metrics.menuIcon,
      tint: colors.menu,
    });
    trailing = true;
  }
  if (chrome.caption) {
    const captionWidth = measure.width(chrome.caption, fonts.caption);
    if (trailing) right -= metrics.trailingGap;
    right -= captionWidth;
    text(chrome.caption, fonts.caption, colors.caption, right, captionWidth);
    trailing = true;
  }
  if (chrome.views) {
    if (trailing) right -= metrics.trailingGap;
    right -= viewSwitchWidth(chrome.views, fonts, measure);
    trailing = true;
  }
  const leadEnd = trailing ? right - metrics.gap : width - metrics.padEnd;
  // Leading group: agent mark, title button (title, subtitle), status glyph.
  let x = metrics.padStart;
  const tint = chrome.icon.tone === "strong" ? colors.iconStrong : colors.iconMuted;
  primitives.push({
    kind: "icon",
    vector: chrome.icon.vector,
    x,
    y: middle - metrics.icon / 2,
    size: metrics.icon,
    tint,
  });
  x += metrics.icon + metrics.gap;
  const status = statusWidth(chrome.status, tokens);
  const room = Math.max(0, leadEnd - x - (status ? metrics.gap + status : 0));
  const titleNatural = chrome.titleEditorWidth ?? measure.width(chrome.title, fonts.title);
  const subtitleNatural = chrome.subtitle ? measure.width(chrome.subtitle, fonts.subtitle) : 0;
  const natural = titleNatural + (chrome.subtitle ? metrics.gap + subtitleNatural : 0);
  const button = Math.min(natural, chrome.titleGroupWidth ?? room, room);
  const titleWidth = Math.min(titleNatural, button);
  if (chrome.titleEditorWidth === undefined)
    text(chrome.title, fonts.title, chrome.muted ? colors.titleMuted : colors.title, x, titleWidth);
  const subtitleWidth = button - titleWidth - metrics.gap;
  if (chrome.subtitle && subtitleWidth > 0)
    text(
      chrome.subtitle,
      fonts.subtitle,
      colors.subtitle,
      x + titleWidth + metrics.gap,
      subtitleWidth,
    );
  const group = Math.min(chrome.titleGroupWidth ?? button, room);
  const statusX = x + group + metrics.gap;
  // The DOM spinner uses the same reserved glyph box without repainting the canvas on each tick.
  if (chrome.status === "active") return { primitives, activeStatusX: statusX };
  if (status) primitives.push(...statusPrimitives(chrome.status, statusX, middle, tokens));
  return { primitives };
}

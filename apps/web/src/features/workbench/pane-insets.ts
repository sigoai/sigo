// Viewport insets inside a pane card (SIGO-286 single canvas): panes that can be measured use their
// own; background panes that have never been shown cannot be measured (unlaid-out while hidden), so
// they borrow from a pane with the same chrome (SIGO-296). Chrome is identified by `data-pane-chrome`
// on the card: whether a bottom status bar is present and which kind changes the inset by one bar's
// height. Borrowing the wrong one makes background terminals presize with the wrong row count, causing
// an immediate resize/reflow and an intermediate frame on first open. React-free.

import type { SurfaceRadius } from "@sigo/terminal-renderer/client";

export interface PaneInsets {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly originX: number;
  readonly originY: number;
  /** Flush card corner radii (CSS px) to mask on the single canvas; omitted when all corners are square. */
  readonly radius?: SurfaceRadius;
}

const ZERO_RADIUS: SurfaceRadius = { tl: 0, tr: 0, br: 0, bl: 0 };
/** Maximum gap (CSS px) still considered flush with the card outer edge (tolerates subpixel rounding). */
const FLUSH_EDGE_PX = 0.5;

function sameRadius(a: SurfaceRadius | undefined, b: SurfaceRadius | undefined): boolean {
  const ra = a ?? ZERO_RADIUS;
  const rb = b ?? ZERO_RADIUS;
  return (
    Math.abs(ra.tl - rb.tl) < 0.25 &&
    Math.abs(ra.tr - rb.tr) < 0.25 &&
    Math.abs(ra.br - rb.br) < 0.25 &&
    Math.abs(ra.bl - rb.bl) < 0.25
  );
}

/** Whether two measured inset snapshots match within subpixel rounding tolerance. */
export function samePaneInsets(a: PaneInsets | undefined, b: PaneInsets): boolean {
  return (
    !!a &&
    Math.abs(a.left - b.left) < 0.25 &&
    Math.abs(a.top - b.top) < 0.25 &&
    Math.abs(a.right - b.right) < 0.25 &&
    Math.abs(a.bottom - b.bottom) < 0.25 &&
    Math.abs(a.originX - b.originX) < 0.25 &&
    Math.abs(a.originY - b.originY) < 0.25 &&
    sameRadius(a.radius, b.radius)
  );
}

/** Locate the rounded card container inside a layout leaf (workbench PaneCard or standalone terminal card). */
export function cardElementFor(leaf: HTMLElement): HTMLElement {
  return (
    leaf.querySelector<HTMLElement>('[data-slot="pane-card"]') ??
    leaf.querySelector<HTMLElement>(".terminal-view") ??
    leaf
  );
}

function parseRadiusPx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** Read computed corner radii (CSS px) from a pane card element (call once per card element, not on relayout hot paths). */
export function readCardRadius(card: HTMLElement): SurfaceRadius {
  const style = getComputedStyle(card);
  const fallback = parseRadiusPx(style.borderRadius);
  const corner = (value: string) => (value ? parseRadiusPx(value) : fallback);
  return {
    tl: corner(style.borderTopLeftRadius),
    tr: corner(style.borderTopRightRadius),
    br: corner(style.borderBottomRightRadius),
    bl: corner(style.borderBottomLeftRadius),
  };
}

/** Keep card corner radii only on corners where the terminal viewport sits flush against both meeting card edges. */
export function clipRadiusFor(
  card: SurfaceRadius,
  edges: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
): SurfaceRadius | undefined {
  const flushLeft = edges.left <= FLUSH_EDGE_PX;
  const flushTop = edges.top <= FLUSH_EDGE_PX;
  const flushRight = edges.right <= FLUSH_EDGE_PX;
  const flushBottom = edges.bottom <= FLUSH_EDGE_PX;
  const tl = flushLeft && flushTop ? card.tl : 0;
  const tr = flushRight && flushTop ? card.tr : 0;
  const br = flushRight && flushBottom ? card.br : 0;
  const bl = flushLeft && flushBottom ? card.bl : 0;
  return tl > 0 || tr > 0 || br > 0 || bl > 0 ? { tl, tr, br, bl } : undefined;
}

/** Measured insets for a pane along with the card's chrome attribute at measurement time. */
export interface MeasuredInsets {
  readonly chrome: string;
  readonly insets: PaneInsets;
}

/** Card chrome marker attribute written by the pane component. */
export const PANE_CHROME_ATTRIBUTE = "data-pane-chrome";

/** Reads a pane card's chrome attribute; empty string when unmarked (no status bar). */
export function paneChrome(leaf: Element | null): string {
  return (
    leaf?.querySelector(`[${PANE_CHROME_ATTRIBUTE}]`)?.getAttribute(PANE_CHROME_ATTRIBUTE) ?? ""
  );
}

export class PaneInsetsMemory {
  readonly #typical = new Map<string, PaneInsets>();
  #latest: PaneInsets | undefined;

  /** Records measured insets for a given card chrome. */
  measured(chrome: string, insets: PaneInsets): void {
    this.#typical.set(chrome, insets);
    this.#latest = insets;
  }

  /**
   * Insets to use for layout: use own measured insets if chrome has not changed; otherwise borrow from
   * matching chrome, or fall back to the most recent measurement (off by at most one bar, corrected
   * once measured on first display).
   */
  insetsFor(own: MeasuredInsets | undefined, chrome: string): PaneInsets | undefined {
    if (own && own.chrome === chrome) return own.insets;
    return this.#typical.get(chrome) ?? own?.insets ?? this.#latest;
  }
}

// Geometry helpers for the single-canvas stage: pure rect math, DOM placement, and per-tab effective
// pane rects (including an active FLIP transition). Kept free of class state so layout, painting, and
// transition modules can share them without import cycles.
import type { LayoutNode } from "@sigo/layout/contract";
import type { SurfaceScale } from "@sigo/terminal-renderer/client";

import type { StageState, TabKey, TabState } from "./canvas-stage-model.ts";
import type { PaneInsets } from "./pane-insets.ts";
import type { Rect } from "./pane-layout.ts";

/** Place a pane card or divider element at the given rect. */
export function place(element: HTMLElement, rect: Rect) {
  const style = element.style;
  style.left = `${rect.x}px`;
  style.top = `${rect.y}px`;
  style.width = `${rect.width}px`;
  style.height = `${rect.height}px`;
}

const DEFAULT_GAP = 6;

export function readGap(element: HTMLElement): number {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue("--pane-gap"));
  return Number.isFinite(value) ? value : DEFAULT_GAP;
}

/** Card spacing tier of a Tab tree (decision 0022), matching the shell's `data-panes` attribute. */
export function densityOf(root: LayoutNode): string {
  let panes = 0;
  const count = (node: LayoutNode) => {
    if (node.type === "row" || node.type === "column")
      for (const child of node.children ?? []) count(child);
    else panes += 1;
  };
  count(root);
  return panes > 4 ? "dense" : "cards";
}

export function findNode(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return undefined;
}

export function sameRect(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export function lerpRect(from: Rect, to: Rect, progress: number, dpr: number): Rect {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const snap = (value: number) => Math.round(value * dpr) / dpr;
  const x = from.x + (to.x - from.x) * progress;
  const y = from.y + (to.y - from.y) * progress;
  const width = from.width + (to.width - from.width) * progress;
  const height = from.height + (to.height - from.height) * progress;
  const x0 = snap(x);
  const y0 = snap(y);
  const x1 = snap(x + width);
  const y1 = snap(y + height);
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

export function paneScaleFor(
  baseRect: Rect | undefined,
  insets: PaneInsets,
  clip: { readonly width: number; readonly height: number },
): SurfaceScale | undefined {
  if (!baseRect || clip.width <= 0 || clip.height <= 0) return undefined;
  const baseWidth = Math.max(0, baseRect.width - insets.left - insets.right);
  const baseHeight = Math.max(0, baseRect.height - insets.top - insets.bottom);
  if (baseWidth <= 0 || baseHeight <= 0) return undefined;
  const x = clip.width / baseWidth;
  const y = clip.height / baseHeight;
  return Math.abs(x - 1) > 1e-4 || Math.abs(y - 1) > 1e-4 ? { x, y } : undefined;
}

/** Pane rects of a tab: the active transition's interpolated rects, otherwise engine geometry. */
export function effectivePaneRects(
  state: StageState,
  key: TabKey,
  tab: TabState,
): ReadonlyMap<string, Rect> | undefined {
  const transition = state.transitions.get(key);
  if (transition) return transition.current;
  return tab.geometry?.panes;
}

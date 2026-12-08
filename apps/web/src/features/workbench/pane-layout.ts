// Layout engine (ADR-0028, SIGO-286): computes pane card and divider geometry for a tab from the
// layout tree on the client, React-free. Matches the previous flex layout: outer padding of gap; row /
// column children split main-axis space minus dividers by weight (defaulting to 1), with dividers
// occupying gap; on narrow screens rows stack vertically (matching styles.css max-width: 680px) and
// every stacked pane keeps its floor height, growing the layout past the area (which then scrolls) instead
// of squeezing cards below their header and toolbars; when a pane is zoomed, only that pane fills the area. All edges snap to the device pixel grid so
// DOM cards and canvas pane rects use the exact same coordinates and align pixel-for-pixel in the same frame.
import type { LayoutNode } from "@sigo/layout/contract";

import { MIN_PANE_PIXELS } from "./split-weights.ts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DividerGeometry {
  readonly splitId: string;
  /** Index of the child to the left (or top) of the divider. */
  readonly index: number;
  /** Children on either side are arranged vertically (column, or row on narrow screens). */
  readonly vertical: boolean;
  readonly rect: Rect;
  /** Main-axis size of the children on either side of the divider (for drag conversion, matching measureDivider). */
  readonly before: number;
  readonly after: number;
}

export interface TabGeometry {
  readonly panes: ReadonlyMap<string, Rect>;
  readonly dividers: readonly DividerGeometry[];
  /** Height the stacked panes need with their floors, outer gaps included (0 unless rows stack on a narrow screen). */
  readonly minHeight: number;
}

/** Draft weights during a drag: valid only while the split's layout weights remain equal to `base` (invalidated once persisted weights arrive). */
export interface SplitDraft {
  readonly base: readonly number[];
  readonly weights: readonly number[];
}

export interface TabLayoutInput {
  readonly root: LayoutNode;
  readonly expanded?: string | undefined;
  readonly drafts?: ReadonlyMap<string, SplitDraft> | undefined;
}

export interface LayoutArea {
  /** CSS pixel dimensions of the pane area. */
  readonly width: number;
  readonly height: number;
  /** Spacing between cards (outer margin and divider width). */
  readonly gap: number;
  readonly dpr: number;
  /** Narrow screen: stack rows vertically too. */
  readonly stackRows?: boolean | undefined;
  /** Narrow screen: smallest height a stacked pane may get (its header, toolbars, and a minimal viewport). */
  readonly paneFloor?: ((pane: string) => number) | undefined;
}

export function layoutTab(input: TabLayoutInput, area: LayoutArea): TabGeometry {
  const panes = new Map<string, Rect>();
  const dividers: DividerGeometry[] = [];
  const snap = (value: number) => Math.round(value * area.dpr) / area.dpr;
  const { gap } = area;
  const expanded = input.expanded ? findNode(input.root, input.expanded) : undefined;
  const floor = area.stackRows ? area.paneFloor : undefined;
  /** Floor height of a subtree when stacked: leaves keep their floor; every split stacks on a narrow screen. */
  const floors = new Map<LayoutNode, number>();
  function floorOf(node: LayoutNode): number {
    if (!floor) return 0;
    const known = floors.get(node);
    if (known !== undefined) return known;
    const children = node.children ?? [];
    const value =
      (node.type !== "row" && node.type !== "column") || !children.length
        ? floor(node.id)
        : children.reduce((sum, child) => sum + floorOf(child), gap * (children.length - 1));
    floors.set(node, value);
    return value;
  }
  const stacked = floorOf(expanded ?? input.root);
  const minHeight = floor ? stacked + 2 * gap : 0;
  const inner = {
    x: gap,
    y: gap,
    width: Math.max(0, area.width - 2 * gap),
    height: Math.max(0, area.height - 2 * gap, stacked),
  };

  function place(node: LayoutNode, x0: number, y0: number, x1: number, y1: number) {
    const children = node.children ?? [];
    if ((node.type !== "row" && node.type !== "column") || !children.length) {
      panes.set(node.id, rect(x0, y0, x1, y1));
      return;
    }
    const vertical = node.type === "column" || !!area.stackRows;
    const start = vertical ? y0 : x0;
    const length = Math.max(0, (vertical ? y1 : x1) - start);
    const weights = weightsOf(node, input.drafts?.get(node.id));
    const free = Math.max(0, length - gap * (children.length - 1));
    const sizes = share(free, weights, vertical ? children.map(floorOf) : undefined);
    // Unrounded start/end for each child: accumulate sizes to avoid rounding drift across siblings.
    let used = 0;
    const edges = children.map((_, index) => {
      const from = start + used + gap * index;
      used += sizes[index] ?? 0;
      return [snap(from), snap(start + used + gap * index)] as const;
    });
    children.forEach((child, index) => {
      const [from, to] = edges[index] ?? [start, start];
      if (vertical) place(child, x0, from, x1, to);
      else place(child, from, y0, to, y1);
      const next = edges[index + 1];
      if (!next) return;
      dividers.push({
        splitId: node.id,
        index,
        vertical,
        rect: vertical ? rect(x0, to, x1, next[0]) : rect(to, y0, next[0], y1),
        before: to - from,
        after: next[1] - next[0],
      });
    });
  }

  const x1 = snap(inner.x + inner.width);
  const y1 = snap(inner.y + inner.height);
  if (expanded) panes.set(expanded.id, rect(inner.x, inner.y, x1, y1));
  else place(input.root, inner.x, inner.y, x1, y1);
  return { panes, dividers, minHeight };
}

/**
 * Split `free` main-axis pixels by weight. With `floors`, a child whose weighted share falls below its floor keeps
 * the floor and the rest is shared by weight among the others (callers make `free` cover the floors' sum).
 */
function share(free: number, weights: readonly number[], floors?: readonly number[]): number[] {
  const fixed = new Map<number, number>();
  for (;;) {
    let left = free;
    let total = 0;
    weights.forEach((weight, index) => {
      const held = fixed.get(index);
      if (held === undefined) total += weight;
      else left -= held;
    });
    const sizes = weights.map(
      (weight, index) => fixed.get(index) ?? (total > 0 ? (Math.max(0, left) * weight) / total : 0),
    );
    const short = floors
      ? sizes.findIndex((size, index) => !fixed.has(index) && size < (floors[index] ?? 0))
      : -1;
    if (short < 0) return sizes;
    fixed.set(short, floors?.[short] ?? 0);
  }
}

/** Main-axis lower bounds for both subtrees flanking a divider when resizing starts. */
export interface DividerMinimums {
  readonly minBefore: number;
  readonly minAfter: number;
}

/**
 * Main-axis (`vertical`) lower bounds for both subtrees of divider `index` in split `splitId`, computed
 * from engine geometry without reading DOM nesting. Leaf floors come from `leafMinimum(pane, mainAxisSize)`;
 * cross-axis subtrees take the max of their children's minimums, while same-axis nested subtrees preserve
 * their own weights to protect whichever side hits its minimum first. `stackRows` matches `layoutTab`
 * (rows also stack vertically on narrow screens).
 */
export function dividerMinimums(
  root: LayoutNode,
  target: { readonly splitId: string; readonly index: number },
  geometry: TabGeometry,
  axis: { readonly vertical: boolean; readonly stackRows?: boolean | undefined },
  leafMinimum: (pane: string, size: number) => number,
): DividerMinimums | undefined {
  const { vertical, stackRows } = axis;
  const children = findNode(root, target.splitId)?.children ?? [];
  const before = children[target.index];
  const after = children[target.index + 1];
  if (!before || !after) return undefined;
  /** Main-axis span covered by panes in a subtree (union of pane rects). */
  function extent(node: LayoutNode): number {
    let from = Infinity;
    let to = -Infinity;
    for (const pane of leaves(node)) {
      const box = geometry.panes.get(pane);
      if (!box) continue;
      from = Math.min(from, vertical ? box.y : box.x);
      to = Math.max(to, vertical ? box.y + box.height : box.x + box.width);
    }
    return to > from ? to - from : 0;
  }
  function minimum(node: LayoutNode): number {
    if (node.type !== "row" && node.type !== "column") {
      const size = extent(node);
      return size ? leafMinimum(node.id, size) : MIN_PANE_PIXELS;
    }
    const nested = (node.children ?? []).filter((child) => extent(child) > 0);
    if (!nested.length) return MIN_PANE_PIXELS;
    const along = node.type === "column" || !!stackRows;
    if (along !== vertical) return Math.max(...nested.map(minimum));
    const total = nested.reduce((sum, child) => sum + extent(child), 0);
    return (
      extent(node) -
      total +
      total * Math.max(...nested.map((child) => minimum(child) / extent(child)))
    );
  }
  return { minBefore: minimum(before), minAfter: minimum(after) };
}

function leaves(node: LayoutNode): string[] {
  if (node.type === "row" || node.type === "column") return (node.children ?? []).flatMap(leaves);
  return [node.id];
}

function rect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

/** Layout weights for this split (defaults to 1 when omitted, matching CSS flex-grow). */
export function storedWeights(node: LayoutNode): number[] {
  return (node.children ?? []).map((child) => {
    const weight = child.size?.weight;
    return typeof weight === "number" && weight > 0 ? weight : 1;
  });
}

function weightsOf(node: LayoutNode, draft: SplitDraft | undefined): readonly number[] {
  const stored = storedWeights(node);
  if (
    draft &&
    draft.weights.length === stored.length &&
    draft.base.length === stored.length &&
    draft.base.every((weight, index) => weight === stored[index])
  )
    return draft.weights;
  return stored;
}

function findNode(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return undefined;
}

/** Padding around the viewport (8px on each side from terminal host p-2). */
const CONTENT_PADDING = 16;

/** Viewport inner dimensions (clientWidth / clientHeight) -> cols/rows (matching preferredGrid in terminal-session-types). */
export function paneGridFor(
  client: { readonly width: number; readonly height: number },
  cell: { readonly width: number; readonly height: number },
): { cols: number; rows: number } {
  return {
    cols: Math.max(2, Math.floor((client.width - CONTENT_PADDING) / cell.width)),
    rows: Math.max(2, Math.floor((client.height - CONTENT_PADDING) / cell.height)),
  };
}

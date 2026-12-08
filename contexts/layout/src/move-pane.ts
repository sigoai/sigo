import type { LayoutNode, MovePaneIntent, MovePaneZone } from "./contract.ts";
import { layoutIds } from "./ids.ts";

/** Result of applying a `move-pane` intent to a tab's layout tree. */
export type MovePaneResult =
  | { readonly kind: "updated"; readonly root: LayoutNode }
  | { readonly kind: "noop" }
  | { readonly kind: "obsolete" };

/** Subset of `MovePaneIntent` needed to transform a single tab's layout tree. */
export type MovePaneInput = Pick<MovePaneIntent, "paneId" | "target" | "id">;

type SplitType = "row" | "column";
type EdgeZone = Exclude<MovePaneZone, "center">;

const MAX_NODE_ID_LENGTH = 256;

function findBlock(node: LayoutNode, paneId: string): LayoutNode | undefined {
  if (node.type === "block") return node.id === paneId ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const found = findBlock(child, paneId);
    if (found) return found;
  }
  return undefined;
}

function positiveWeight(node: LayoutNode): number {
  const weight = node.size?.weight;
  return typeof weight === "number" && weight > 0 ? weight : 1;
}

/** Place `node` into `slot`'s position while keeping `slot`'s split weight (or lack thereof). */
function withSlotSize(node: LayoutNode, slot: LayoutNode): LayoutNode {
  if (slot.size !== undefined) return { ...node, size: slot.size };
  if (node.size === undefined) return node;
  const { size: _removed, ...rest } = node;
  return rest;
}

function withWeight(node: LayoutNode, weight: number): LayoutNode {
  return { ...node, size: { weight } };
}

function withTargetWeight(target: LayoutNode, weight: number): LayoutNode {
  return {
    ...target,
    size: target.size ? { ...target.size, weight } : { weight },
  };
}

function splitDirectionFor(zone: EdgeZone): SplitType {
  return zone === "left" || zone === "right" ? "row" : "column";
}

function isBeforeZone(zone: EdgeZone): boolean {
  return zone === "left" || zone === "top";
}

function collectIds(node: LayoutNode, into: Set<string>): void {
  into.add(node.id);
  if (node.type !== "row" && node.type !== "column") return;
  for (const child of node.children ?? []) collectIds(child, into);
}

/** Derive a deterministic wrapper group ID matching `layoutIds` when `intentId` is present. */
function resolveGroupId(
  root: LayoutNode,
  intentId: string | undefined,
  fallbackBase: string,
): string {
  if (intentId) return layoutIds({ id: intentId }).groupId;
  const existing = new Set<string>();
  collectIds(root, existing);
  const base = fallbackBase.slice(0, MAX_NODE_ID_LENGTH - 12);
  if (!existing.has(base)) return base;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
}

function swapBlocks(node: LayoutNode, source: LayoutNode, target: LayoutNode): LayoutNode {
  if (node.type === "block") {
    if (node.id === source.id) return withSlotSize(target, source);
    if (node.id === target.id) return withSlotSize(source, target);
    return node;
  }
  if ((node.type !== "row" && node.type !== "column") || !node.children) return node;
  let changed = false;
  const children = node.children.map((child) => {
    const next = swapBlocks(child, source, target);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

/**
 * True when `sourceId` is already immediately before/after `targetId` in a parent of `splitType`,
 * so dropping on that edge produces an equivalent position without touching weights.
 */
function isAdjacentSiblingNoop(
  node: LayoutNode,
  sourceId: string,
  targetId: string,
  splitType: SplitType,
  insertBefore: boolean,
): boolean {
  if ((node.type !== "row" && node.type !== "column") || !node.children) return false;
  if (node.type === splitType) {
    const sourceIndex = node.children.findIndex(
      (child) => child.type === "block" && child.id === sourceId,
    );
    if (sourceIndex >= 0) {
      const targetIndex = node.children.findIndex(
        (child) => child.type === "block" && child.id === targetId,
      );
      if (targetIndex >= 0) {
        return insertBefore ? sourceIndex + 1 === targetIndex : sourceIndex - 1 === targetIndex;
      }
    }
  }
  return node.children.some((child) =>
    isAdjacentSiblingNoop(child, sourceId, targetId, splitType, insertBefore),
  );
}

/**
 * Remove `paneId` from its parent; collapse any touched parent left with a single child so that
 * child inherits the parent's `size`. Untouched subtrees are returned by reference unchanged.
 */
function removeBlock(node: LayoutNode, paneId: string): LayoutNode | null | undefined {
  if (node.type === "block") return node.id === paneId ? null : undefined;
  if ((node.type !== "row" && node.type !== "column") || !node.children) return undefined;
  for (const [index, child] of node.children.entries()) {
    const updated = removeBlock(child, paneId);
    if (updated === undefined) continue;
    const children = node.children.toSpliced(index, 1, ...(updated ? [updated] : []));
    if (children.length === 0) return null;
    if (children.length === 1) {
      const only = children[0];
      return only ? withSlotSize(only, node) : null;
    }
    return { ...node, children };
  }
  return undefined;
}

function wrapPair(
  groupId: string,
  splitType: SplitType,
  sourceBlock: LayoutNode,
  targetBlock: LayoutNode,
  insertBefore: boolean,
): LayoutNode {
  const sourceChild = withWeight(sourceBlock, 1);
  const targetChild = withWeight(targetBlock, 1);
  const children = insertBefore ? [sourceChild, targetChild] : [targetChild, sourceChild];
  return {
    id: groupId,
    type: splitType,
    ...(targetBlock.size !== undefined && { size: targetBlock.size }),
    children,
  };
}

/**
 * Insert `sourceBlock` beside `targetId`: as a sibling when the target's parent already matches
 * `splitType` (splitting target's weight equally), or wrapped in a new `row`/`column` inheriting
 * target's `size`.
 */
function insertBesideTarget(
  node: LayoutNode,
  sourceBlock: LayoutNode,
  targetId: string,
  splitType: SplitType,
  insertBefore: boolean,
  groupId: string,
): LayoutNode | undefined {
  if (node.type === "block") {
    return node.id === targetId
      ? wrapPair(groupId, splitType, sourceBlock, node, insertBefore)
      : undefined;
  }
  if ((node.type !== "row" && node.type !== "column") || !node.children) return undefined;

  const directIndex = node.children.findIndex(
    (child) => child.type === "block" && child.id === targetId,
  );
  if (directIndex >= 0) {
    const target = node.children[directIndex];
    if (!target) return undefined;
    if (node.type === splitType) {
      const half = positiveWeight(target) / 2;
      const nextSource = withWeight(sourceBlock, half);
      const nextTarget = withTargetWeight(target, half);
      const pair = insertBefore ? [nextSource, nextTarget] : [nextTarget, nextSource];
      return { ...node, children: node.children.toSpliced(directIndex, 1, ...pair) };
    }
    const wrapped = wrapPair(groupId, splitType, sourceBlock, target, insertBefore);
    return { ...node, children: node.children.toSpliced(directIndex, 1, wrapped) };
  }

  for (const [index, child] of node.children.entries()) {
    const updated = insertBesideTarget(
      child,
      sourceBlock,
      targetId,
      splitType,
      insertBefore,
      groupId,
    );
    if (updated === undefined) continue;
    return { ...node, children: node.children.toSpliced(index, 1, updated) };
  }
  return undefined;
}

function applyOuterMove(
  root: LayoutNode,
  sourceBlock: LayoutNode,
  zone: EdgeZone,
  intentId: string | undefined,
): MovePaneResult {
  const splitType = splitDirectionFor(zone);
  const insertBefore = isBeforeZone(zone);
  if (root.type === "block") return { kind: "noop" };
  if (root.type === splitType && root.children && root.children.length > 0) {
    const boundary = insertBefore ? root.children[0] : root.children.at(-1);
    if (boundary?.type === "block" && boundary.id === sourceBlock.id) {
      return { kind: "noop" };
    }
  }

  const reduced = removeBlock(root, sourceBlock.id);
  if (reduced === undefined) return { kind: "obsolete" };
  if (reduced === null) return { kind: "noop" };

  if (reduced.type === splitType && reduced.children && reduced.children.length > 0) {
    const totalWeight = reduced.children.reduce((sum, child) => sum + positiveWeight(child), 0);
    const inserted = withWeight(sourceBlock, totalWeight / reduced.children.length);
    const children = insertBefore
      ? [inserted, ...reduced.children]
      : [...reduced.children, inserted];
    return { kind: "updated", root: { ...reduced, children } };
  }

  const groupId = resolveGroupId(root, intentId, `g-${splitType}-root-${sourceBlock.id}`);
  const nextSource = withWeight(sourceBlock, 1);
  const nextReduced = withWeight(reduced, 1);
  const children = insertBefore ? [nextSource, nextReduced] : [nextReduced, nextSource];
  return { kind: "updated", root: { id: groupId, type: splitType, children } };
}

/**
 * Pure shared reducer for `move-pane` (ADR-0020, SIGO-433, SIGO-437).
 *
 * Supports center swap (keeping slot weights in place), pane edge insertion (sibling insertion on
 * matching direction, wrapper creation on perpendicular direction, single-child parent collapse
 * with weight inheritance), and layout outer-edge insertion (root sibling or wrapper). Preserves
 * block IDs, extra fields, and unknown node types verbatim.
 */
export function applyMovePane(root: LayoutNode, intent: MovePaneInput): MovePaneResult {
  const { paneId, target } = intent;
  if (target.paneId === "root") {
    if (target.zone === "center") return { kind: "obsolete" };
    const sourceBlock = findBlock(root, paneId);
    if (!sourceBlock) return { kind: "obsolete" };
    return applyOuterMove(root, sourceBlock, target.zone, intent.id);
  }

  const sourceBlock = findBlock(root, paneId);
  if (!sourceBlock) return { kind: "obsolete" };
  if (paneId === target.paneId) return { kind: "noop" };
  const targetBlock = findBlock(root, target.paneId);
  if (!targetBlock) return { kind: "obsolete" };

  if (target.zone === "center") {
    return { kind: "updated", root: swapBlocks(root, sourceBlock, targetBlock) };
  }

  const splitType = splitDirectionFor(target.zone);
  const insertBefore = isBeforeZone(target.zone);
  if (isAdjacentSiblingNoop(root, paneId, target.paneId, splitType, insertBefore)) {
    return { kind: "noop" };
  }

  const reduced = removeBlock(root, paneId);
  if (!reduced) return { kind: "obsolete" };
  const groupId = resolveGroupId(root, intent.id, `g-${splitType}-${target.paneId}-${paneId}`);
  const inserted = insertBesideTarget(
    reduced,
    sourceBlock,
    target.paneId,
    splitType,
    insertBefore,
    groupId,
  );
  return inserted ? { kind: "updated", root: inserted } : { kind: "obsolete" };
}

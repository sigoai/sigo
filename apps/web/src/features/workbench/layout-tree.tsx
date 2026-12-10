import type { LayoutNode } from "@sigo/layout/contract";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { PaneCardChromeContext, type PaneCardChrome } from "../../ui/pane-card.tsx";
import type { CanvasStage, TabKey } from "./canvas-stage.ts";
import { paneChromeOf } from "./pane-chrome-icons.ts";
import { canRunShortcut, consumeFocusKey } from "./shortcuts.ts";
import { dragWeights, pairPercent, type DragStart } from "./split-weights.ts";

// Layout tree for the pane area: row / column split space by flex weight, with a draggable divider between adjacent panes.
// Only local draft state changes during drag; onResize is committed once on release (resize-split).
// Flat rendering (SIGO-339): cards and dividers are direct children of the tab panel, keyed by pane id or split id plus following child id,
// with positions computed by the single-canvas layout engine and written onto elements (SIGO-286). The tree only determines this flat list
// (depth-first, preserving screen-reader and Tab order) without nested DOM: collapsing, splitting, or removing a nested cell keeps other panes
// under the same parent so React never remounts them (preserving terminal connections, local VT mounts, canvas bindings, and focus).
// Drag drafts are forwarded synchronously to the engine in pointermove so cards, canvas, and rows/columns reflow on the same frame.

export interface SplitResize {
  splitId: string;
  sizes: { id: string; weight: number }[];
}

export interface DividerTarget {
  splitId: string;
  index: number;
}

export interface SplitPreview extends DividerTarget {
  offset: number;
  vertical: boolean;
}

export function focusedDivider(node: LayoutNode, paneId: string): DividerTarget | undefined {
  if (node.type !== "row" && node.type !== "column") return;
  const children = node.children ?? [];
  const index = children.findIndex((child) => containsPane(child, paneId));
  const child = children[index];
  if (!child) return;
  return (
    focusedDivider(child, paneId) ??
    (children.length > 1 ? { splitId: node.id, index: Math.max(0, index - 1) } : undefined)
  );
}

/** Single-canvas layout engine and the tab this tree belongs to. */
export interface TreeEngine {
  stage: CanvasStage;
  tab: TabKey;
}

interface TreeProps {
  root: LayoutNode;
  engine: TreeEngine;
  expanded: string | undefined;
  /** Disable dragging when write-back is unavailable (layout not loaded or previous edit unconfirmed). */
  resizeDisabled: boolean;
  onResize: (resize: SplitResize) => void;
  onAdjust: (target: DividerTarget, element: HTMLElement) => boolean;
  preview: SplitPreview | undefined;
  renderPane: (node: LayoutNode) => ReactNode;
}

/** Draft weights for the split currently being dragged: valid only while the stored weights are unchanged (a post-commit snapshot invalidates the draft without flashing old ratios). */
interface Draft {
  splitId: string;
  base: string;
  weights: number[];
}

/** Flattened sequence of layout tree items (depth-first): panes and dividers between adjacent siblings. */
type TreeItem =
  | { kind: "pane"; node: LayoutNode }
  | { kind: "divider"; split: LayoutNode; index: number; next: string };

function flatten(node: LayoutNode, items: TreeItem[] = []): TreeItem[] {
  if (node.type !== "row" && node.type !== "column") {
    items.push({ kind: "pane", node });
    return items;
  }
  (node.children ?? []).forEach((child, index) => {
    if (index > 0) items.push({ kind: "divider", split: node, index: index - 1, next: child.id });
    flatten(child, items);
  });
  return items;
}

/** Identity key for a split's stored weights: once layout weights change (new snapshot after write-back), any older draft no longer applies. */
function weightsBase(split: LayoutNode): string {
  return JSON.stringify(
    (split.children ?? []).map((child) => [child.id, child.size?.weight ?? null]),
  );
}

/** Forwards the title bar content of the card inside a leaf to the stage, which draws the title bar natively (SIGO-529). */
function LeafChrome({
  engine,
  pane,
  children,
}: {
  engine: TreeEngine;
  pane: string;
  children: ReactNode;
}) {
  const { stage, tab } = engine;
  const publish = (chrome: PaneCardChrome | undefined) =>
    stage.setPaneChrome(tab, pane, chrome && paneChromeOf(chrome));
  return <PaneCardChromeContext value={publish}>{children}</PaneCardChromeContext>;
}

export function LayoutTree({
  root,
  engine,
  expanded,
  resizeDisabled,
  onResize,
  onAdjust,
  preview,
  renderPane,
}: TreeProps) {
  const [draft, setDraft] = useState<Draft>();
  return flatten(root).map((item) => {
    if (item.kind === "pane") {
      const { node } = item;
      return (
        <div
          key={`pane:${node.id}`}
          ref={(element) => {
            engine.stage.registerLeaf(engine.tab, node.id, element);
            return () => engine.stage.registerLeaf(engine.tab, node.id, null);
          }}
          className="layout-leaf"
          data-layout-pane={node.id}
          tabIndex={-1}
          hidden={!!expanded && expanded !== node.id}
        >
          <LeafChrome engine={engine} pane={node.id}>
            {renderPane(node)}
          </LeafChrome>
        </div>
      );
    }
    // While zoomed, only the expanded pane is visible and dividers are hidden.
    if (expanded) return null;
    const { split, index } = item;
    const splitId = split.id;
    const children = split.children ?? [];
    const stored = children.map((child) => child.size?.weight ?? 1);
    const base = weightsBase(split);
    const weights = draft?.splitId === splitId && draft.base === base ? draft.weights : stored;
    return (
      <SplitDivider
        key={`divider:${splitId}:${item.next}`}
        splitId={splitId}
        split={split.type === "row" ? "row" : "column"}
        index={index}
        engine={engine}
        weights={weights}
        disabled={resizeDisabled}
        preview={preview?.splitId === splitId && preview.index === index ? preview : undefined}
        onAdjust={(element) => onAdjust({ splitId, index }, element)}
        onDraft={(next) => setDraft({ splitId, base, weights: next })}
        onCommit={(next) => {
          if (next.every((weight, at) => weight === stored[at])) return;
          onResize({
            splitId,
            sizes: children.map((child, at) => ({ id: child.id, weight: next[at] ?? 1 })),
          });
        }}
      />
    );
  });
}

function SplitDivider({
  splitId,
  split,
  index,
  engine,
  weights,
  disabled,
  preview,
  onAdjust,
  onDraft,
  onCommit,
}: {
  splitId: string;
  /** Direction of the owning split: vertical bar inside a row, horizontal bar inside a column (rows stack vertically on narrow screens via CSS). */
  split: "row" | "column";
  index: number;
  engine: TreeEngine;
  weights: readonly number[];
  disabled: boolean;
  preview: SplitPreview | undefined;
  onAdjust: (element: HTMLElement) => boolean;
  onDraft: (weights: number[]) => void;
  onCommit: (weights: readonly number[]) => void;
}) {
  const drag = useRef<{ start: DragStart; pointer: number; vertical: boolean; latest: number[] }>(
    undefined,
  );
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0) return;
    const measured = engine.stage.measureDivider(engine.tab, splitId, index);
    if (!measured) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      vertical: measured.vertical,
      start: { ...measured, index, weights },
      pointer: measured.vertical ? event.clientY : event.clientX,
      latest: [...weights],
    };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const pointer = current.vertical ? event.clientY : event.clientX;
    current.latest = dragWeights(current.start, pointer - current.pointer);
    // Single canvas: pass synchronously to the layout engine first (cards, canvas, and rows/columns update this frame); React draft only feeds screen-reader values.
    engine.stage.setDraft(engine.tab, splitId, current.latest);
    onDraft(current.latest);
  }

  function onPointerEnd() {
    const current = drag.current;
    drag.current = undefined;
    if (current) onCommit(current.latest);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      disabled ||
      event.key !== "Enter" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.repeat ||
      !canRunShortcut(event.nativeEvent) ||
      !onAdjust(event.currentTarget)
    )
      return;
    consumeFocusKey(event.nativeEvent);
    event.stopPropagation();
  }

  return (
    <div
      ref={(element) => {
        engine.stage.registerDivider(engine.tab, splitId, index, element);
        return () => engine.stage.registerDivider(engine.tab, splitId, index, null);
      }}
      className="layout-divider"
      data-layout-split={splitId}
      data-split={split}
      data-divider-index={index}
      role="separator"
      aria-label="Resize pane"
      aria-orientation={split === "row" ? "vertical" : "horizontal"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pairPercent(weights, index)}
      aria-disabled={disabled || undefined}
      aria-keyshortcuts="Enter"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
    >
      {preview && (
        <span
          aria-hidden="true"
          className="layout-divider-preview"
          style={{ translate: preview.vertical ? `0 ${preview.offset}px` : `${preview.offset}px` }}
        />
      )}
    </div>
  );
}

export function findPane(node: LayoutNode, paneId: string): LayoutNode | undefined {
  if (node.type === "row" || node.type === "column") {
    for (const child of node.children ?? []) {
      const found = findPane(child, paneId);
      if (found) return found;
    }
    return undefined;
  }
  return node.id === paneId ? node : undefined;
}

export function containsPane(node: LayoutNode, paneId: string): boolean {
  return findPane(node, paneId) !== undefined;
}

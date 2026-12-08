import type { LayoutIntent, LayoutNode } from "@sigo/layout/contract";
import { useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";
import type { DividerMeasure } from "./canvas-stage.ts";
import type { DividerTarget, SplitResize } from "./layout-tree.tsx";
import { pausePaneInput } from "./pane-requests.ts";
import { consumeFocusKey, retainFocusKey } from "./shortcuts.ts";
import { dragWeights, MIN_PANE_PIXELS, pairPercent, type DragStart } from "./split-weights.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";

type MoveDraft = {
  kind: "move-tab";
  tabId: string;
  name: string;
  from: number;
  index: number;
  count: number;
};
type ResizeDraft = {
  kind: "resize-split";
  target: DividerTarget;
  children: readonly LayoutNode[];
  vertical: boolean;
  start: DragStart;
  offset: number;
};
type Draft = MoveDraft | ResizeDraft;
type Adjustment = { scope: string; version: number; draft: Draft };
type Invalidated = "layout-changed" | "geometry-changed";

function locateSplit(node: LayoutNode, splitId: string): LayoutNode | undefined {
  if (node.type !== "row" && node.type !== "column") return;
  if (node.id === splitId) return node;
  for (const child of node.children ?? []) {
    const found = locateSplit(child, splitId);
    if (found) return found;
  }
}

function resizePreview(draft: ResizeDraft): SplitResize {
  const weights = dragWeights(draft.start, draft.offset);
  return {
    splitId: draft.target.splitId,
    sizes: draft.children.map(({ id }, index) => ({ id, weight: weights[index] ?? 1 })),
  };
}

function editedIntent(
  draft: Draft,
  spaceId: string,
  selectedTabId: string,
): LayoutIntent | undefined {
  if (draft.kind === "move-tab") {
    if (draft.index !== draft.from)
      return { kind: "move-tab", spaceId, tabId: draft.tabId, index: draft.index };
    return;
  }
  const preview = resizePreview(draft);
  if (preview.sizes.some(({ weight }, index) => weight !== draft.start.weights[index]))
    return { kind: "resize-split", spaceId, tabId: selectedTabId, ...preview };
}

/** Sizes and lower bounds on both sides of a divider (engine geometry, see `CanvasStage.measureDivider`); undefined if absent from current layout. */
export type MeasureDivider = (target: DividerTarget) => DividerMeasure | undefined;

function resizeGeometryChanged(
  now: DividerMeasure | undefined,
  start: DragStart,
  vertical: boolean,
): boolean {
  return (
    !now ||
    now.vertical !== vertical ||
    Math.abs(now.before - start.before) > 0.5 ||
    Math.abs(now.after - start.after) > 0.5
  );
}

function stepDraft(draft: Draft, direction: -1 | 1): Draft {
  if (draft.kind === "move-tab")
    return { ...draft, index: Math.max(0, Math.min(draft.count - 1, draft.index + direction)) };
  const { before, after, minBefore = MIN_PANE_PIXELS, minAfter = MIN_PANE_PIXELS } = draft.start;
  const step = (before + after) * 0.05 * direction;
  return {
    ...draft,
    offset: Math.min(after - minAfter, Math.max(minBefore - before, draft.offset + step)),
  };
}

export function useWorkspaceAdjustment({
  spaceId,
  tab,
  focused,
  version,
  blocked,
  measure,
  submit,
}: {
  spaceId: string | undefined;
  tab: { id: string; root: LayoutNode } | undefined;
  focused: string | undefined;
  version: number | undefined;
  blocked: boolean;
  measure: MeasureDivider;
  submit: (intent: LayoutIntent, version: number) => boolean;
}) {
  const [adjustment, setAdjustment] = useState<Adjustment | Invalidated>();
  const focusReturn = useRef<{
    generation: number;
    resume: (() => void) | undefined;
    fallback: HTMLElement | undefined;
  }>(undefined);
  const focus = useWorkbenchOverlays();
  const scope = JSON.stringify([spaceId, tab?.id]);
  const current = typeof adjustment === "object" ? adjustment : undefined;
  if (current && (current.scope !== scope || current.version !== version || blocked))
    setAdjustment("layout-changed");
  const draft = current?.draft;
  const resizeStart = draft?.kind === "resize-split" ? draft.start : undefined;
  const resizeVertical = draft?.kind === "resize-split" ? draft.vertical : undefined;
  const resizeTarget = draft?.kind === "resize-split" ? draft.target : undefined;
  const measureNow = useEffectEvent(measure);

  useLayoutEffect(() => {
    if (adjustment === "layout-changed") toast.error("Layout changed. Start the adjustment again.");
    if (adjustment === "geometry-changed")
      toast.error("Pane size changed. Start the adjustment again.");
  }, [adjustment]);
  useLayoutEffect(() => {
    const panel = focusReturn.current?.fallback?.closest(".workspace-tree");
    if (!panel || !resizeTarget || !resizeStart || resizeVertical === undefined) return;
    const check = () => {
      if (!resizeGeometryChanged(measureNow(resizeTarget), resizeStart, resizeVertical)) return;
      setAdjustment((state) =>
        typeof state === "object" &&
        state.draft.kind === "resize-split" &&
        state.draft.start === resizeStart
          ? "geometry-changed"
          : state,
      );
    };
    // Card positions and sizes are written onto pane elements by the layout engine: re-check divider geometry whenever any card box changes.
    const observer = new ResizeObserver(check);
    observer.observe(panel);
    for (const leaf of panel.querySelectorAll("[data-layout-pane]")) observer.observe(leaf);
    window.addEventListener("resize", check);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [resizeTarget, resizeStart, resizeVertical]);
  const abandonFocus = useEffectEvent(() => {
    const previous = focusReturn.current;
    if (!previous) return;
    focusReturn.current = undefined;
    previous.resume?.();
    focus.forgetFocus(previous.generation);
  });
  useLayoutEffect(() => () => abandonFocus(), []);

  function visiblePanel() {
    if (!spaceId || !tab) return null;
    return document.querySelector(
      `.workspace-tree[data-scene-space="${CSS.escape(spaceId)}"][data-scene-tab="${CSS.escape(tab.id)}"]:not([hidden]):not([inert])`,
    );
  }

  function begin(next: Draft, fallback?: HTMLElement) {
    if (current || focusReturn.current || blocked || version === undefined || !spaceId)
      return false;
    const viewport = visiblePanel()
      ?.querySelector(`[data-layout-pane="${CSS.escape(focused ?? "")}"]`)
      ?.querySelector(".terminal-viewport");
    focusReturn.current = {
      generation: focus.captureFocus(),
      resume: viewport ? pausePaneInput(viewport) : undefined,
      fallback,
    };
    setAdjustment({ scope, version, draft: next });
    return true;
  }

  function move(tabId: string, tabs: readonly { id: string; name: string }[]) {
    const from = tabs.findIndex(({ id }) => id === tabId);
    const item = tabs[from];
    if (!item || tabs.length < 2) return false;
    const button = document.querySelector<HTMLElement>(
      `[data-workspace-tab="${CSS.escape(tabId)}"]`,
    );
    return begin(
      { kind: "move-tab", tabId, name: item.name, from, index: from, count: tabs.length },
      button ?? undefined,
    );
  }

  function resize(target: DividerTarget, opener?: HTMLElement) {
    const branch = tab && locateSplit(tab.root, target.splitId);
    const children = branch?.children;
    if (!children?.[target.index + 1]) return false;
    const divider = visiblePanel()?.querySelector<HTMLElement>(
      `.layout-divider[data-layout-split="${CSS.escape(target.splitId)}"][data-divider-index="${target.index}"]`,
    );
    if (!divider || (opener && opener !== divider)) return false;
    const measured = measure(target);
    if (!measured || measured.before + measured.after <= measured.minBefore + measured.minAfter)
      return false;
    const { vertical } = measured;
    return begin(
      {
        kind: "resize-split",
        target,
        vertical,
        children,
        start: {
          ...measured,
          index: target.index,
          weights: children.map((child) => child.size?.weight ?? 1),
        },
        offset: 0,
      },
      divider,
    );
  }

  function stop() {
    setAdjustment(undefined);
  }

  function restore() {
    const previous = focusReturn.current;
    if (!previous) return;
    focusReturn.current = undefined;
    previous.resume?.();
    focus.restoreFocus(previous.generation, () => {
      if (previous.fallback?.isConnected && previous.fallback.getClientRects().length)
        previous.fallback.focus({ preventScroll: true });
      else if (focused)
        visiblePanel()
          ?.querySelector<HTMLElement>(`[data-layout-pane="${CSS.escape(focused)}"]`)
          ?.focus({ preventScroll: true });
    });
  }

  function confirm() {
    if (!current || !spaceId || !tab) return;
    const { draft, version } = current;
    if (
      draft.kind === "resize-split" &&
      resizeGeometryChanged(measure(draft.target), draft.start, draft.vertical)
    ) {
      setAdjustment("geometry-changed");
      return;
    }
    const intent = editedIntent(draft, spaceId, tab.id);
    if (intent && !submit(intent, version))
      toast.error("Cannot save layout right now. Start the adjustment again.");
    stop();
  }

  function step(direction: -1 | 1) {
    setAdjustment((state) =>
      typeof state === "object" ? { ...state, draft: stepDraft(state.draft, direction) } : state,
    );
  }

  return {
    move,
    resize,
    movePreview: draft?.kind === "move-tab" ? draft : undefined,
    splitPreview:
      draft?.kind === "resize-split"
        ? { ...draft.target, offset: draft.offset, vertical: draft.vertical }
        : undefined,
    dialog: (
      <AdjustmentDialog draft={draft} stop={stop} confirm={confirm} step={step} restore={restore} />
    ),
  };
}

function AdjustmentDialog({
  draft,
  stop,
  confirm,
  step,
  restore,
}: {
  draft: Draft | undefined;
  stop: () => void;
  confirm: () => void;
  step: (direction: -1 | 1) => void;
  restore: () => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const vertical = draft?.kind === "resize-split" && draft.vertical;
  const [less, more] = vertical ? ["Up", "Down"] : ["Left", "Right"];
  function onKeyDown(event: KeyboardEvent) {
    if (!draft || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const [backward, forward] = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement) {
      retainFocusKey(event.nativeEvent);
      return;
    }
    if (![backward, forward, "Enter"].includes(event.key)) return;
    if (!consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    if (event.key === "Enter") confirm();
    else step(event.key === backward ? -1 : 1);
  }
  const ratio =
    draft?.kind === "resize-split"
      ? pairPercent(
          resizePreview(draft).sizes.map(({ weight }) => weight),
          draft.target.index,
        )
      : undefined;
  return (
    <Dialog open={!!draft} onOpenChange={(open) => !open && stop()} closeOnRouteChange={false}>
      <DialogContent
        ref={content}
        size="sm"
        anchor="top"
        overlay={false}
        showCloseButton={false}
        onKeyDownCapture={onKeyDown}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          const escape = !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
          if (escape && consumeFocusKey(event)) stop();
          event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restore();
        }}
      >
        <DialogHeader>
          <DialogTitle>{draft?.kind === "move-tab" ? "Move tab" : "Resize pane"}</DialogTitle>
          <DialogDescription>
            Press arrow keys ({less} or {more}) to preview. Press Enter to save or Escape to cancel.
            When a button is focused, Enter or Space activates it.
          </DialogDescription>
        </DialogHeader>
        <p role="status" className="text-sm text-fg-muted">
          {draft?.kind === "move-tab"
            ? `${draft.name}, tab ${draft.index + 1} of ${draft.count}`
            : ratio !== undefined && `Split ratio ${ratio}% / ${100 - ratio}%`}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => step(-1)}>
            {less}
          </Button>
          <Button variant="outline" onClick={() => step(1)}>
            {more}
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={stop}>
            Cancel
          </Button>
          <Button onClick={confirm}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

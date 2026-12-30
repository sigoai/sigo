import { type Accessor, type AnimatedNode, type AnimatedValue, computed, type Signal } from "nsh";
import type { PaneSummarySnapshot, ScratchSnapshot } from "sigo-native";

import {
  computeScratchSheetRect,
  resolveScratchFallbackGrid,
  type ScratchSheetRect,
  type ScratchStageBounds,
  scratchHeightMax,
  scratchHeightMin,
  scratchHiddenOffset,
  scratchRootName,
} from "./scratch-sheet-model.ts";
import {
  scratchSheetContentStyle,
  scratchSheetOpenAsPaneClass,
  scratchSheetPillClass,
  scratchSheetShadow,
  scratchSheetStatusAction,
  scratchSheetStatusCopy,
} from "./scratch-sheet-view.ts";

export interface ScratchSheetDisplayState {
  readonly display: Accessor<ScratchSnapshot>;
  readonly rootName: Accessor<string>;
  readonly dimmed: Accessor<boolean>;
  readonly busyAsPane: Accessor<boolean>;
  readonly canOpenAsPane: Accessor<boolean>;
  readonly showTerminal: Accessor<boolean>;
  readonly scratchPane: Accessor<PaneSummarySnapshot | undefined>;
  readonly sheetLabel: Accessor<string>;
  readonly zoomLabel: Accessor<string>;
  readonly statusCopy: Accessor<string>;
  readonly statusAction: Accessor<string | null>;
  readonly errorNoticeVisible: Accessor<boolean>;
}

export function createScratchSheetDisplayState(input: {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: { readonly panes: Accessor<readonly PaneSummarySnapshot[]> };
  readonly coreLost?: Accessor<boolean>;
  readonly exiting: Accessor<boolean>;
  readonly localBusy: Accessor<boolean>;
  readonly retained: Signal<ScratchSnapshot>;
}): ScratchSheetDisplayState {
  const display = computed<ScratchSnapshot>(() => {
    const current = input.scratch();
    return current.open ? current : input.retained();
  });
  const busyAsPane = computed(() => display().placement === "placing" || input.localBusy());
  return {
    display,
    rootName: computed(() => scratchRootName(display())),
    dimmed: computed(
      () => !input.exiting() && (Boolean(input.coreLost?.()) || display().phase === "core_lost"),
    ),
    busyAsPane,
    canOpenAsPane: computed(() => display().phase === "ready" && !busyAsPane() && !input.exiting()),
    showTerminal: computed(
      () =>
        display().terminalId.length > 0 &&
        display().paneId.length > 0 &&
        (display().phase === "ready" || display().phase === "core_lost"),
    ),
    scratchPane: computed(() => {
      const id = display().paneId;
      return input.snapshot.panes().find((pane) => pane.paneId === id);
    }),
    sheetLabel: computed(() => {
      const name = scratchRootName(display());
      return name.length > 0 ? `Scratch · ${name}` : "Scratch";
    }),
    zoomLabel: computed(() => (display().zoomed ? "Restore Scratch" : "Zoom Scratch")),
    statusCopy: computed(() => scratchSheetStatusCopy(display())),
    statusAction: computed(() => scratchSheetStatusAction(display())),
    errorNoticeVisible: computed(
      () => display().phase === "ready" && display().error.length > 0 && !input.exiting(),
    ),
  };
}

export interface ScratchSheetGridState {
  readonly grid: Accessor<ScratchStageBounds | undefined>;
  readonly sheetRect: Accessor<ScratchSheetRect | undefined>;
  /** How far down the sheet moves to leave the window. */
  readonly hiddenOffset: Accessor<number>;
  /** Distance between the top edges of the zoomed and the restored sheet. */
  readonly zoomTravel: Accessor<number>;
  readonly heightMin: Accessor<number>;
  readonly heightMax: Accessor<number>;
  readonly heightNow: Accessor<number>;
}

export function createScratchSheetGridState(input: {
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly viewport: Accessor<{ readonly width: number; readonly height: number }>;
  readonly display: Accessor<ScratchSnapshot>;
  readonly pendingHeight: Accessor<number | null>;
}): ScratchSheetGridState {
  const grid = computed<ScratchStageBounds | undefined>(() => {
    const bounds = input.stageBounds?.();
    if (bounds && bounds.width > 0 && bounds.height > 0) return bounds;
    const size = input.viewport();
    return resolveScratchFallbackGrid({
      viewportWidth: size.width,
      viewportHeight: size.height,
      sidebarCollapsed: input.sidebarCollapsed?.() ?? false,
    });
  });
  const rectAt = (zoomed: boolean) => {
    const bounds = grid();
    if (!bounds) return undefined;
    return computeScratchSheetRect({
      grid: bounds,
      zoomed,
      snapshot: input.display(),
      dragHeightPx: input.pendingHeight(),
    });
  };
  const sheetRect = computed(() => rectAt(input.display().zoomed));
  return {
    grid,
    sheetRect,
    hiddenOffset: () => {
      const rect = sheetRect();
      return rect ? scratchHiddenOffset(rect, input.viewport().height) : 0;
    },
    zoomTravel: () => (rectAt(false)?.top ?? 0) - (rectAt(true)?.top ?? 0),
    heightMin: computed(() => scratchHeightMin(grid()?.height ?? 0)),
    heightMax: computed(() => scratchHeightMax(grid()?.height ?? 0)),
    heightNow: computed(() => sheetRect()?.innerHeight ?? 0),
  };
}

export interface ScratchSheetStyleState {
  readonly clipStyle: Accessor<Record<string, unknown>>;
  readonly tailStyle: Accessor<Record<string, unknown>>;
  readonly contentStyle: Accessor<ReturnType<typeof scratchSheetContentStyle>>;
  readonly sheetStyle: Accessor<Record<string, unknown>>;
  readonly handleStyle: Accessor<Record<string, unknown>>;
  readonly pillClass: Accessor<string>;
  readonly openAsPaneClass: Accessor<string>;
}

export function createScratchSheetStyleState(input: {
  readonly theme?: string;
  readonly present: Accessor<boolean>;
  readonly exiting: Accessor<boolean>;
  readonly display: Accessor<ScratchSnapshot>;
  readonly dimmed: Accessor<boolean>;
  readonly canOpenAsPane: Accessor<boolean>;
  readonly sheetRect: Accessor<ScratchSheetRect | undefined>;
  readonly drag: Accessor<{ offset: AnimatedNode; tail: number } | null>;
  readonly handleHovered: Accessor<boolean>;
  readonly handleFocused: Accessor<boolean>;
  readonly slideY: AnimatedValue;
  readonly viewport: Accessor<{ readonly width: number; readonly height: number }>;
  readonly zoomTail: Accessor<number | null>;
}): ScratchSheetStyleState {
  const handleActive = computed(
    () => input.drag() !== null || input.handleHovered() || input.handleFocused(),
  );
  const tailHeight = computed(() => input.drag()?.tail ?? input.zoomTail());
  // A size change moves the sheet past its bottom edge. Cut it there and keep the side shadows.
  const clipStyle = computed<Record<string, unknown>>(() => {
    const rect = input.sheetRect();
    const clipped = tailHeight() !== null && rect !== undefined;
    return {
      pointerEvents: "box-none" as const,
      bottom: clipped ? Math.max(0, input.viewport().height - rect.top - rect.height) : 0,
      overflow: clipped ? ("hidden" as const) : ("visible" as const),
    };
  });
  const tailStyle = computed<Record<string, unknown>>(() => ({ height: tailHeight() ?? 0 }));
  const contentStyle = computed(() => scratchSheetContentStyle(input.dimmed(), input.exiting()));
  const sheetStyle = computed<Record<string, unknown>>(() => {
    const rect = input.sheetRect();
    const visible = input.present() && rect !== undefined;
    const drag = input.drag();
    return {
      ...(rect
        ? {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height + (tailHeight() ?? 0),
            translate: [0, drag ? input.slideY.add(drag.offset) : input.slideY],
          }
        : {}),
      display: visible ? ("flex" as const) : ("none" as const),
      boxShadow: scratchSheetShadow(input.theme),
      ...(input.exiting() ? { pointerEvents: "none" as const } : {}),
    };
  });
  const handleStyle = computed<Record<string, unknown>>(() => ({
    cursor: "row-resize" as const,
    zIndex: 20,
    display: input.display().zoomed ? ("none" as const) : ("flex" as const),
  }));
  return {
    clipStyle,
    tailStyle,
    contentStyle,
    sheetStyle,
    handleStyle,
    pillClass: computed(() => scratchSheetPillClass(handleActive())),
    openAsPaneClass: computed(() => scratchSheetOpenAsPaneClass(input.canOpenAsPane())),
  };
}

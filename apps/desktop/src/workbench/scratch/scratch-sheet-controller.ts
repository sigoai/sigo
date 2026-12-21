import { type Accessor, computed, createAnimatedValue, effect, keymap, signal } from "nsh";
import { type ScratchSnapshot, type ShellSnapshot, SigoScratch } from "sigo-native";

import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import {
  clampScratchInnerHeight,
  computeScratchSheetRect,
  resolveScratchFallbackGrid,
  resolveScratchInnerHeight,
  SCRATCH_KEYBOARD_STEP_LARGE_PX,
  SCRATCH_KEYBOARD_STEP_PX,
  SCRATCH_SLIDE_OFFSET_PX,
  type ScratchStageBounds,
  scratchHeightMax,
  scratchHeightMin,
  scratchOwnsFocus,
  scratchRootName,
} from "./scratch-sheet-model.ts";
import { installScratchSheetMotion } from "./scratch-sheet-motion.ts";
import {
  scratchSheetContentStyle,
  scratchSheetOpenAsPaneClass,
  scratchSheetPillClass,
  scratchSheetShadow,
  scratchSheetStatusAction,
  scratchSheetStatusCopy,
} from "./scratch-sheet-view.ts";

export interface ScratchSheetActionOverrides {
  readonly close?: () => void;
  readonly setFocus?: (target: string) => void;
  readonly setSheetHeight?: (heightPx: number) => void;
  readonly setSheetSize?: (width: number, height: number) => void;
  readonly setStageGeometry?: (width: number, height: number) => void;
  readonly toggleZoom?: () => void;
  readonly retry?: () => void;
  readonly dismissError?: () => void;
}

export interface ScratchSheetProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme?: string;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly coreLost?: Accessor<boolean>;
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
  readonly reducedMotion?: Accessor<boolean>;
  readonly onOpenAsPane?: () => void | Promise<void>;
  /** Deterministic action overrides for isolated fixtures/tests; production uses `SigoScratch`. */
  readonly actions?: ScratchSheetActionOverrides;
}

function tryCall<T>(fn: () => T | Promise<T>): void {
  try {
    const result = fn();
    if (result && typeof (result as Promise<T>).catch === "function") {
      void (result as Promise<T>).catch(() => {
        // Native controller unavailable in standalone fixtures.
      });
    }
  } catch {
    // Native controller unavailable in standalone fixtures.
  }
}

/** Reactive model, drag/keyboard resize, shortcuts, and reversible slide controller for ScratchSheet. */
export function createScratchSheetController(props: ScratchSheetProps) {
  const viewport = signal({ width: 0, height: 0 });
  const dragHeight = signal<number | null>(null);
  const pendingHeight = signal<number | null>(null);
  const resizing = signal(false);
  const handleHovered = signal(false);
  const handleFocused = signal(false);
  const exiting = signal(false);
  const present = signal(props.scratch().open);
  const retained = signal(props.scratch());
  const surfaceRef = signal<PaneSurfaceHandle | undefined>(undefined);
  const localBusy = signal(false);
  const panStartY = signal(0);
  const panStartHeight = signal(0);
  const slideY = createAnimatedValue(SCRATCH_SLIDE_OFFSET_PX);
  const report = { grid: "", sheet: "", focusKey: "" };

  const grid = computed<ScratchStageBounds | undefined>(() => {
    const bounds = props.stageBounds?.();
    if (bounds && bounds.width > 0 && bounds.height > 0) return bounds;
    const size = viewport();
    return resolveScratchFallbackGrid({
      viewportWidth: size.width,
      viewportHeight: size.height,
      sidebarCollapsed: props.sidebarCollapsed?.() ?? false,
    });
  });

  const display = computed<ScratchSnapshot>(() => {
    const current = props.scratch();
    return current.open ? current : retained();
  });
  const rootName = computed(() => scratchRootName(display()));
  const dimmed = computed(
    () => !exiting() && (Boolean(props.coreLost?.()) || display().phase === "core_lost"),
  );
  const busyAsPane = computed(() => display().openAsPaneBusy || localBusy());
  const canOpenAsPane = computed(() => display().phase === "ready" && !busyAsPane() && !exiting());
  const showTerminal = computed(
    () =>
      display().terminalId.length > 0 &&
      display().paneId.length > 0 &&
      (display().phase === "ready" || display().phase === "core_lost"),
  );
  const sheetRect = computed(() => {
    const bounds = grid();
    if (!bounds) return undefined;
    const snap = display();
    return computeScratchSheetRect({
      grid: bounds,
      zoomed: snap.zoomed,
      snapshot: snap,
      dragHeightPx: dragHeight() ?? pendingHeight(),
    });
  });
  const scratchPane = computed(() => {
    const id = display().paneId;
    return props.snapshot().panes.find((pane) => pane.paneId === id);
  });
  const sheetLabel = computed(() => {
    const name = rootName();
    return name.length > 0 ? `Scratch · ${name}` : "Scratch";
  });
  const zoomLabel = computed(() => (display().zoomed ? "Restore Scratch" : "Zoom Scratch"));
  const handleActive = computed(() => resizing() || handleHovered() || handleFocused());
  const contentStyle = computed(() => scratchSheetContentStyle(dimmed(), exiting()));
  const sheetStyle = computed(() => {
    const rect = sheetRect();
    const visible = present() && rect !== undefined;
    return {
      ...(rect
        ? {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            translate: [0, slideY] as [number, number | typeof slideY],
          }
        : {}),
      display: visible ? ("flex" as const) : ("none" as const),
      boxShadow: scratchSheetShadow(props.theme),
      ...(exiting() ? { pointerEvents: "none" as const } : {}),
    };
  });
  const handleStyle = computed(() => ({
    cursor: "row-resize" as const,
    zIndex: 20,
    display: display().zoomed ? ("none" as const) : ("flex" as const),
  }));
  const pillClass = computed(() => scratchSheetPillClass(handleActive()));
  const openAsPaneClass = computed(() => scratchSheetOpenAsPaneClass(canOpenAsPane()));
  const statusCopy = computed(() => scratchSheetStatusCopy(display()));
  const statusAction = computed(() => scratchSheetStatusAction(display()));
  const errorNoticeVisible = computed(
    () => display().phase === "ready" && display().error.length > 0 && !exiting(),
  );
  const heightMin = computed(() => scratchHeightMin(grid()?.height ?? 0));
  const heightMax = computed(() => scratchHeightMax(grid()?.height ?? 0));
  const heightNow = computed(() => sheetRect()?.innerHeight ?? 0);

  const setFocusTarget = (target: string) => {
    if (props.actions?.setFocus) {
      props.actions.setFocus(target);
      return;
    }
    tryCall(() => SigoScratch.setFocus(target));
  };
  const focusTerminalSurface = () => surfaceRef()?.command("focus", {});
  const focusScratchInput = () => {
    if (exiting() || display().phase !== "ready") return;
    setFocusTarget("scratch-input");
    focusTerminalSurface();
  };
  const handleOpenAsPane = () => {
    if (!canOpenAsPane()) return;
    if (props.onOpenAsPane) {
      void Promise.resolve(props.onOpenAsPane()).catch(() => {
        // Failure is surfaced by Scratch snapshot error/recovery copy.
      });
      return;
    }
    localBusy.set(true);
    try {
      void SigoScratch.openAsPane()
        .catch(() => {
          // Failure keeps the sheet live and Rust exposes error/recoveryAction.
        })
        .finally(() => localBusy.set(false));
    } catch {
      localBusy.set(false);
    }
  };
  const handleClose = () => {
    if (props.actions?.close) {
      props.actions.close();
      return;
    }
    tryCall(() => SigoScratch.close());
  };
  const handleToggleZoom = () => {
    setFocusTarget("scratch-header");
    if (props.actions?.toggleZoom) {
      props.actions.toggleZoom();
      return;
    }
    tryCall(() => SigoScratch.toggleZoom());
  };
  const handleRetry = () => {
    if (props.actions?.retry) {
      props.actions.retry();
      return;
    }
    tryCall(() => SigoScratch.retry());
  };
  const handleDismissError = () => {
    if (props.actions?.dismissError) {
      props.actions.dismissError();
      return;
    }
    tryCall(() => SigoScratch.dismissError());
  };

  const commitHeight = (innerHeight: number) => {
    const bounds = grid();
    if (!bounds) return;
    const clamped = clampScratchInnerHeight(innerHeight, bounds.height);
    pendingHeight.set(clamped);
    dragHeight.set(null);
    if (props.actions?.setSheetHeight) {
      props.actions.setSheetHeight(clamped);
      return;
    }
    tryCall(() => SigoScratch.setSheetHeight(clamped));
  };

  installScratchSheetMotion({
    scratch: props.scratch,
    snapshot: props.snapshot,
    ...(props.reducedMotion ? { reducedMotion: props.reducedMotion } : {}),
    present,
    exiting,
    retained,
    slideY,
  });

  effect(() => {
    const bounds = grid();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const key = `${Math.round(bounds.width)}x${Math.round(bounds.height)}`;
    if (key === report.grid) return;
    report.grid = key;
    if (props.actions?.setStageGeometry) {
      props.actions.setStageGeometry(bounds.width, bounds.height);
      return;
    }
    tryCall(() => SigoScratch.setStageGeometry(bounds.width, bounds.height));
  });

  effect(() => {
    const rect = sheetRect();
    if (!rect || !present() || rect.width <= 0 || rect.height <= 0) return;
    const key = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    if (key === report.sheet) return;
    report.sheet = key;
    if (props.actions?.setSheetSize) {
      props.actions.setSheetSize(rect.width, rect.height);
      return;
    }
    tryCall(() => SigoScratch.setSheetSize(rect.width, rect.height));
  });

  effect(() => {
    const pending = pendingHeight();
    if (pending === null) return;
    const bounds = grid();
    if (!bounds) return;
    const actual = resolveScratchInnerHeight(props.scratch(), bounds.height);
    if (Math.abs(actual - pending) < 1) pendingHeight.set(null);
  });

  effect(() => {
    const current = props.scratch();
    const key = `${current.open}:${current.phase}:${current.focusTarget}`;
    if (key === report.focusKey) return;
    report.focusKey = key;
    if (
      current.open &&
      current.phase === "ready" &&
      current.focusTarget === "scratch-input" &&
      !exiting()
    ) {
      queueMicrotask(() => focusTerminalSurface());
    }
  });

  effect(() => {
    const current = props.scratch();
    if (!current.open || exiting() || !scratchOwnsFocus(current.focusTarget)) return;
    try {
      return keymap.bind(
        "cmd+enter",
        () => {
          if (props.scratch().phase === "ready") handleOpenAsPane();
        },
        { when: "always", repeat: false, overFocused: true },
      );
    } catch {
      return;
    }
  });

  const handlePanStart = (event: { readonly origin: { readonly y: number } }) => {
    const bounds = grid();
    if (!bounds || exiting()) return;
    resizing.set(true);
    panStartY.set(event.origin.y);
    const startHeight = resolveScratchInnerHeight(display(), bounds.height);
    panStartHeight.set(startHeight);
    dragHeight.set(startHeight);
  };
  const handleMouseMove = (event: { readonly pagePosition: { readonly y: number } }) => {
    if (!resizing()) return;
    const bounds = grid();
    if (!bounds) return;
    dragHeight.set(
      clampScratchInnerHeight(
        panStartHeight() - (event.pagePosition.y - panStartY()),
        bounds.height,
      ),
    );
  };
  const handlePanEnd = (event: {
    readonly cancelled: boolean;
    readonly translation: { readonly y: number };
  }) => {
    if (!resizing()) return;
    resizing.set(false);
    if (event.cancelled) {
      dragHeight.set(null);
      return;
    }
    const bounds = grid();
    if (!bounds) {
      dragHeight.set(null);
      return;
    }
    commitHeight(panStartHeight() - event.translation.y);
  };
  const handleResizeKeyDown = (event: {
    readonly key: string;
    readonly modifiers: { readonly shift: boolean };
  }) => {
    if (exiting() || display().zoomed) return;
    const bounds = grid();
    if (!bounds) return;
    const current = resolveScratchInnerHeight(display(), bounds.height);
    const step = event.modifiers.shift ? SCRATCH_KEYBOARD_STEP_LARGE_PX : SCRATCH_KEYBOARD_STEP_PX;
    if (event.key === "ArrowUp") commitHeight(current + step);
    else if (event.key === "ArrowDown") commitHeight(current - step);
    else if (event.key === "Home") commitHeight(scratchHeightMin(bounds.height));
    else if (event.key === "End") commitHeight(scratchHeightMax(bounds.height));
  };

  return {
    viewport,
    display,
    rootName,
    sheetLabel,
    dimmed,
    canOpenAsPane,
    busyAsPane,
    showTerminal,
    sheetRect,
    scratchPane,
    zoomLabel,
    grid,
    present,
    exiting,
    sheetStyle,
    contentStyle,
    handleStyle,
    pillClass,
    openAsPaneClass,
    statusCopy,
    statusAction,
    errorNoticeVisible,
    heightMin,
    heightMax,
    heightNow,
    surfaceRef,
    handleHovered,
    handleFocused,
    handlePanStart,
    handleMouseMove,
    handlePanEnd,
    handleResizeKeyDown,
    handleOpenAsPane,
    handleClose,
    handleToggleZoom,
    handleRetry,
    handleDismissError,
    focusScratchInput,
    setFocusTarget,
  };
}

export type ScratchSheetController = ReturnType<typeof createScratchSheetController>;

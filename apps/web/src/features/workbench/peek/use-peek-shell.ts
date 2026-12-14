import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useShellMotionController } from "../desk-shell.tsx";
import { NARROW_SHELL_MAX_WIDTH, type ShellFrameGeometry } from "../shell-motion.ts";
import { getPeekPointerDismissal } from "./peek-dismissal.ts";
import { computePeekGeometry, type PaneGridBounds, type PeekPlacement } from "./peek-geometry.ts";

export interface PaneDropTarget {
  readonly overGrid: boolean;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly targetPaneId?: string | undefined;
  readonly direction: "right" | "down";
}

const HEADER_DRAG_THRESHOLD_PX = 8;

function resolvePaneDropTarget(
  clientX: number,
  clientY: number,
  bounds: PaneGridBounds,
  pinAnchor?: string,
): PaneDropTarget {
  const overGrid =
    clientX >= bounds.left &&
    clientX <= bounds.right &&
    clientY >= bounds.top &&
    clientY <= bounds.bottom;
  if (!overGrid) {
    return {
      overGrid: false,
      left: bounds.left,
      top: bounds.top,
      width: Math.max(0, bounds.right - bounds.left),
      height: Math.max(0, bounds.bottom - bounds.top),
      direction: "right",
    };
  }

  const panes = document.querySelectorAll<HTMLElement>(
    '.window-scene-slot[data-scene-role="active"] .workbench-layer:not([data-layer-hidden]) .workbench-tree:not([hidden]) [data-layout-pane]:not([hidden])',
  );
  for (const paneEl of panes) {
    const targetPaneId = paneEl.dataset.layoutPane;
    if (pinAnchor && targetPaneId !== pinAnchor) continue;
    const rect = paneEl.getBoundingClientRect();
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      (pinAnchor ||
        (clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom))
    ) {
      const direction: "right" | "down" =
        clientY > rect.top + rect.height * 0.67 ? "down" : "right";
      return {
        overGrid: true,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        targetPaneId,
        direction,
      };
    }
  }

  const direction: "right" | "down" =
    clientY > bounds.top + (bounds.bottom - bounds.top) * 0.67 ? "down" : "right";
  return {
    overGrid: true,
    left: bounds.left,
    top: bounds.top,
    width: Math.max(0, bounds.right - bounds.left),
    height: Math.max(0, bounds.bottom - bounds.top),
    direction,
  };
}

const PANE_OUTER_INSET = 6;
const DEFAULT_SIDEBAR_WIDTH = 264;
const DEFAULT_RAIL_WIDTH = 288;
const DEFAULT_TABBAR_HEIGHT = 38;

function measureActivePaneGrid(
  sidebarCollapsed: boolean,
  railOpen: boolean,
  railVisualWidth?: number,
): PaneGridBounds {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const activeSlot = document.querySelector<HTMLElement>(
    '.window-scene-slot[data-scene-role="active"]',
  );
  const panesEl =
    activeSlot?.querySelector<HTMLElement>(
      ".workbench-layer:not([data-layer-hidden]) .workbench-panes",
    ) ??
    activeSlot?.querySelector<HTMLElement>(".workbench-panes") ??
    document.querySelector<HTMLElement>(".workbench-panes");

  if (panesEl) {
    const rect = panesEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      // An overlaid right rail leaves the pane grid at full width beneath it.
      const right =
        railVisualWidth && vw > NARROW_SHELL_MAX_WIDTH
          ? Math.min(rect.right, vw - railVisualWidth)
          : rect.right;
      return {
        left: rect.left + PANE_OUTER_INSET,
        right: right - PANE_OUTER_INSET,
        top: rect.top,
        bottom: rect.bottom - PANE_OUTER_INSET,
      };
    }
  }

  const sidebarWidth = sidebarCollapsed || vw <= NARROW_SHELL_MAX_WIDTH ? 0 : DEFAULT_SIDEBAR_WIDTH;
  const railWidth =
    railOpen && vw > NARROW_SHELL_MAX_WIDTH ? (railVisualWidth ?? DEFAULT_RAIL_WIDTH) : 0;
  return {
    left: sidebarWidth + PANE_OUTER_INSET,
    right: vw - railWidth - PANE_OUTER_INSET,
    top: DEFAULT_TABBAR_HEIGHT,
    bottom: vh - PANE_OUTER_INSET,
  };
}

interface PeekResize {
  readonly clampWidth: (width: number) => number;
  readonly onWidthChange: (width: number) => void;
  readonly onWidthCommit: (width: number) => void;
}

interface PeekVerticalResize {
  readonly clampHeight: (height: number, gridHeight: number) => number;
  readonly onHeightChange: (height: number) => void;
  readonly onHeightCommit: (height: number) => void;
}

interface PeekShellOptions {
  readonly sidebarCollapsed: boolean;
  readonly railOpen: boolean;
  readonly placement: PeekPlacement;
  readonly keepOpenSelectors: readonly string[];
  readonly dismissEnabled?: boolean;
  readonly onDismiss: (restoreFocus: boolean, event: PointerEvent) => void;
  readonly onDropAsPane?: ((target: PaneDropTarget) => void) | undefined;
  readonly pinAnchor?: string | undefined;
  readonly resize?: PeekResize;
  readonly verticalResize?: PeekVerticalResize | undefined;
}

export function usePeekShell({
  sidebarCollapsed,
  railOpen,
  placement,
  keepOpenSelectors,
  dismissEnabled = true,
  onDismiss,
  onDropAsPane,
  pinAnchor,
  resize,
  verticalResize,
}: PeekShellOptions) {
  const shellMotion = useShellMotionController();
  const tracksShellMotion =
    placement.kind === "anchored" ||
    placement.kind === "bottom" ||
    (placement.kind === "fill" && placement.outset !== undefined);
  const anchoredMotion = tracksShellMotion ? shellMotion : null;
  const sheetRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [bounds, setBounds] = useState(() =>
    measureActivePaneGrid(
      sidebarCollapsed,
      railOpen,
      anchoredMotion?.getCurrentFrame().rightVisualWidth,
    ),
  );
  const [draggingResize, setDraggingResize] = useState(false);
  const [paneDropTarget, setPaneDropTarget] = useState<PaneDropTarget | null>(null);
  const geometry = computePeekGeometry(bounds, placement);

  const updateAnchoredFrame = useEffectEvent((frame: ShellFrameGeometry) => {
    const sheet = sheetRef.current;
    if (!sheet || frame.shellWidth <= 0) return;
    const isNarrow = frame.shellWidth <= NARROW_SHELL_MAX_WIDTH;
    const next = computePeekGeometry(
      {
        ...bounds,
        left: (isNarrow ? 0 : frame.leftWidth) + PANE_OUTER_INSET,
        right: frame.shellWidth - (isNarrow ? 0 : frame.rightVisualWidth) - PANE_OUTER_INSET,
      },
      placement,
    );
    sheet.style.left = `${next.left}px`;
    sheet.style.width = `${next.width}px`;
  });

  useLayoutEffect(() => {
    const update = () => {
      const snapshot = anchoredMotion?.getSnapshot();
      if (snapshot?.animating || snapshot?.dragging) return;
      setBounds(
        measureActivePaneGrid(
          sidebarCollapsed,
          railOpen,
          anchoredMotion?.getCurrentFrame().rightVisualWidth,
        ),
      );
    };
    const unsubscribeState = anchoredMotion?.subscribe(update);
    const unsubscribeFrame = anchoredMotion?.subscribeFrame((frame) => updateAnchoredFrame(frame));
    update();
    window.addEventListener("resize", update);
    const shell = document.querySelector<HTMLElement>(".workbench-shell");
    const panes = document.querySelector<HTMLElement>(".workbench-panes");
    const observer =
      typeof ResizeObserver !== "undefined" && (shell || panes)
        ? new ResizeObserver(update)
        : undefined;
    if (observer && shell) observer.observe(shell);
    if (observer && panes && panes !== shell) observer.observe(panes);
    return () => {
      window.removeEventListener("resize", update);
      observer?.disconnect();
      unsubscribeState?.();
      unsubscribeFrame?.();
    };
  }, [sidebarCollapsed, railOpen, anchoredMotion]);

  useEffect(() => {
    sheetRef.current?.focus({ preventScroll: true });
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const onPointerDown = useEffectEvent((event: PointerEvent) => {
    if (!dismissEnabled) return;
    const dismissal = getPeekPointerDismissal(event.target, sheetRef.current, keepOpenSelectors);
    if (dismissal !== "keep-open") onDismiss(dismissal === "close-and-restore-focus", event);
  });

  useEffect(() => {
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  function trackPointerDrag(
    onMove: (event: PointerEvent) => void,
    onEnd: (event: PointerEvent) => void,
  ): void {
    dragCleanupRef.current?.();
    setDraggingResize(false);
    setPaneDropTarget(null);

    function detach(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      dragCleanupRef.current = null;
    }

    function finish(event: PointerEvent): void {
      detach();
      onEnd(event);
    }

    dragCleanupRef.current = detach;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }

  function handleResizeStart(event: ReactPointerEvent<HTMLDivElement>): void {
    if (placement.kind !== "anchored" || !resize) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = geometry.width;
    let latestWidth = startWidth;

    trackPointerDrag(
      (move) => {
        latestWidth = resize.clampWidth(startWidth + startX - move.clientX);
        resize.onWidthChange(latestWidth);
      },
      () => {
        setDraggingResize(false);
        resize.onWidthCommit(latestWidth);
      },
    );
    setDraggingResize(true);
  }

  function handleVerticalResizeStart(event: ReactPointerEvent<HTMLDivElement>): void {
    if (placement.kind !== "bottom" || !verticalResize || event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const gridHeight = Math.max(0, bounds.bottom - bounds.top);
    const startHeight = Math.max(0, geometry.height - placement.outset);
    let latestHeight = startHeight;

    trackPointerDrag(
      (move) => {
        latestHeight = verticalResize.clampHeight(startHeight + startY - move.clientY, gridHeight);
        verticalResize.onHeightChange(latestHeight);
      },
      (end) => {
        setDraggingResize(false);
        if (end.type !== "pointercancel") verticalResize.onHeightCommit(latestHeight);
      },
    );
    setDraggingResize(true);
  }

  function handleHeaderDragStart(event: ReactPointerEvent<HTMLElement>): void {
    if (event.button !== 0 || !onDropAsPane) return;
    const origin = event.target instanceof Element ? event.target : null;
    if (origin?.closest("button, a, input, textarea, [role='tab'], [role='menuitem']")) return;

    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;

    trackPointerDrag(
      (move) => {
        if (!started) {
          if (Math.hypot(move.clientX - startX, move.clientY - startY) < HEADER_DRAG_THRESHOLD_PX) {
            return;
          }
          started = true;
        }
        setPaneDropTarget(resolvePaneDropTarget(move.clientX, move.clientY, bounds, pinAnchor));
      },
      (end) => {
        setPaneDropTarget(null);
        if (!started || end.type === "pointercancel") return;
        const drop = resolvePaneDropTarget(end.clientX, end.clientY, bounds, pinAnchor);
        if (drop.overGrid) onDropAsPane(drop);
      },
    );
  }

  return {
    sheetRef,
    bounds,
    geometry,
    paneDropTarget,
    draggingResize,
    onResizeStart: resize && placement.kind === "anchored" ? handleResizeStart : undefined,
    onVerticalResizeStart:
      verticalResize && placement.kind === "bottom" ? handleVerticalResizeStart : undefined,
    onHeaderDragStart: onDropAsPane ? handleHeaderDragStart : undefined,
  };
}

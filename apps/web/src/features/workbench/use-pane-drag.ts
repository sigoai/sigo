import type { LayoutNode } from "@sigo/layout/contract";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import type { CanvasStage, TabKey } from "./canvas-stage.ts";
import type { MovePaneOptions } from "./layout-api.ts";
import {
  dropOverlayRect,
  hitTestDropZone,
  type DropPoint,
  type DropZone,
} from "./pane-drop-zone.ts";
import type { Rect } from "./pane-layout.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

/** Minimum pointer travel (CSS px) before a header press turns into a pane drag (Decision 0082). */
const DRAG_THRESHOLD_PX = 4;

/** Interactive controls inside a pane title bar that must never start a drag (Decision 0082). */
const INTERACTIVE_HEADER_CONTROL =
  '[data-pane-menu], [data-slot="pane-view-switch"], button:not([data-slot="pane-title-trigger"]), a, input, select, textarea, [role="button"], [role="tab"], [role^="menuitem"]';

export function isInteractiveHeaderControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_HEADER_CONTROL) !== null;
}

export function isDraggableHeaderTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-slot="pane-card-head"][data-draggable="true"]') !== null &&
    !isInteractiveHeaderControl(target)
  );
}

export interface PaneDragMeta {
  readonly title: string;
  readonly agent?: string | null | undefined;
  /** Optional custom icon for non-terminal panes (such as File panes) in the follow-the-pointer ghost capsule. */
  readonly icon?: ReactNode | undefined;
}

export interface ActivePaneDrag {
  readonly paneId: string;
  readonly title: string;
  readonly agent?: string | null | undefined;
  readonly icon?: ReactNode | undefined;
  /** Pointer position in stage-local CSS pixels (zero-lag ghost anchor). */
  readonly pointer: DropPoint;
  readonly zone: DropZone | null;
  readonly overlayRect: Rect | null;
}

export interface UsePaneDragOptions {
  readonly enabled: boolean;
  /** Current tab layout document version: changes during an active drag cancel it immediately (Decision 0082). */
  readonly layoutVersion: number | undefined;
  /** Current tab layout tree: used to size layout outer-edge drop overlays to the exact post-insert root share. */
  readonly root?: LayoutNode | undefined;
  readonly stage: CanvasStage | undefined;
  readonly tab: TabKey;
  readonly stageHost: RefObject<HTMLElement | null>;
  readonly onDrop: (paneId: string, target: DropZone) => void;
}

export interface PaneDragController {
  readonly active: ActivePaneDrag | null;
  readonly startDrag: (
    event: PointerEvent<HTMLElement>,
    paneId: string,
    meta: PaneDragMeta,
    onClickFocus: () => void,
  ) => void;
  readonly cancel: () => void;
}

interface DragSession {
  readonly paneId: string;
  readonly meta: PaneDragMeta;
  readonly pointerId: number;
  readonly captureElement: HTMLElement;
  readonly focusTarget: HTMLElement | null;
  readonly onClickFocus: () => void;
  readonly startX: number;
  readonly startY: number;
  layoutVersion: number | undefined;
  latestClientX: number;
  latestClientY: number;
  activated: boolean;
  rafId: number;
  zone: DropZone | null;
  overlayRect: Rect | null;
  cleanup: () => void;
}

function stageContainer(host: HTMLElement | null): HTMLElement | null {
  return host?.closest<HTMLElement>(".workbench-stage") ?? host;
}

function focusClickedHeader(target: HTMLElement | null): void {
  if (!target || !target.isConnected) return;
  const trigger =
    target.closest<HTMLElement>('[data-slot="pane-title-trigger"]') ??
    target.closest<HTMLElement>("[data-layout-pane]");
  trigger?.focus({ preventScroll: true });
}

/**
 * Creates `useLayout.movePane` lifecycle hooks that snapshot pre-change pane rects and start a FLIP transition
 * synchronously before React/cache receives the predicted or rolled-back layout tree (Decision 0082, SIGO-439).
 */
export function movePaneTransitionOptions(
  stage: Pick<CanvasStage, "tabGeometry" | "transitionPanes"> | undefined,
  tab: TabKey,
): MovePaneOptions {
  if (!stage) return {};
  return {
    onBeforePredict: (predictedRoot) => {
      const fromRects = new Map(stage.tabGeometry(tab)?.panes ?? []);
      stage.transitionPanes(tab, fromRects, { root: predictedRoot });
    },
    onBeforeRollback: (_reason, rollbackRoot) => {
      if (!rollbackRoot) return;
      const fromRects = new Map(stage.tabGeometry(tab)?.panes ?? []);
      stage.transitionPanes(tab, fromRects, { root: rollbackRoot });
    },
  };
}

/**
 * Headless pointer state machine for dragging a pane title bar to rearrange panes within a tab (Decision 0082, SIGO-436).
 * Uses Pointer Events + `setPointerCapture`, rAF-coalesced `pointermove`, 4px activation threshold, global grabbing cursor,
 * and capture-phase `Escape` cancellation. Dragging never moves focus or takes control (ADR-0016).
 */
export function usePaneDrag({
  enabled,
  layoutVersion,
  root,
  stage,
  tab,
  stageHost,
  onDrop,
}: UsePaneDragOptions): PaneDragController {
  const stores = useOptionalWorkbenchStores();
  const interaction = stores?.layoutInteractionStore;
  const [active, setActive] = useState<ActivePaneDrag | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const latestRef = useRef({ enabled, layoutVersion, root, stage, tab, stageHost, onDrop });

  useLayoutEffect(() => {
    latestRef.current = { enabled, layoutVersion, root, stage, tab, stageHost, onDrop };
  });

  function clearSession(session: DragSession) {
    if (session.rafId) {
      cancelAnimationFrame(session.rafId);
      session.rafId = 0;
    }
    session.cleanup();
    try {
      if (session.captureElement.hasPointerCapture?.(session.pointerId)) {
        session.captureElement.releasePointerCapture(session.pointerId);
      }
    } catch {
      // Capture may already have been released by the browser when pointer ended or element detached.
    }
    if (session.activated) {
      delete document.documentElement.dataset.paneDragging;
      latestRef.current.stage?.setDimmedPane(latestRef.current.tab, undefined);
      if (interaction?.getState().paneDrag?.owner === session) {
        interaction.setState({ paneDrag: undefined });
      }
      setActive(null);
    }
    if (sessionRef.current === session) {
      sessionRef.current = null;
    }
  }

  function evaluateSession(session: DragSession): ActivePaneDrag {
    const { stage: currentStage, tab: currentTab, stageHost: currentHost } = latestRef.current;
    const container = stageContainer(currentHost.current);
    const box = container?.getBoundingClientRect();
    const pointer: DropPoint = {
      x: session.latestClientX - (box?.left ?? 0),
      y: session.latestClientY - (box?.top ?? 0),
    };
    const geometry = currentStage?.tabGeometry(currentTab);
    const zone = geometry
      ? hitTestDropZone(geometry.panes, geometry.layout, pointer, session.zone, session.paneId)
      : null;
    const overlayRect =
      zone && geometry
        ? dropOverlayRect(zone, geometry.panes, geometry.layout, {
            root: latestRef.current.root,
            sourcePaneId: session.paneId,
          })
        : null;
    const current = interaction?.getState().paneDrag;
    if (
      interaction &&
      (current?.owner !== session ||
        current.zone?.paneId !== zone?.paneId ||
        current.zone?.zone !== zone?.zone)
    ) {
      interaction.setState({ paneDrag: { owner: session, sourcePaneId: session.paneId, zone } });
    }
    session.zone = zone;
    session.overlayRect = overlayRect;
    return {
      paneId: session.paneId,
      title: session.meta.title,
      agent: session.meta.agent,
      icon: session.meta.icon,
      pointer,
      zone,
      overlayRect,
    };
  }

  function cancel() {
    const session = sessionRef.current;
    if (session) clearSession(session);
  }

  const clearOnEffect = useEffectEvent(clearSession);

  useEffect(() => {
    if (!enabled && sessionRef.current) {
      clearOnEffect(sessionRef.current);
    }
  }, [enabled]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || session.layoutVersion === layoutVersion) return;
    if (session.activated) {
      clearOnEffect(session);
    } else {
      session.layoutVersion = layoutVersion;
    }
  }, [layoutVersion]);

  useEffect(() => {
    return () => {
      if (sessionRef.current) clearOnEffect(sessionRef.current);
    };
  }, []);

  function startDrag(
    event: PointerEvent<HTMLElement>,
    paneId: string,
    meta: PaneDragMeta,
    onClickFocus: () => void,
  ) {
    if (!latestRef.current.enabled) return;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (isInteractiveHeaderControl(event.target)) return;
    if (sessionRef.current) clearSession(sessionRef.current);

    // Prevent browser default mousedown focus transfer and text selection on the title bar while resolving drag vs click.
    event.preventDefault();
    const captureElement = event.currentTarget;
    const pointerId = event.pointerId;

    const onPointerMove = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== session.pointerId) return;
      session.latestClientX = moveEvent.clientX;
      session.latestClientY = moveEvent.clientY;
      if (!session.activated) {
        const distance = Math.hypot(
          moveEvent.clientX - session.startX,
          moveEvent.clientY - session.startY,
        );
        if (distance < DRAG_THRESHOLD_PX) return;
        // Capture after activation so the native double click still targets the pressed title.
        try {
          captureElement.setPointerCapture?.(pointerId);
        } catch {
          // Synthetic pointer events or unsupported environments may not support capture.
        }
        session.activated = true;
        document.documentElement.dataset.paneDragging = "";
        latestRef.current.stage?.setDimmedPane(latestRef.current.tab, session.paneId);
        setActive(evaluateSession(session));
        return;
      }
      if (!session.rafId) {
        session.rafId = requestAnimationFrame(() => {
          session.rafId = 0;
          if (sessionRef.current !== session) return;
          setActive(evaluateSession(session));
        });
      }
    };

    const onPointerUp = (upEvent: globalThis.PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) return;
      session.latestClientX = upEvent.clientX;
      session.latestClientY = upEvent.clientY;
      const wasActivated = session.activated;
      const versionChanged = session.layoutVersion !== latestRef.current.layoutVersion;
      const resolvedZone = wasActivated && !versionChanged ? evaluateSession(session).zone : null;
      const clickFocus = session.onClickFocus;
      const focusTarget = session.focusTarget;
      clearSession(session);
      if (!wasActivated) {
        clickFocus();
        focusClickedHeader(focusTarget);
        return;
      }
      if (resolvedZone && resolvedZone.paneId !== session.paneId) {
        latestRef.current.onDrop(session.paneId, resolvedZone);
      }
    };

    const onPointerCancel = (cancelEvent: globalThis.PointerEvent) => {
      if (cancelEvent.pointerId !== session.pointerId) return;
      clearSession(session);
    };

    const onLostCapture = (captureEvent: globalThis.PointerEvent) => {
      if (captureEvent.target === captureElement && sessionRef.current === session)
        clearSession(session);
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || !session.activated) return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      clearSession(session);
    };

    const onWindowBlur = () => {
      if (sessionRef.current === session) clearSession(session);
    };

    const session: DragSession = {
      paneId,
      meta,
      pointerId,
      captureElement,
      focusTarget: event.target instanceof HTMLElement ? event.target : null,
      onClickFocus,
      startX: event.clientX,
      startY: event.clientY,
      layoutVersion: latestRef.current.layoutVersion,
      latestClientX: event.clientX,
      latestClientY: event.clientY,
      activated: false,
      rafId: 0,
      zone: null,
      overlayRect: null,
      cleanup: () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("blur", onWindowBlur);
        captureElement.removeEventListener("lostpointercapture", onLostCapture);
      },
    };

    sessionRef.current = session;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    captureElement.addEventListener("lostpointercapture", onLostCapture);
  }

  // Keep a stable function identity across renders (reads only refs) so memoized WorkbenchPane children do not re-render when unrelated tab state updates.
  const [stableStartDrag] = useState<PaneDragController["startDrag"]>(() => startDrag);

  return { active, startDrag: stableStartDrag, cancel };
}

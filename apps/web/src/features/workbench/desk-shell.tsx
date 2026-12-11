import { useStore } from "@sigo/state/react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import {
  FILES_DEFAULT_WIDTH,
  FILES_MAX_WIDTH,
  FILES_MIN_WIDTH,
  NARROW_SHELL_MEDIA,
  SIDEBAR_DEFAULT_WIDTH,
  ShellMotionController,
  type RailPhase,
  type ShellMotionSnapshot,
} from "./shell-motion.ts";
import { attachWorkbenchShortcuts } from "./shortcuts.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

export type SidebarPhase = RailPhase;
export type FilesPhase = RailPhase;

const KEYBOARD_RESIZE_STEP = 16;
const KEYBOARD_RESIZE_LARGE_STEP = 48;

const IDLE_SNAPSHOT: ShellMotionSnapshot = {
  left: {
    open: true,
    phase: "expanded",
    width: SIDEBAR_DEFAULT_WIDTH,
    fullWidth: SIDEBAR_DEFAULT_WIDTH,
    dragging: false,
    overlay: false,
  },
  right: {
    open: false,
    phase: "collapsed",
    width: 0,
    fullWidth: FILES_DEFAULT_WIDTH,
    dragging: false,
    overlay: false,
  },
  animating: false,
  dragging: false,
};

const ShellMotionContext = createContext<ShellMotionController | null>(null);
const DeskShellElementContext = createContext<HTMLDivElement | null>(null);

/** Live DeskShell root element for root-stacking overlays aligned to DeskShell grid areas (e.g. DesktopCoreLost above portaled Scratch). */
export function useDeskShellElement(): HTMLDivElement | null {
  return use(DeskShellElementContext);
}

/** Live DeskShell dual-rail spring controller; null when rendered outside a DeskShell. */
export function useShellMotionController(): ShellMotionController | null {
  return use(ShellMotionContext);
}

const idleMotion = {
  subscribe: () => () => undefined,
  getState: () => IDLE_SNAPSHOT,
  getInitialState: () => IDLE_SNAPSHOT,
};

/** Discrete phase, drag, and overlay snapshots from the imperative shell driver. */
export function useShellMotionSnapshot(): ShellMotionSnapshot {
  const controller = use(ShellMotionContext);
  return useStore(controller?.snapshotStore ?? idleMotion, (snapshot) => snapshot);
}

/** Current visual lifecycle phase of the DeskShell left sidebar; `"expanded"` outside a DeskShell. */
export function useSidebarPhase(): SidebarPhase {
  return useShellMotionSnapshot().left.phase;
}

/** Current visual lifecycle phase of the DeskShell right Files rail; `"collapsed"` outside a DeskShell. */
export function useFilesPhase(): FilesPhase {
  return useShellMotionSnapshot().right.phase;
}

/** Whether either DeskShell rail (sidebar or Files) is actively animating or being dragged. */
export function useShellTransitioning(): boolean {
  const snapshot = useShellMotionSnapshot();
  return snapshot.animating || snapshot.dragging;
}

/**
 * Horizontal reveal wrapper for collapsed-only tab-bar controls (e.g. Space breadcrumb).
 * Animates width and opacity smoothly alongside the spring-driven sidebar track and marks exiting content inert.
 */
export function TabBarReveal({
  exiting,
  slot,
  children,
}: {
  exiting: boolean;
  slot?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="workbench-tabs-reveal"
      data-slot={slot}
      data-reveal={exiting ? "out" : "in"}
      inert={exiting}
      aria-hidden={exiting || undefined}
    >
      <div className="workbench-tabs-reveal-inner">{children}</div>
    </div>
  );
}

function syncRailInertAndFocus(
  shell: HTMLElement,
  railSelector: string,
  anchorSelector: string,
  open: boolean,
  wasOpen: boolean,
): void {
  const railEl = shell.querySelector<HTMLElement>(railSelector);
  if (!railEl) return;
  if (!open) {
    if (wasOpen && railEl.contains(document.activeElement)) {
      shell.querySelector<HTMLElement>(anchorSelector)?.focus({ preventScroll: true });
    }
    railEl.inert = true;
  } else {
    railEl.inert = false;
  }
}

/** Pointer drag and accessible keyboard resizing for the right Files rail left edge. */
function useFilesRailResize(
  controller: ShellMotionController,
  enabled: boolean,
  currentWidth: number,
  onFilesOpenChange?: (open: boolean) => void,
) {
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || !enabled) return;
    event.preventDefault();
    dragCleanupRef.current?.();
    if (event.currentTarget.setPointerCapture) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointer id.
      }
    }
    controller.startRightDrag(event.clientX, event.timeStamp);

    function onMove(moveEvent: PointerEvent): void {
      controller.moveRightDrag(moveEvent.clientX, moveEvent.timeStamp);
    }
    function detach(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (dragCleanupRef.current === detach) dragCleanupRef.current = null;
    }
    function finish(cancelled: boolean): void {
      detach();
      if (controller.endRightDrag(cancelled).shouldClose) {
        onFilesOpenChange?.(false);
      }
    }
    function onUp(): void {
      finish(false);
    }
    function onCancel(): void {
      finish(true);
    }

    dragCleanupRef.current = detach;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!enabled) return;
    const step = event.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      controller.resizeRightByKeyboard(currentWidth + step);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      controller.resizeRightByKeyboard(currentWidth - step);
    } else if (event.key === "Home") {
      event.preventDefault();
      controller.resizeRightByKeyboard(FILES_MIN_WIDTH);
    } else if (event.key === "End") {
      event.preventDefault();
      controller.resizeRightByKeyboard(FILES_MAX_WIDTH);
    }
  }

  return { onPointerDown, onKeyDown };
}

/**
 * Full-window workbench shell: persistent 3-column grid (left sidebar | main area | right Files rail)
 * driven by a unified React-free spring controller with zero-reflow synchronous CanvasStage frames,
 * symmetric persistent corner toggle anchors, and pointer/keyboard resize on the right Files rail.
 */
export function DeskShell({
  sidebar,
  sidebarCollapsed,
  dimMain,
  banner,
  filesRail,
  filesOpen,
  onFilesOpenChange,
  leftAnchor,
  rightAnchor,
  children,
}: {
  /** Sidebar; when omitted, the root acts as a transparent container (`contents`) occupying no grid track. */
  sidebar?: ReactNode;
  /** Whether the left sidebar is collapsed; applies only when the sidebar is present. */
  sidebarCollapsed: boolean;
  /** Whether to dim the main area (local core disconnected); rails stay unchanged. */
  dimMain: boolean;
  /** Optional non-dismissible top banner rendered below the tab row across all main-area views. */
  banner?: ReactNode;
  /** Optional right-hand Files rail (Decision 0081, DeskFiles board). Kept mounted for zero-cold-start reopening. */
  filesRail?: ReactNode;
  /** Whether the right Files rail is open; defaults to `Boolean(filesRail)` when omitted. */
  filesOpen?: boolean | undefined;
  /** Invoked when dragging the right Files rail edge past the close threshold snaps it shut. */
  onFilesOpenChange?: ((open: boolean) => void) | undefined;
  /** Persistent top-left toggle anchor pinned next to macOS traffic lights (or left margin on Web). */
  leftAnchor?: ReactNode;
  /** Persistent top-right toggle anchor pinned to the top-right corner of the window. */
  rightAnchor?: ReactNode;
  /** Main area: tab bar and pane area. */
  children: ReactNode;
}) {
  const hasSidebar = Boolean(sidebar);
  const hasBanner = Boolean(banner);
  const hasFilesRail = Boolean(filesRail);
  const effectiveFilesOpen = hasFilesRail && (filesOpen ?? true);
  const shellRef = useRef<HTMLDivElement>(null);
  const stores = useOptionalWorkbenchStores();
  const [shellElement, setShellElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!stores || !root) return;
    const detachRoot = stores.attachRoot(root);
    const detachShortcuts = attachWorkbenchShortcuts(stores);
    return () => {
      detachShortcuts();
      detachRoot();
    };
  }, [stores]);
  const prevStateRef = useRef({ leftOpen: !sidebarCollapsed, rightOpen: effectiveFilesOpen });

  const [controller] = useState(
    () =>
      new ShellMotionController({
        leftOpen: !sidebarCollapsed,
        rightOpen: effectiveFilesOpen,
      }),
  );

  const snapshot = useStore(controller.snapshotStore, (state) => state);

  const resizeHandle = useFilesRailResize(
    controller,
    hasSidebar && effectiveFilesOpen,
    snapshot.right.fullWidth,
    onFilesOpenChange,
  );

  // Sync shell attachment, spring targets, and inert/focus rescue in one synchronous layout pass.
  useLayoutEffect(() => {
    const shell = hasSidebar ? shellRef.current : null;
    controller.attach(shell);
    if (!shell) return;

    const prev = prevStateRef.current;
    const leftOpen = !sidebarCollapsed;
    prevStateRef.current = { leftOpen, rightOpen: effectiveFilesOpen };

    controller.setOpen("left", leftOpen);
    controller.setOpen("right", effectiveFilesOpen);

    syncRailInertAndFocus(
      shell,
      ".workbench-sidebar",
      ".workbench-anchor-left [data-sidebar-toggle]",
      leftOpen,
      prev.leftOpen,
    );
    if (hasFilesRail) {
      syncRailInertAndFocus(
        shell,
        ".workbench-files-rail",
        ".workbench-anchor-right [data-files-toggle]",
        effectiveFilesOpen,
        prev.rightOpen,
      );
    }
  }, [controller, hasSidebar, hasFilesRail, sidebarCollapsed, effectiveFilesOpen]);

  // Listen for viewport resize / narrow breakpoint changes; pause rAF cleanly on unmount (StrictMode-safe).
  useEffect(() => {
    if (!hasSidebar) return () => controller.pause();
    const onResize = () => controller.handleViewportChange();
    window.addEventListener("resize", onResize);
    const narrowMedia = window.matchMedia?.(NARROW_SHELL_MEDIA);
    narrowMedia?.addEventListener("change", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      narrowMedia?.removeEventListener("change", onResize);
      controller.pause();
    };
  }, [controller, hasSidebar]);

  return (
    <ShellMotionContext value={hasSidebar ? controller : null}>
      <DeskShellElementContext value={hasSidebar ? shellElement : null}>
        <div
          ref={(node) => {
            shellRef.current = node;
            setShellElement(node);
          }}
          className={hasSidebar ? "workbench-shell" : "contents"}
          data-sidebar={hasSidebar ? (sidebarCollapsed ? "collapsed" : "expanded") : undefined}
          data-sidebar-phase={hasSidebar ? snapshot.left.phase : undefined}
          data-files={
            hasSidebar && hasFilesRail ? (effectiveFilesOpen ? "open" : "closed") : undefined
          }
          data-files-phase={hasSidebar && hasFilesRail ? snapshot.right.phase : undefined}
          data-files-overlay={
            hasSidebar && hasFilesRail && snapshot.right.overlay ? "true" : undefined
          }
          data-shell-animating={hasSidebar && snapshot.animating ? "true" : undefined}
          data-shell-dragging={hasSidebar && snapshot.dragging ? "true" : undefined}
          data-core={hasSidebar && dimMain ? "lost" : undefined}
          data-update-banner={hasSidebar && hasBanner ? "true" : undefined}
        >
          {sidebar}
          {hasBanner &&
            (hasSidebar ? (
              <div className="workbench-update-banner" data-slot="desktop-update-banner">
                {banner}
              </div>
            ) : (
              banner
            ))}
          {children}
          {hasSidebar && hasFilesRail && (
            <div className="workbench-files-track" data-slot="files-rail-track">
              {effectiveFilesOpen && (
                <div
                  role="separator"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-label="Resize files panel"
                  aria-valuemin={FILES_MIN_WIDTH}
                  aria-valuemax={FILES_MAX_WIDTH}
                  aria-valuenow={snapshot.right.fullWidth}
                  data-slot="files-resize-handle"
                  className="workbench-files-resize-handle"
                  onPointerDown={resizeHandle.onPointerDown}
                  onKeyDown={resizeHandle.onKeyDown}
                />
              )}
              <div className="workbench-files-inner">{filesRail}</div>
            </div>
          )}
          {hasSidebar && leftAnchor && (
            <div className="workbench-anchor workbench-anchor-left" data-slot="shell-left-anchor">
              {leftAnchor}
            </div>
          )}
          {hasSidebar && rightAnchor && (
            <div className="workbench-anchor workbench-anchor-right" data-slot="shell-right-anchor">
              {rightAnchor}
            </div>
          )}
        </div>
      </DeskShellElementContext>
    </ShellMotionContext>
  );
}

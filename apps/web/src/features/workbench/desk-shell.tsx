import { useStore } from "@sigo/state/react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { RightRailHostBridgeContext } from "../shell/right-rail-context.ts";
import {
  focusRightRailAnchor,
  RIGHT_RAIL_ANCHOR_SELECTOR,
  syncRailInertAndFocus,
  useOverlayEscapeDismiss,
  useRightRailResize,
} from "./desk-shell-interactions.ts";
import {
  NARROW_SHELL_MEDIA,
  RIGHT_RAIL_PROFILES,
  SIDEBAR_DEFAULT_WIDTH,
  ShellMotionController,
  type RailPhase,
  type RightRailProfile,
  type ShellMotionSnapshot,
} from "./shell-motion.ts";
import { attachWorkbenchShortcuts } from "./shortcuts.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

export type SidebarPhase = RailPhase;
export type RightRailPhase = RailPhase;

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
    fullWidth: 0,
    dragging: false,
    overlay: false,
  },
  rightProfile: "none",
  narrow: false,
  animating: false,
  dragging: false,
};

const ShellMotionContext = createContext<ShellMotionController | null>(null);
const DeskShellElementContext = createContext<HTMLDivElement | null>(null);
const RightRailHostContext = createContext<HTMLDivElement | null>(null);

/** Live DeskShell root element for root-stacking overlays aligned to DeskShell grid areas (e.g. DesktopCoreLost above portaled Scratch). */
export function useDeskShellElement(): HTMLDivElement | null {
  return use(DeskShellElementContext);
}

/** Live DeskShell right-rail inner container for portaling contextual right panels (e.g. Bot home) without prop drilling. */
export function useRightRailHost(): HTMLDivElement | null {
  return use(RightRailHostContext);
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

/** Current visual lifecycle phase of the DeskShell right rail; `"collapsed"` outside a DeskShell. */
export function useRightRailPhase(): RightRailPhase {
  return useShellMotionSnapshot().right.phase;
}

/** Whether either DeskShell rail (sidebar or right rail) is actively animating or being dragged. */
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

/**
 * Full-window workbench shell: persistent 3-column grid (left sidebar | main area | contextual right rail)
 * driven by a unified React-free spring controller with zero-reflow synchronous CanvasStage frames,
 * symmetric persistent corner toggle anchors, a right-rail inner Portal host, and pointer/keyboard resize.
 */
export function DeskShell({
  sidebar,
  sidebarCollapsed,
  banner,
  rightRail,
  rightRailProfile,
  rightRailOpen,
  onRightRailOpenChange,
  leftAnchor,
  rightAnchor,
  children,
}: {
  /** Sidebar; when omitted, the root acts as a transparent container (`contents`) occupying no grid track. */
  sidebar?: ReactNode;
  /** Whether the left sidebar is collapsed; applies only when the sidebar is present. */
  sidebarCollapsed: boolean;
  /** Optional non-dismissible top banner rendered below the tab row across all main-area views. */
  banner?: ReactNode;
  /** Optional inline right-rail content kept mounted inside the right-rail host (e.g. FilesRail). */
  rightRail?: ReactNode;
  /** Active right-rail profile (`"files"`, `"bot-home"`, or `"none"`). Defaults to `"files"` when `rightRail` is provided, otherwise `"none"`. */
  rightRailProfile?: RightRailProfile | undefined;
  /** Whether the active right-rail profile is open; ignored when `rightRailProfile` is `"none"`. */
  rightRailOpen?: boolean | undefined;
  /** Invoked when dragging the right-rail edge past the close threshold snaps it shut. */
  onRightRailOpenChange?: ((open: boolean) => void) | undefined;
  /** Persistent top-left toggle anchor pinned next to macOS traffic lights (or left margin on Web). */
  leftAnchor?: ReactNode;
  /** Persistent top-right toggle anchor pinned to the top-right corner of the window. */
  rightAnchor?: ReactNode;
  /** Main area: tab bar and pane area. */
  children: ReactNode;
}) {
  const hasSidebar = Boolean(sidebar);
  const hasBanner = Boolean(banner);
  const resolvedProfile: RightRailProfile = rightRailProfile ?? (rightRail ? "files" : "none");
  const activeProfileSpec =
    resolvedProfile === "none" ? null : RIGHT_RAIL_PROFILES[resolvedProfile];
  const hasActiveRightRail = activeProfileSpec !== null;
  const hasRightRailTrack = Boolean(rightRail) || hasActiveRightRail;
  const effectiveRightOpen = hasActiveRightRail && (rightRailOpen ?? Boolean(rightRail));
  const shellRef = useRef<HTMLDivElement>(null);
  const rightTrackFocusedRef = useRef(false);
  const stores = useOptionalWorkbenchStores();
  const [shellElement, setShellElement] = useState<HTMLDivElement | null>(null);
  const [rightRailHost, setRightRailHost] = useState<HTMLDivElement | null>(null);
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
  const prevStateRef = useRef({ leftOpen: !sidebarCollapsed, rightOpen: effectiveRightOpen });

  const [controller] = useState(
    () =>
      new ShellMotionController({
        leftOpen: !sidebarCollapsed,
        rightOpen: effectiveRightOpen,
        rightProfile: resolvedProfile,
      }),
  );

  const snapshot = useStore(controller.snapshotStore, (state) => state);
  const overlayOpen =
    hasSidebar && hasActiveRightRail && effectiveRightOpen && snapshot.right.overlay;
  const showResizeHandle = effectiveRightOpen && activeProfileSpec !== null && !snapshot.narrow;

  function dismissOverlay(): void {
    onRightRailOpenChange?.(false);
    focusRightRailAnchor(shellRef.current);
  }

  useOverlayEscapeDismiss(overlayOpen, shellRef, dismissOverlay);

  const resizeHandle = useRightRailResize(
    controller,
    hasSidebar && showResizeHandle,
    activeProfileSpec,
    snapshot.right.fullWidth,
    onRightRailOpenChange,
  );

  // Sync shell attachment, spring targets/profile snaps, and inert/focus rescue in one synchronous layout pass.
  useLayoutEffect(() => {
    const shell = hasSidebar ? shellRef.current : null;
    controller.attach(shell);
    if (!shell) return;

    const prev = prevStateRef.current;
    const leftOpen = !sidebarCollapsed;
    prevStateRef.current = { leftOpen, rightOpen: effectiveRightOpen };

    controller.setOpen("left", leftOpen);
    controller.setRightProfile(resolvedProfile, effectiveRightOpen);

    syncRailInertAndFocus(
      shell,
      ".workbench-sidebar",
      ".workbench-anchor-left [data-sidebar-toggle]",
      leftOpen,
      prev.leftOpen,
    );
    if (hasRightRailTrack) {
      syncRailInertAndFocus(
        shell,
        ".workbench-right-rail-inner",
        RIGHT_RAIL_ANCHOR_SELECTOR,
        effectiveRightOpen,
        prev.rightOpen,
        rightTrackFocusedRef.current,
      );
      if (!effectiveRightOpen) {
        rightTrackFocusedRef.current = false;
      }
    }
  }, [
    controller,
    hasSidebar,
    hasRightRailTrack,
    sidebarCollapsed,
    resolvedProfile,
    effectiveRightOpen,
  ]);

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

  const rightRailBridgeValue = {
    hostElement: hasSidebar && hasRightRailTrack ? rightRailHost : null,
    phase: hasSidebar ? snapshot.right.phase : ("collapsed" as const),
    insideShell: hasSidebar,
  };

  return (
    <ShellMotionContext value={hasSidebar ? controller : null}>
      <DeskShellElementContext value={hasSidebar ? shellElement : null}>
        <RightRailHostBridgeContext value={rightRailBridgeValue}>
          <RightRailHostContext value={hasSidebar && hasRightRailTrack ? rightRailHost : null}>
            <div
              ref={(node) => {
                shellRef.current = node;
                setShellElement(node);
              }}
              className={hasSidebar ? "workbench-shell" : "contents"}
              data-sidebar={hasSidebar ? (sidebarCollapsed ? "collapsed" : "expanded") : undefined}
              data-sidebar-phase={hasSidebar ? snapshot.left.phase : undefined}
              data-right-rail={
                hasSidebar && hasActiveRightRail
                  ? effectiveRightOpen
                    ? "open"
                    : "closed"
                  : undefined
              }
              data-right-rail-profile={hasSidebar ? resolvedProfile : undefined}
              data-right-rail-phase={
                hasSidebar && hasRightRailTrack ? snapshot.right.phase : undefined
              }
              data-right-rail-overlay={
                hasSidebar && hasActiveRightRail && snapshot.right.overlay ? "true" : undefined
              }
              data-shell-animating={hasSidebar && snapshot.animating ? "true" : undefined}
              data-shell-dragging={hasSidebar && snapshot.dragging ? "true" : undefined}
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
              {overlayOpen && (
                <div
                  aria-hidden="true"
                  data-slot="right-rail-scrim"
                  className="workbench-right-rail-scrim"
                  onClick={dismissOverlay}
                />
              )}
              {hasSidebar && hasRightRailTrack && (
                <div
                  className="workbench-right-rail-track"
                  data-slot="right-rail-track"
                  onFocus={() => {
                    rightTrackFocusedRef.current = true;
                  }}
                  onBlur={(event) => {
                    if (
                      !(event.relatedTarget instanceof Node) ||
                      !event.currentTarget.contains(event.relatedTarget)
                    ) {
                      rightTrackFocusedRef.current = false;
                    }
                  }}
                >
                  {showResizeHandle && activeProfileSpec && (
                    <div
                      ref={(node) => {
                        if (!node) return;
                        return () => {
                          if (document.activeElement === node) {
                            rightTrackFocusedRef.current = true;
                          }
                        };
                      }}
                      role="separator"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-label={activeProfileSpec.resizeLabel}
                      aria-valuemin={activeProfileSpec.minWidth}
                      aria-valuemax={activeProfileSpec.maxWidth}
                      aria-valuenow={snapshot.right.fullWidth}
                      data-slot="right-rail-resize-handle"
                      className="workbench-right-rail-resize-handle"
                      onPointerDown={resizeHandle.onPointerDown}
                      onKeyDown={resizeHandle.onKeyDown}
                    />
                  )}
                  <div
                    ref={setRightRailHost}
                    id={resolvedProfile === "bot-home" ? "bot-home" : undefined}
                    className="workbench-right-rail-inner"
                    data-slot="right-rail-host"
                  >
                    {rightRail}
                  </div>
                </div>
              )}
              {hasSidebar && leftAnchor && (
                <div
                  className="workbench-anchor workbench-anchor-left"
                  data-slot="shell-left-anchor"
                >
                  {leftAnchor}
                </div>
              )}
              {hasSidebar && rightAnchor && (
                <div
                  className="workbench-anchor workbench-anchor-right"
                  data-slot="shell-right-anchor"
                >
                  {rightAnchor}
                </div>
              )}
            </div>
          </RightRailHostContext>
        </RightRailHostBridgeContext>
      </DeskShellElementContext>
    </ShellMotionContext>
  );
}

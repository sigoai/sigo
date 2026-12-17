import type { TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";
import {
  use,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { m, transitions, useIsPresent, useReducedMotion } from "../../../ui/motion/index.ts";
import { computerClient } from "../../environment/environment-api.ts";
import {
  resolveProjectedTerminal,
  useEnvironmentTerminal,
} from "../../environment/environment-terminal-store.ts";
import { useCoreLink } from "../core-link.ts";
import {
  isMachineTargetOffline,
  machineTargetLoss,
  useMachineTargetRecovery,
} from "../machine-target-status.ts";
import { useSplitBeside } from "../pane-requests.ts";
import { animateTerminalPin } from "../peek/animate-terminal-pin.ts";
import type { PeekPlacement } from "../peek/peek-geometry.ts";
import { usePeekShell } from "../peek/use-peek-shell.ts";
import { isApple, useShortcut } from "../shortcuts.ts";
import { SingleTerminalStage } from "../single-terminal-stage.tsx";
import { TerminalObserver } from "../terminal-observer.tsx";
import { useNow } from "../use-now.ts";
import { WindowSceneRole } from "../window-scene.ts";
import { useWorkbench } from "../workbench-context.ts";
import { claimScratchFocus, releaseScratchFocus, useScratchFocused } from "./scratch-focus.ts";
import {
  nextKeyboardResizeHeight,
  ScratchResizeHandle,
  ScratchSheetFallback,
  ScratchSheetHeader,
  ScratchSheetPresence,
} from "./scratch-sheet-chrome.tsx";

export { ScratchSheetPresence };
import {
  clampScratchHeightForGrid,
  readStoredScratchHeight,
  SCRATCH_DEFAULT_HEIGHT_RATIO,
  SCRATCH_MAX_HEIGHT_RATIO,
  SCRATCH_MIN_HEIGHT_PX,
  SCRATCH_OUTSET_PX,
  writeStoredScratchHeight,
  type ScratchState,
} from "./scratch-state.ts";

import "./scratch-sheet.css";

const SCRATCH_SLIDE_OFFSET_PX = 24;

export interface ScratchSheetLayout {
  readonly sidebarCollapsed: boolean;
  readonly railOpen: boolean;
}

export interface ScratchSheetActions {
  readonly onClose: (restoreFocus: boolean) => void;
  readonly onExited: (reference: TerminalReference) => void;
  /** The Scratch terminal became a layout pane, so it is no longer this root's Scratch. */
  readonly onPromoted: (reference: TerminalReference) => void;
  readonly onToggleZoom: () => void;
  readonly onRetry: () => void;
  readonly onConnectionEnd: () => void;
}

export interface ScratchSheetProps {
  readonly state: ScratchState;
  readonly directory: TerminalDirectory | undefined;
  readonly layout: ScratchSheetLayout;
  /** Whether the local or remote host core is disconnected: dims and disables sheet contents while keeping the outer sheet opaque. */
  readonly coreLost?: boolean | undefined;
  readonly actions: ScratchSheetActions;
}

export function ScratchSheet({
  state,
  directory,
  layout,
  coreLost = false,
  actions,
}: ScratchSheetProps) {
  const titleId = useId();
  const isPresent = useIsPresent();
  const reducedMotion = useReducedMotion() ?? false;
  const [scratchFocused, setScratchFocused] = useState(true);
  const [pinning, setPinning] = useState(false);
  const [preferredHeight, setPreferredHeight] = useState<number | undefined>(
    readStoredScratchHeight,
  );
  const [readyKey, setReadyKey] = useState<string>();
  const ownerRef = useRef<symbol | null>(null);
  const isScratchZoomOwner = useScratchFocused();
  const workbench = useWorkbench();
  const coreLink = useCoreLink();
  const active = use(WindowSceneRole) === "active";
  const { zoomed, session } = state;
  const core = session
    ? directory?.cores.find(({ coreId }) => coreId === session.reference.coreId)
    : undefined;
  const sessionClient = session
    ? computerClient(workbench, session.reference.environmentId)
    : undefined;
  const liveTerminal = useEnvironmentTerminal(
    sessionClient,
    session?.reference.coreId,
    session?.reference.terminalId,
    Boolean(session && active && isPresent),
  );
  const terminal = session
    ? resolveProjectedTerminal(
        sessionClient,
        liveTerminal,
        core?.terminals,
        session.reference.terminalId,
      )
    : undefined;
  const finished = terminal?.state === "finished";
  // A remembered session is mounted while summon confirms it; an exit or end seen before then belongs to a stale
  // record that the receipt replaces, so it must not close the sheet.
  const confirming = state.loading;
  const recoveries =
    useMachineTargetRecovery(session?.reference.coreId ?? "", core?.machine) + coreLink.recoveries;
  const sessionKey = session
    ? `${session.reference.coreId}:${session.reference.terminalId}:${recoveries}`
    : undefined;
  const ready = sessionKey !== undefined && readyKey === sessionKey;
  const machineOffline = isMachineTargetOffline(core?.machine);
  const now = useNow(active && isPresent && machineOffline);
  const targetLoss = machineTargetLoss(core?.machine, now, actions.onConnectionEnd);
  const splitBeside = useSplitBeside();
  const pinTarget =
    session &&
    splitBeside?.environmentId === session.reference.environmentId &&
    splitBeside.coreId === session.reference.coreId
      ? splitBeside
      : undefined;
  const canPin = Boolean(
    pinTarget &&
    session &&
    !pinning &&
    active &&
    isPresent &&
    !coreLost &&
    !coreLink.lost &&
    !finished,
  );

  const reportExited = useEffectEvent((reference: TerminalReference) => {
    if (!pinning && !confirming) actions.onExited(reference);
  });
  useEffect(() => {
    if (finished && session && active && isPresent && !pinning && !confirming) {
      reportExited(session.reference);
    }
  }, [finished, session, active, isPresent, pinning, confirming]);

  function openAsPane(): void {
    if (!canPin || !pinTarget || !session || sheetRef.current?.closest("[inert]")) return;
    const bounds = sheetRef.current?.getBoundingClientRect();
    const reference = session.reference;
    setPinning(true);
    const started = pinTarget.split(session.reference.terminalId, {
      direction: "right",
      onExisting() {
        setPinning(false);
        actions.onPromoted(reference);
        actions.onClose(false);
      },
      onPinned(paneId) {
        setPinning(false);
        actions.onPromoted(reference);
        actions.onClose(false);
        if (bounds) animateTerminalPin(bounds, paneId);
      },
      onRejected() {
        setPinning(false);
      },
    });
    if (!started) setPinning(false);
  }

  const canOwnZoom = active && isPresent && scratchFocused;
  useLayoutEffect(() => {
    ownerRef.current ??= Symbol("scratch-sheet");
    const owner = ownerRef.current;
    if (canOwnZoom) claimScratchFocus(owner);
    else releaseScratchFocus(owner);
    return () => {
      releaseScratchFocus(owner);
    };
  }, [canOwnZoom]);

  useShortcut("toggle-pane-zoom", actions.onToggleZoom, {
    available: active && isPresent,
    registered: isScratchZoomOwner,
  });

  const placement: PeekPlacement = zoomed
    ? { kind: "fill", outset: SCRATCH_OUTSET_PX }
    : {
        kind: "bottom",
        ...(preferredHeight !== undefined && { preferredHeight }),
        heightRatio: SCRATCH_DEFAULT_HEIGHT_RATIO,
        minHeight: SCRATCH_MIN_HEIGHT_PX,
        maxHeightRatio: SCRATCH_MAX_HEIGHT_RATIO,
        outset: SCRATCH_OUTSET_PX,
      };

  const { sheetRef, bounds, geometry, draggingResize, onVerticalResizeStart } = usePeekShell({
    sidebarCollapsed: layout.sidebarCollapsed,
    railOpen: layout.railOpen,
    placement,
    keepOpenSelectors: [],
    // Clicking a pane above moves focus there and leaves Scratch open (Decision 0113).
    dismissEnabled: false,
    onDismiss: () => {},
    verticalResize: zoomed
      ? undefined
      : {
          clampHeight: clampScratchHeightForGrid,
          onHeightChange: setPreferredHeight,
          onHeightCommit: writeStoredScratchHeight,
        },
  });

  const gridHeight = Math.max(0, bounds.bottom - bounds.top);
  const minHeight = Math.min(SCRATCH_MIN_HEIGHT_PX, gridHeight);
  const maxHeight = Math.max(minHeight, Math.floor(gridHeight * SCRATCH_MAX_HEIGHT_RATIO));
  const currentInnerHeight = Math.max(0, geometry.height - SCRATCH_OUTSET_PX);

  function handleResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (zoomed || gridHeight <= 0) return;
    const next = nextKeyboardResizeHeight(
      event.key,
      event.shiftKey,
      currentInnerHeight,
      gridHeight,
      minHeight,
      maxHeight,
    );
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setPreferredHeight(next);
    writeStoredScratchHeight(next);
  }

  return (
    <section
      ref={sheetRef}
      className="scratch-sheet"
      data-scratch-sheet=""
      data-scratch-address={session?.reference.terminalId}
      data-scratch-root={session?.root}
      data-scratch-zoomed={zoomed || undefined}
      data-core={coreLost && coreLink.showConnectionNotice ? "lost" : undefined}
      data-dragging-resize={draggingResize || undefined}
      data-exiting={!isPresent || undefined}
      role="dialog"
      aria-labelledby={titleId}
      aria-modal={false}
      inert={!active || !isPresent}
      tabIndex={-1}
      style={geometry}
      onFocusCapture={() => setScratchFocused(true)}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          setScratchFocused(false);
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return;
        if (
          event.key === "Enter" &&
          (event.metaKey || (!isApple && event.ctrlKey)) &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) openAsPane();
        }
      }}
    >
      <m.div
        className="scratch-sheet-surface"
        data-slot="scratch-sheet-surface"
        initial={reducedMotion ? false : { opacity: 0, y: SCRATCH_SLIDE_OFFSET_PX }}
        animate={
          reducedMotion ? { opacity: 1, y: 0 } : { opacity: 1, y: 0, transition: transitions.enter }
        }
        {...(!reducedMotion && {
          exit: { opacity: 0, y: SCRATCH_SLIDE_OFFSET_PX, transition: transitions.exit },
        })}
      >
        <div className="scratch-sheet-content" inert={coreLost || coreLink.lost || undefined}>
          {!zoomed && (
            <ScratchResizeHandle
              minHeight={minHeight}
              maxHeight={maxHeight}
              currentHeight={currentInnerHeight}
              dragging={draggingResize}
              onPointerDown={onVerticalResizeStart}
              onKeyDown={handleResizeKeyDown}
            />
          )}
          <ScratchSheetHeader
            titleId={titleId}
            rootName={session?.name}
            canPin={canPin}
            zoomed={zoomed}
            onPin={openAsPane}
            onToggleZoom={actions.onToggleZoom}
            onHide={() => actions.onClose(true)}
          />
          <div className="scratch-sheet-body" data-terminal-surface="">
            {state.error || !session ? (
              <ScratchSheetFallback error={state.error} onRetry={actions.onRetry} />
            ) : (
              <SingleTerminalStage
                terminal={session.reference.terminalId}
                spaceId="scratch-terminal"
                paneId="scratch-terminal"
              >
                <TerminalObserver
                  key={sessionKey}
                  reference={session.reference}
                  localFilePaths={
                    sessionClient?.target.via === "local" &&
                    !!core &&
                    !core.machine &&
                    !session.reference.terminalId.includes("/")
                  }
                  title={session.name ? `Scratch · ${session.name}` : "Scratch"}
                  targetLoss={targetLoss}
                  recovered={recoveries > 0}
                  cardFocused={scratchFocused && isPresent}
                  exited={finished}
                  onConnectionEnd={actions.onConnectionEnd}
                  presented={active && isPresent}
                  frame={(chrome, view) => (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                      {chrome.grid}
                      {chrome.otherInput && (
                        <div className="flex flex-none items-center border-b border-line-hair bg-surface-modal px-3.5 py-1 text-caption text-fg-muted">
                          {chrome.otherInput}
                        </div>
                      )}
                      {chrome.banner}
                      {view}
                    </div>
                  )}
                  peek={{
                    focusRoot: sheetRef,
                    takeControlOnOpen: true,
                    onOwnership: () => {},
                    onEnd: () => {
                      if (session && !pinning && !confirming) actions.onExited(session.reference);
                    },
                    ready,
                    onReady: () => {
                      if (sessionKey) setReadyKey(sessionKey);
                    },
                    onGrid: () => {},
                  }}
                />
              </SingleTerminalStage>
            )}
          </div>
        </div>
      </m.div>
    </section>
  );
}

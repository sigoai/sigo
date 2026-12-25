/* oxlint-disable react-hooks/exhaustive-deps -- This hook keeps the original observer effect dependency contract. */
// Terminal observer lifecycle effects: reconnect timers, upstream recovery, viewing reports, and transient notices.
import type { ControlHolder, TerminalGrid } from "@sigo/terminals/contract";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { AccessibilityInfo, AppState, BackHandler } from "react-native";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import type { AccessRefusal } from "./environment/join.ts";
import {
  adoptMovedPty,
  fitsGrid,
  type ChannelCommand,
  type Operation,
  type Viewer,
} from "./terminal-observer-surface.ts";
import { holderLabel } from "./terminal-other-input.tsx";
import { TerminalRetryDelay } from "./terminal-retry-delay.ts";

/** Everything the observer reacts to after render: timers, upstream transitions, and transient banners. */
export function useObserverLifecycleEffects(
  ctx: {
    readonly active: boolean;
    readonly visible: boolean;
    readonly status: TerminalPaneStatus;
    readonly upstreamBlocked: boolean;
    readonly connectionProbe: boolean;
    readonly identityMismatch: boolean;
    readonly viewing: boolean;
    readonly otherInput: { holder?: ControlHolder | undefined } | undefined;
    readonly lost: { holder?: ControlHolder | undefined } | undefined;
    readonly readingText: boolean;
    readonly controlling: boolean | undefined;
    readonly ptyGrid: TerminalGrid | undefined;
    readonly operation: Operation | undefined;
    readonly lastFrameAtRef: MutableRefObject<number | undefined>;
    readonly viewer: MutableRefObject<Viewer | undefined>;
    readonly fontScale: number;
    readonly setAutoReconnect: Dispatch<SetStateAction<number>>;
    readonly setLastFrameAt: (value: number) => void;
    readonly setOtherInput: (value: { holder?: ControlHolder | undefined } | undefined) => void;
    readonly setLost: (value: { holder?: ControlHolder | undefined } | undefined) => void;
    readonly setScreenText: (value: string | undefined) => void;
    readonly measureGrid: () => void;
    readonly runCommand: (command: ChannelCommand) => Promise<void>;
  },
  environmentState: MobileEnvironmentProjectionState | undefined,
  onAccessRequired: (reason?: AccessRefusal) => void,
  onViewing: ((viewing: boolean) => void) | undefined,
) {
  const {
    active,
    visible,
    status,
    upstreamBlocked,
    connectionProbe,
    identityMismatch,
    viewing,
    otherInput,
    lost,
    readingText,
    controlling,
    ptyGrid,
    operation,
    lastFrameAtRef,
    viewer,
    setAutoReconnect,
    setLastFrameAt,
    setOtherInput,
    setLost,
    setScreenText,
    measureGrid,
    runCommand,
    fontScale,
  } = ctx;

  const [retryDelay] = useState(() => new TerminalRetryDelay());
  // A terminal that is shown again, or whose computer came back, is tried soon.
  useEffect(() => {
    if (active && visible && !upstreamBlocked) retryDelay.reset();
  }, [active, visible, upstreamBlocked]);

  // A terminal stream can close while the computer's directory connection stays healthy.
  useEffect(() => {
    if (status === "observing") retryDelay.live();
    if (!active || !visible || status !== "disconnected" || upstreamBlocked || connectionProbe)
      return;
    const timer = setTimeout(() => setAutoReconnect((current) => current + 1), retryDelay.next());
    return () => clearTimeout(timer);
  }, [active, visible, status, upstreamBlocked, connectionProbe]);

  const accessRequired = useEffectEvent(onAccessRequired);
  const prevUpstreamBlocked = useRef(false);
  const lastEnvRecoveries = useRef(environmentState?.recoveries ?? 0);

  // Freeze the last-frame timestamp when an upstream issue becomes blocking so the banner shows the real HH:MM.
  useEffect(() => {
    if (upstreamBlocked && lastFrameAtRef.current !== undefined) {
      setLastFrameAt(lastFrameAtRef.current);
    }
  }, [upstreamBlocked]);

  // Route immediately to the refusal screen and stop observing when device access is revoked; forbid further input or reads.
  useEffect(() => {
    if (environmentState?.phase !== "refused") return;
    const reason =
      environmentState.refusal === "approval_denied" ? "grant_rejected" : environmentState.refusal;
    accessRequired(reason);
  }, [environmentState?.phase, environmentState?.refusal]);

  // When an upstream fault (local core unreachable, Machine target offline, or Environment transport drop) recovers, auto-reattach without remounting the native view.
  useEffect(() => {
    const wasBlocked = prevUpstreamBlocked.current;
    prevUpstreamBlocked.current = upstreamBlocked;
    const nextRecoveries = environmentState?.recoveries ?? 0;
    const envRecovered = nextRecoveries !== lastEnvRecoveries.current;
    lastEnvRecoveries.current = nextRecoveries;

    if (!active || identityMismatch || status === "unavailable") return;
    if ((wasBlocked && !upstreamBlocked) || (envRecovered && status !== "observing")) {
      setAutoReconnect((current) => current + 1);
    }
  }, [active, environmentState?.recoveries, identityMismatch, status, upstreamBlocked]);

  const reportViewing = useEffectEvent((value: boolean) => onViewing?.(value));
  useEffect(() => {
    reportViewing(viewing);
    return () => reportViewing(false);
  }, [viewing]);

  const measureFontGrid = useEffectEvent(measureGrid);
  useLayoutEffect(() => {
    measureFontGrid();
  }, [fontScale]);

  // Terminal view covered by Home or returned to foreground: report visibility to Host daemon (invisible mounts do not take control, ADR-0016 amendment).
  useEffect(() => {
    viewer.current?.channel?.setVisible(visible);
  }, [visible]);

  const resizeToFit = useEffectEvent((grid: TerminalGrid) => {
    const connection = viewer.current;
    if (!connection) return;
    adoptMovedPty(connection, grid);
    if (!connection.movedPty && !fitsGrid(connection.targetGrid, grid))
      void runCommand({ kind: "resize", ...grid });
  });
  useEffect(() => {
    if (!controlling || !ptyGrid || operation) return;
    const timer = setTimeout(() => resizeToFit(ptyGrid), 150);
    return () => clearTimeout(timer);
  }, [controlling, ptyGrid, operation]);

  useEffect(() => {
    if (otherInput && AppState.currentState === "active")
      AccessibilityInfo.announceForAccessibility(
        `${holderLabel(otherInput.holder)} just typed; layout now follows the other device's size`,
      );
  }, [otherInput]);

  useEffect(() => {
    if (!otherInput) return;
    const timer = setTimeout(() => setOtherInput(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [otherInput]);

  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setLost(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [lost]);

  useEffect(() => {
    if (!readingText) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setScreenText(undefined);
      return true;
    });
    return () => back.remove();
  }, [readingText]);
}

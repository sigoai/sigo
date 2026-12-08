import type { LocalCoreStatus } from "@sigo/environment/contract";
import { createContext, use, useEffect, useState } from "react";

// Connection state for workbench and terminal sources: classified across four scopes -- client-to-environment transport, local/remote core, machine target, and single pane (SIGO-262).
// Local core reconnect backoff is maintained by Companion's LocalCoreManager and pushed via `/api/environment/stream`;
// the client no longer runs an independent core backoff timer (the transitional core-reconnect.ts has been removed).

export interface ReconnectSnapshot {
  /** Core is lost and Companion is automatically reconnecting. */
  lost: boolean;
  /** Number of automatic or manual retries since this disconnect. */
  retries: number;
  /** Seconds remaining until the next retry (rounded up); undefined while reconnecting or unscheduled. */
  secondsLeft: number | undefined;
  /** Number of recoveries from disconnect: panes use this to reattach terminal streams. */
  recoveries: number;
}

/** Remote computer environment transport lost or host core unreachable: computer name, scope, disconnect start time, and "Retry" for the pane loss bar. */
export interface ComputerLoss {
  name: string;
  since: number;
  retrying: boolean;
  retry: () => void;
  scope?: "client_transport" | "local_core" | undefined;
  state?: string | undefined;
  message?: string | undefined;
}

export interface CoreLink {
  lost: boolean;
  /** Number of recoveries from disconnect; changes trigger pane reconnection. */
  recoveries: number;
  /** Report timestamp when a pane finishes rendering a new frame (writes ref only, no re-render), used to display the last frame time in the loss banner. */
  reportFrame?: ((at: number) => void) | undefined;
  /** Non-destructive environment stream probe when a single pane's terminal stream disconnects (does not tear down a healthy environment stream). */
  probeEnvironment?: (() => void) | undefined;
  /** Display name of the computer hosting this workbench layer (used for remote FilePeek loading footers). */
  computerName?: string | undefined;
  /** Remote computer loss (Web only); desktop local core disconnection does not go through here. */
  computer?: ComputerLoss | undefined;
}

export const CoreLinkContext = createContext<CoreLink>({ lost: false, recoveries: 0 });

export function useCoreLink(): CoreLink {
  return use(CoreLinkContext);
}

/**
 * Display Companion-pushed core auto-reconnect state and countdown (no longer runs a client-side core reconnect timer):
 * - When connected to `/api/environment/stream`, reads `coreStatus.attempt` / `coreStatus.nextRetryAt` directly;
 * - When Companion returns `503 core_unavailable` on startup, reads stream reconnect's `fallbackAttempt` / `fallbackNextRetryAt`;
 * - Increments `recoveries` upon recovery to drive automatic reattachment of affected panes.
 */
export function useCoreReconnect({
  lost,
  coreStatus,
  fallbackAttempt = 0,
  fallbackNextRetryAt = null,
  onRetry,
}: {
  lost: boolean;
  coreStatus: LocalCoreStatus | undefined;
  fallbackAttempt?: number | undefined;
  fallbackNextRetryAt?: number | null | undefined;
  onRetry: () => unknown;
}): {
  snapshot: ReconnectSnapshot;
  retryNow: () => void;
} {
  const [track, setTrack] = useState<{ wasLost: boolean; recoveries: number }>({
    wasLost: false,
    recoveries: 0,
  });
  const [now, setNow] = useState(() => Date.now());

  if (lost !== track.wasLost) {
    setTrack({
      wasLost: lost,
      recoveries: !lost ? track.recoveries + 1 : track.recoveries,
    });
  }

  useEffect(() => {
    if (!lost) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [lost]);

  const nextRetryAt = coreStatus?.nextRetryAt ?? fallbackNextRetryAt;
  const secondsLeft =
    lost && nextRetryAt !== null ? Math.max(0, Math.ceil((nextRetryAt - now) / 1000)) : undefined;
  const retries = coreStatus?.attempt ?? fallbackAttempt;

  return {
    snapshot: {
      lost,
      retries: lost ? retries : 0,
      secondsLeft,
      recoveries: track.recoveries,
    },
    retryNow: () => void onRetry(),
  };
}

/**
 * Web: record the disconnect start time when a remote computer's transport or host core is lost after a directory was previously read.
 * Panes need no recovery count here: remote data channels remount themselves (ADR-0028) and core loss counts through `useCoreReconnect`.
 */
export function useComputerLoss(
  lost: boolean,
  disconnectedAt: number,
): { lost: boolean; since: number } {
  const [state, setState] = useState({ lost: false, since: 0 });
  if (lost !== state.lost) {
    const next = { lost, since: lost ? disconnectedAt : 0 };
    setState(next);
    return next;
  }
  return state;
}

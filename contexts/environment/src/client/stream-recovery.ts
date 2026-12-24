import {
  applyEnvironmentStreamEvent,
  type EnvironmentProjectionState,
  type EnvironmentStreamEvent,
} from "../contract.ts";

// Shared Environment projection stream helpers for Web and Mobile clients (React-free, using only cross-runtime standard APIs):
// - Unified exponential backoff on disconnect, wakeable wait, local core disconnection detection, and event stream reduction (including gap resync and recovery counter).

/** Default minimum backoff after Environment projection stream disconnect (ms). */
export const DEFAULT_ENVIRONMENT_STREAM_RETRY_MIN_MS: number = 150;
/** Default maximum backoff after Environment projection stream disconnect (ms). */
export const DEFAULT_ENVIRONMENT_STREAM_RETRY_MAX_MS: number = 15_000;
/** Default polling interval while waiting for new device approval (ms). */
export const DEFAULT_APPROVAL_POLL_MS: number = 2_000;

export interface EnvironmentStreamRetryOptions {
  readonly minMs?: number;
  readonly maxMs?: number;
}

/**
 * Computes the next reconnect backoff delay (ms) for the client Environment projection stream.
 * `attempt` is 0-indexed: attempt 0 returns `minMs`, then doubles and caps at `maxMs`.
 */
export function computeEnvironmentStreamRetryDelay(
  attempt: number,
  options: EnvironmentStreamRetryOptions = {},
): number {
  const minMs = Math.max(1, options.minMs ?? DEFAULT_ENVIRONMENT_STREAM_RETRY_MIN_MS);
  const maxMs = Math.max(minMs, options.maxMs ?? DEFAULT_ENVIRONMENT_STREAM_RETRY_MAX_MS);
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(minMs * 2 ** safeAttempt, maxMs);
}

/** Spreads retries, so that every computer of an account, or every device, does not come back at the same moment. */
export function withJitter(ms: number): number {
  return ms * (0.5 + Math.random() / 2);
}

/**
 * Wait that can be interrupted by external abort or wake:
 * - Resolves immediately when `signal` aborts (e.g. stopping the stream or backgrounding) or `wake` aborts (e.g. network recovery or user tap to reconnect).
 */
export function pauseWithWake(ms: number, signal: AbortSignal, wake: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || wake.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      wake.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    wake.addEventListener("abort", done, { once: true });
  });
}

/** Returns whether the local core in the current Environment projection is disconnected or reconnecting. */
export function isLocalCoreDisconnected(
  projection: EnvironmentProjectionState | undefined,
): boolean {
  const state = projection?.localCore.state;
  return state === "reconnecting" || state === "unreachable";
}

export interface EnvironmentStreamReductionOptions {
  /** Whether to discard prior state and force-reset from a new snapshot (e.g. after an explicit retry). */
  readonly forceReset?: boolean;
  /** Whether the client was in transport disconnection or local core disconnection before this event arrived. */
  readonly hadDisconnection?: boolean;
}

export type EnvironmentStreamReduction =
  | {
      readonly kind: "resync";
      readonly state: EnvironmentProjectionState | undefined;
    }
  | {
      readonly kind: "applied";
      readonly state: EnvironmentProjectionState;
      readonly localCoreDisconnected: boolean;
      /** Whether this transition just recovered from transport or local core disconnection to available (used by clients to increment `recoveries`). */
      readonly recovered: boolean;
    };

/**
 * Reduces a single `/api/environment/stream` frame event:
 * - Handles sequence gaps by triggering `resync`;
 * - Computes the updated projection, local core disconnection state, and whether a disconnection-to-recovery transition completed.
 */
export function reduceEnvironmentStreamEvent(
  current: EnvironmentProjectionState | undefined,
  event: EnvironmentStreamEvent,
  options: EnvironmentStreamReductionOptions = {},
): EnvironmentStreamReduction {
  const base = options.forceReset ? undefined : current;
  const applied = applyEnvironmentStreamEvent(base, event);
  if (applied.resyncRequired || !applied.state) {
    return { kind: "resync", state: applied.state };
  }
  const localCoreDisconnected = isLocalCoreDisconnected(applied.state);
  const wasDisconnected = options.hadDisconnection === true || isLocalCoreDisconnected(current);
  const recovered = wasDisconnected && !localCoreDisconnected;
  return {
    kind: "applied",
    state: applied.state,
    localCoreDisconnected,
    recovered,
  };
}

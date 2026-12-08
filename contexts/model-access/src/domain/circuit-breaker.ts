import type { HostedCircuitState } from "../contract.ts";

export interface HostedCircuitBreakerOptions {
  readonly failureThreshold?: number | undefined;
  readonly resetTimeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface HostedCircuitBreaker {
  canAttempt(): boolean;
  recordSuccess(): void;
  recordFailure(): void;
  reset(): void;
  snapshot(): HostedCircuitState;
}

/**
 * Simple deterministic circuit breaker protecting hosted model routing against cascading outages.
 * Transitions: `closed` -> `open` after `failureThreshold` failures -> `half_open` after `resetTimeoutMs`.
 */
export function createHostedCircuitBreaker(
  options: HostedCircuitBreakerOptions = {},
): HostedCircuitBreaker {
  const failureThreshold = options.failureThreshold ?? 5;
  const resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
  const clock = options.now ?? (() => Date.now());

  let state: HostedCircuitState["state"] = "closed";
  let consecutiveFailures = 0;
  let openedAt: number | null = null;
  let nextAttemptAt: number | null = null;

  function maybePromoteHalfOpen(): void {
    if (state === "open" && nextAttemptAt !== null && clock() >= nextAttemptAt) {
      state = "half_open";
    }
  }

  return {
    canAttempt(): boolean {
      maybePromoteHalfOpen();
      return state !== "open";
    },
    recordSuccess(): void {
      state = "closed";
      consecutiveFailures = 0;
      openedAt = null;
      nextAttemptAt = null;
    },
    recordFailure(): void {
      const now = clock();
      consecutiveFailures += 1;
      if (state === "half_open" || consecutiveFailures >= failureThreshold) {
        state = "open";
        openedAt = now;
        nextAttemptAt = now + resetTimeoutMs;
      }
    },
    reset(): void {
      state = "closed";
      consecutiveFailures = 0;
      openedAt = null;
      nextAttemptAt = null;
    },
    snapshot(): HostedCircuitState {
      maybePromoteHalfOpen();
      return {
        state,
        consecutiveFailures,
        openedAt,
        nextAttemptAt,
      };
    },
  };
}

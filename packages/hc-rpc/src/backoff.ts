export const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
export const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
export const DEFAULT_RECONNECT_JITTER_RATIO = 0.25;

export interface ReconnectBackoffOptions {
  /** Base backoff delay for the first reconnect attempt (ms), default 1000. */
  baseDelayMs?: number;
  /** Maximum backoff delay (ms), default 30000. */
  maxDelayMs?: number;
  /**
   * Jitter ratio (0..1), default 0.25.
   * Final delay falls within `[capped * (1 - jitterRatio), capped]`, ensuring jitter without exceeding the cap.
   */
  jitterRatio?: number;
  /** Injectable random source (0..1), defaults to `Math.random`. */
  random?: () => number;
}

/** Compute wait time for reconnect `attempt` (0-indexed): exponential growth, capped, with random jitter. */
export function computeReconnectDelay(
  attempt: number,
  options: ReconnectBackoffOptions = {},
): number {
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS);
  const jitterRatio = Math.min(
    1,
    Math.max(0, options.jitterRatio ?? DEFAULT_RECONNECT_JITTER_RATIO),
  );
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const capped = Math.min(baseDelayMs * 2 ** safeAttempt, maxDelayMs);
  if (jitterRatio === 0) return Math.max(1, Math.round(capped));
  const rawRandom = options.random ? options.random() : Math.random();
  const sample = Math.min(1, Math.max(0, rawRandom));
  const lower = capped * (1 - jitterRatio);
  return Math.max(1, Math.min(maxDelayMs, Math.round(lower + sample * (capped - lower))));
}

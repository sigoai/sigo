import { logRelayMetric } from "./environment/relay-traffic.ts";

// Terminal first-screen and input metrics (before/after comparison for SIGO-294): logged in dev builds only.
// First-screen criteria match the Web Relay path (SIGO-293): 32 ms quiet after first output, or 1 s after first output.

const QUIET_MS = 32;
const MAX_SETTLE_MS = 1000;
const IDLE_READING_MS = 10_000;

/** Clock for metric readings (e.g. send start timestamp). */
export function meterClock(): number {
  return performance.now();
}

export interface TerminalMeter {
  /** A chunk of terminal output has been written to the native view. */
  output(): void;
  /** A send (draft or key) completed. */
  sent(startedAt: number): void;
  stop(): void;
}

export function meterTerminal(path: string): TerminalMeter {
  const noop = { output() {}, sent() {}, stop() {} };
  if (!__DEV__) return noop;
  const started = performance.now();
  let first: number | undefined;
  let settled = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  function later(ms: number, run: () => void) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
    return timer;
  }
  function settle() {
    if (settled || first === undefined) return;
    settled = true;
    logRelayMetric("first-screen", path, { ms: Math.round(performance.now() - started) });
  }
  return {
    output() {
      const now = performance.now();
      if (first === undefined) {
        first = now;
        logRelayMetric("first-output", path, { ms: Math.round(now - started) });
        later(MAX_SETTLE_MS, settle);
        later(IDLE_READING_MS, () =>
          logRelayMetric("idle-10s", path, { ms: Math.round(performance.now() - started) }),
        );
      }
      if (settled) return;
      if (quiet) {
        clearTimeout(quiet);
        timers.delete(quiet);
      }
      quiet = later(QUIET_MS, settle);
    },
    sent(startedAt) {
      logRelayMetric("sent", path, { ms: Math.round(performance.now() - startedAt) });
    },
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

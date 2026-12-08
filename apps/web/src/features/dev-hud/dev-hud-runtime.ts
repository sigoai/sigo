import { registerDevHudSection, type DevHudRow } from "./dev-hud-registry.ts";
import {
  createLatencyTracer,
  type LatencyDistribution,
  type LatencyHop,
  type LatencyTracer,
} from "./latency-trace.ts";
import { createLongFrames, observeLongFrames, supportsLongAnimationFrames } from "./long-frames.ts";

/**
 * Toggle and runtime for the developer HUD overlay (SIGO-176). React-free.
 *
 * Toggle: `localStorage["sigo:dev-hud"] === "1"`, read once on page load (reload after changing). Also off
 * by default in production builds; when off, the tracer is a no-op, the panel does not render, and long
 * frames are not collected. When enabled, exposes `window.sigoDevHud` for acceptance scripts to read reports.
 */

export const DEV_HUD_SWITCH_KEY = "sigo:dev-hud";

const HOP_LABELS: readonly (readonly [LatencyHop, string])[] = [
  ["input", "input key to channel send"],
  ["uplink", "uplink send to core socket write"],
  ["core", "core socket write to next output"],
  ["round-trip", "round-trip send to next output"],
  ["paint", "paint next output to frame submit"],
];

const disabledTracer = createLatencyTracer({ enabled: false });
let tracer: LatencyTracer = disabledTracer;
let stop: (() => void) | undefined;
let resetSamples: (() => void) | undefined;

/** Current tracer; a no-op instance when the HUD toggle is off. */
export function latencyTracer() {
  return tracer;
}

export function isDevHudEnabled() {
  return tracer.enabled;
}

function readSwitch() {
  try {
    return localStorage.getItem(DEV_HUD_SWITCH_KEY) === "1";
  } catch {
    // Treat as disabled when storage is unavailable (e.g., private mode or blocked storage).
    return false;
  }
}

function format({ p50, p95, p99 }: LatencyDistribution) {
  return [p50, p95, p99].map((value) => value.toFixed(1)).join(" / ");
}

/** Called once at entry: enables tracing, long-frame collection, and built-in sections according to the toggle. */
export function startDevHud() {
  stopDevHud();
  if (!readSwitch()) return;
  const active = createLatencyTracer({ enabled: true });
  const frames = createLongFrames({ supported: supportsLongAnimationFrames() });
  tracer = active;
  const cleanups = [
    observeLongFrames(frames),
    registerDevHudSection({
      id: "latency",
      title: "Key latency",
      order: 10,
      rows: () => {
        const summary = active.summary();
        const rows: DevHudRow[] = [
          {
            label: "Samples",
            value: `${summary.count} (p50 / p95 / p99 ms, sum err ${summary.maxSumError.toFixed(3)})`,
          },
        ];
        for (const [hop, label] of HOP_LABELS) {
          const distribution = summary.hops[hop];
          if (distribution) rows.push({ label, value: format(distribution) });
        }
        if (summary.count)
          rows.push({ label: "Total key to frame submit", value: format(summary.total) });
        return rows;
      },
    }),
    registerDevHudSection({
      id: "long-frames",
      title: "Main thread long frames",
      order: 20,
      rows: () => {
        const summary = frames.summary(3);
        return [
          {
            label: summary.supported ? "LoAF" : "rAF gap > 50ms",
            value: `${summary.count} ${summary.count === 1 ? "frame" : "frames"}, ${Math.round(summary.totalMs)}ms (blocking ${Math.round(summary.blockingMs)}ms)`,
          },
          ...summary.top.map(({ source, count, durationMs }) => ({
            label: source,
            value: `${count} × ${Math.round(durationMs)}ms`,
          })),
        ];
      },
    }),
  ];
  const reset = () => {
    active.reset();
    frames.reset();
  };
  const api = {
    latency: () => ({ summary: active.summary(), samples: active.samples() }),
    longFrames: () => frames.summary(10),
    reset,
  };
  Object.defineProperty(window, "sigoDevHud", { value: api, configurable: true });
  resetSamples = reset;
  stop = () => {
    for (const cleanup of cleanups) cleanup();
    Reflect.deleteProperty(window, "sigoDevHud");
  };
}

/** Stops the runtime and resets to the disabled state (for tests and HMR). */
export function stopDevHud() {
  stop?.();
  stop = undefined;
  resetSamples = undefined;
  tracer = disabledTracer;
}

/** Clears collected samples (panel "Clear" button). */
export function resetDevHud() {
  resetSamples?.();
}

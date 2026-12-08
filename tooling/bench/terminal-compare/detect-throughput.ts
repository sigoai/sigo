// Throughput benchmark frame detection and aggregation (SIGO-318): determines from ScreenCaptureKit raw frame sequences
// when the end color marker first stabilizes on screen, computing end-to-end wall-clock duration (ms) and effective throughput (MiB/s).
import { z } from "zod";

const NS_PER_MS = 1_000_000;
const BYTES_PER_MIB = 1024 * 1024;

export const throughputFrameSchema = z.object({
  at: z.number(),
  markerPixels: z.number().int().nonnegative(),
  changedPixels: z.number().int().nonnegative(),
});

export type ThroughputFrame = z.infer<typeof throughputFrameSchema>;

export const throughputSampleSchema = z.object({
  startedAtNs: z.number(),
  ptyDoneMs: z.number().optional(),
  frames: z.array(throughputFrameSchema),
});

export type ThroughputSample = z.infer<typeof throughputSampleSchema>;

export interface ThroughputDetectOptions {
  readonly minMarkerPixels: number;
  readonly timeoutMs: number;
}

export type ThroughputDetection =
  | {
      readonly kind: "done";
      readonly durationMs: number;
      readonly markerAtNs: number;
      readonly framesCaptured: number;
    }
  | { readonly kind: "dirty_baseline" }
  | { readonly kind: "timeout" };

export interface ThroughputSummary {
  readonly n: number;
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly medianMiBPerSec: number;
}

/** Evaluate a single throughput sample: treat an existing pre-start marker as dirty_baseline, and the first post-start frame meeting threshold as done. */
export function detectThroughputRun(
  sample: ThroughputSample,
  options: ThroughputDetectOptions,
): ThroughputDetection {
  for (const frame of sample.frames) {
    if (frame.at < sample.startedAtNs) {
      if (frame.markerPixels >= options.minMarkerPixels) return { kind: "dirty_baseline" };
      continue;
    }
    const durationMs = (frame.at - sample.startedAtNs) / NS_PER_MS;
    if (durationMs > options.timeoutMs) break;
    if (frame.markerPixels >= options.minMarkerPixels) {
      return {
        kind: "done",
        durationMs,
        markerAtNs: frame.at,
        framesCaptured: sample.frames.length,
      };
    }
  }
  return { kind: "timeout" };
}

/** Summarize wall-clock durations across multiple throughput runs (using the exact median and corresponding MiB/s). */
export function summarizeThroughputRuns(
  durationsMs: readonly number[],
  payloadBytes: number,
): ThroughputSummary {
  if (durationsMs.length === 0) throw new Error("没有有效吞吐样本，无法统计");
  const sorted = durationsMs.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1
      ? (sorted[mid] ?? 0)
      : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted.at(-1) ?? 0;
  const meanMs = sorted.reduce((acc, value) => acc + value, 0) / sorted.length;
  const medianMiBPerSec = medianMs > 0 ? payloadBytes / BYTES_PER_MIB / (medianMs / 1000) : 0;
  return {
    n: sorted.length,
    medianMs,
    minMs,
    maxMs,
    meanMs,
    medianMiBPerSec,
  };
}

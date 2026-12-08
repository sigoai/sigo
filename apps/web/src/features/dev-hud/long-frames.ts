import { z } from "zod";

/**
 * Main-thread long frames (SIGO-176). React-free.
 *
 * Engines supporting the Long Animation Frames API (Chromium, Electron) record LoAF entries with script
 * attribution; unsupported engines (WebKit) fall back to rAF frame gaps: intervals over 50ms count as
 * a long frame without attribution.
 */

const LONG_FRAME_MS = 50;
const UNATTRIBUTED = "(unattributed)";

const scriptSchema = z.object({
  invoker: z.string().optional(),
  sourceURL: z.string().optional(),
  sourceFunctionName: z.string().optional(),
  duration: z.number(),
});

// Shape of a LoAF entry from `toJSON()`; browser APIs are also narrowed as external input.
const entrySchema = z.object({
  startTime: z.number(),
  duration: z.number(),
  blockingDuration: z.number().optional(),
  scripts: z.array(scriptSchema).optional(),
});

interface LongFrame {
  readonly startTime: number;
  readonly duration: number;
  readonly blockingDuration: number;
  readonly scripts: readonly { readonly source: string; readonly duration: number }[];
}

export interface LongFrameSource {
  readonly source: string;
  readonly count: number;
  readonly durationMs: number;
}

export interface LongFrameSummary {
  /** Whether LoAF is supported; when false, numbers come from rAF gaps without attribution. */
  readonly supported: boolean;
  readonly count: number;
  readonly totalMs: number;
  readonly blockingMs: number;
  readonly top: readonly LongFrameSource[];
}

export interface LongFrames {
  readonly supported: boolean;
  /** Record a LoAF entry (`toJSON()` output); invalid shapes are ignored. */
  record(entry: unknown): void;
  summary(limit?: number): LongFrameSummary;
  reset(): void;
}

function sourceOf({ invoker, sourceURL, sourceFunctionName }: z.infer<typeof scriptSchema>) {
  const file = sourceURL ? sourceURL.split(/[?#]/)[0]?.split("/").pop() : "";
  const where = sourceFunctionName || file ? `${sourceFunctionName ?? ""}@${file ?? ""}` : "";
  return [invoker, where].filter(Boolean).join(" ") || UNATTRIBUTED;
}

export function createLongFrames({
  supported,
  capacity = 500,
}: {
  supported: boolean;
  capacity?: number;
}): LongFrames {
  let frames: LongFrame[] = [];
  return {
    supported,
    record(entry) {
      const parsed = entrySchema.safeParse(entry);
      if (!parsed.success) return;
      const { startTime, duration, blockingDuration = 0, scripts = [] } = parsed.data;
      frames.push({
        startTime,
        duration,
        blockingDuration,
        scripts: scripts.length
          ? scripts.map((script) => ({ source: sourceOf(script), duration: script.duration }))
          : [{ source: UNATTRIBUTED, duration }],
      });
      if (frames.length > capacity) frames = frames.slice(-capacity);
    },
    summary(limit = 5) {
      const sources = new Map<string, { count: number; durationMs: number }>();
      for (const frame of frames) {
        for (const { source, duration } of frame.scripts) {
          const current = sources.get(source) ?? { count: 0, durationMs: 0 };
          current.count += 1;
          current.durationMs += duration;
          sources.set(source, current);
        }
      }
      return {
        supported,
        count: frames.length,
        totalMs: frames.reduce((sum, { duration }) => sum + duration, 0),
        blockingMs: frames.reduce((sum, { blockingDuration }) => sum + blockingDuration, 0),
        top: [...sources]
          .map(([source, { count, durationMs }]) => ({ source, count, durationMs }))
          .sort((left, right) => right.durationMs - left.durationMs)
          .slice(0, limit),
      };
    },
    reset() {
      frames = [];
    },
  };
}

export function supportsLongAnimationFrames() {
  return (
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
  );
}

/** Starts collecting long frames and returns a stop function. */
export function observeLongFrames(frames: LongFrames): () => void {
  if (frames.supported) {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) frames.record(entry.toJSON());
    });
    observer.observe({ type: "long-animation-frame", buffered: true });
    return () => observer.disconnect();
  }
  // Fallback: measure per-frame gaps while in the foreground. Background tabs pause rAF and are skipped.
  let last = 0;
  let handle = requestAnimationFrame(function tick(now) {
    if (last && document.visibilityState === "visible" && now - last > LONG_FRAME_MS)
      frames.record({ startTime: last, duration: now - last });
    last = document.visibilityState === "visible" ? now : 0;
    handle = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(handle);
}

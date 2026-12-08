// Frame detection: find the moment a glyph appears from the pre/post-keypress frame change sequence.
// Each frame's changedPixels is the count of pixels changed in the ROI relative to the pre-key baseline (computed by the capturer).

export type CapturedFrame = {
  // Frame presentation timestamp in ns, same clock as keyDownAt (derived from mach absolute time)
  at: number;
  changedPixels: number;
};

export type KeySample = {
  keyDownAt: number;
  frames: readonly CapturedFrame[];
};

export type DetectOptions = {
  // Changes below this pixel count are treated as noise (antialiasing jitter, compositor color variance)
  minChangedPixels: number;
  timeoutMs: number;
};

export type Detection =
  | { kind: "hit"; latencyMs: number }
  | { kind: "miss" }
  // Screen already diverged from baseline before keyDown, cannot attribute to this keypress
  | { kind: "unstable" };

const NS_PER_MS = 1_000_000;

export function detectGlyph(sample: KeySample, options: DetectOptions): Detection {
  for (const frame of sample.frames) {
    if (frame.at < sample.keyDownAt) {
      if (frame.changedPixels >= options.minChangedPixels) return { kind: "unstable" };
      continue;
    }
    const latencyMs = (frame.at - sample.keyDownAt) / NS_PER_MS;
    if (latencyMs > options.timeoutMs) break;
    if (frame.changedPixels >= options.minChangedPixels) return { kind: "hit", latencyMs };
  }
  return { kind: "miss" };
}

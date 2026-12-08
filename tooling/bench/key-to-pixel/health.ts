// Real-time sample health check: fail fast on early post-warmup samples and inter-sample intervals to avoid wasting minutes on misconfigured ROIs or animation noise.
import { detectGlyph, type Detection, type DetectOptions, type KeySample } from "./detect.ts";

export type IndexedSample = KeySample & {
  index: number;
};

export type HealthMonitorOptions = {
  earlyWindow?: number;
  maxEarlyBad?: number;
  maxIntervalMs?: number;
  maxConsecutiveSlow?: number;
};

export type SampleHealthMonitor = {
  push: (sample: IndexedSample) => string | null;
};

const NS_PER_MS = 1_000_000;
const DEFAULT_EARLY_WINDOW = 5;
const DEFAULT_MAX_EARLY_BAD = 3;
const DEFAULT_MAX_INTERVAL_MS = 2500;
const DEFAULT_MAX_CONSECUTIVE_SLOW = 2;

const ROI_HINT =
  "排查建议：检查 --roi / --title-inset 是否裁掉了 shell 提示符首行，或框进了光标闪烁、状态栏时钟等持续重绘区域，并确认目标窗口已停在英文输入法下的干净 shell 提示符。";

export function formatSampleSummary(sample: IndexedSample, detection: Detection): string {
  const maxChanged = sample.frames.reduce((max, frame) => Math.max(max, frame.changedPixels), 0);
  const firstAfter = sample.frames.find((frame) => frame.at >= sample.keyDownAt);
  const firstAfterNote = firstAfter
    ? `首帧 +${((firstAfter.at - sample.keyDownAt) / NS_PER_MS).toFixed(1)}ms(${firstAfter.changedPixels}px)`
    : "按键后无帧";
  const verdict =
    detection.kind === "hit" ? `hit(${detection.latencyMs.toFixed(1)}ms)` : detection.kind;
  return `  - #${sample.index}: ${verdict}，共 ${sample.frames.length} 帧，maxChanged=${maxChanged}px，${firstAfterNote}`;
}

export function createSampleHealthMonitor(
  detect: DetectOptions,
  options: HealthMonitorOptions = {},
): SampleHealthMonitor {
  const earlyWindow = options.earlyWindow ?? DEFAULT_EARLY_WINDOW;
  const maxEarlyBad = options.maxEarlyBad ?? DEFAULT_MAX_EARLY_BAD;
  const maxIntervalMs = options.maxIntervalMs ?? DEFAULT_MAX_INTERVAL_MS;
  const maxConsecutiveSlow = options.maxConsecutiveSlow ?? DEFAULT_MAX_CONSECUTIVE_SLOW;

  let count = 0;
  let earlyMiss = 0;
  let earlyUnstable = 0;
  let prevKeyDownAt: number | null = null;
  let consecutiveSlow = 0;
  const firstTwoSummaries: string[] = [];

  function formatFailure(headline: string): string {
    return [headline, "前 2 个样本帧摘要：", ...firstTwoSummaries, ROI_HINT].join("\n");
  }

  return {
    push(sample: IndexedSample): string | null {
      count += 1;
      const detection = detectGlyph(sample, detect);
      if (firstTwoSummaries.length < 2) {
        firstTwoSummaries.push(formatSampleSummary(sample, detection));
      }

      if (count <= earlyWindow) {
        if (detection.kind === "miss") earlyMiss += 1;
        else if (detection.kind === "unstable") earlyUnstable += 1;
        const bad = earlyMiss + earlyUnstable;
        if (bad >= maxEarlyBad) {
          return formatFailure(
            `采样早停：前 ${count} 个样本中已有 ${bad} 次异常（miss=${earlyMiss}, unstable=${earlyUnstable}）`,
          );
        }
      }

      if (prevKeyDownAt !== null) {
        const intervalMs = (sample.keyDownAt - prevKeyDownAt) / NS_PER_MS;
        if (intervalMs > maxIntervalMs) {
          consecutiveSlow += 1;
          if (consecutiveSlow >= maxConsecutiveSlow) {
            return formatFailure(
              `采样早停：连续 ${consecutiveSlow} 次样本间隔超过 ${maxIntervalMs} ms（最近 ${Math.round(intervalMs)} ms），疑似 waitQuiet 超时`,
            );
          }
        } else {
          consecutiveSlow = 0;
        }
      }
      prevKeyDownAt = sample.keyDownAt;

      return null;
    },
  };
}

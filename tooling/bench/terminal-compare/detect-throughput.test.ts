import { describe, expect, it } from "vitest";

import {
  detectThroughputRun,
  summarizeThroughputRuns,
  type ThroughputDetectOptions,
} from "./detect-throughput.ts";

const MS = 1_000_000;
const options: ThroughputDetectOptions = {
  minMarkerPixels: 1500,
  timeoutMs: 60_000,
};

describe("detectThroughputRun", () => {
  it("取命令开始后第一帧结束色标超过阈值的时刻计算墙钟时间", () => {
    const sample = {
      startedAtNs: 1_000 * MS,
      frames: [
        { at: 1_500 * MS, markerPixels: 0, changedPixels: 50_000 },
        { at: 2_350 * MS, markerPixels: 120, changedPixels: 42_000 },
        { at: 2_820 * MS, markerPixels: 4800, changedPixels: 31_000 },
        { at: 2_836 * MS, markerPixels: 4800, changedPixels: 0 },
      ],
    };
    expect(detectThroughputRun(sample, options)).toEqual({
      kind: "done",
      durationMs: 1820,
      markerAtNs: 2_820 * MS,
      framesCaptured: 4,
    });
  });

  it("开始前屏幕上已存在结束色标时判为脏基线作废", () => {
    const sample = {
      startedAtNs: 1_000 * MS,
      frames: [
        { at: 980 * MS, markerPixels: 4800, changedPixels: 0 },
        { at: 2_000 * MS, markerPixels: 4800, changedPixels: 0 },
      ],
    };
    expect(detectThroughputRun(sample, options)).toEqual({ kind: "dirty_baseline" });
  });

  it("超时窗口内未出现结束色标时判为超时", () => {
    const sample = {
      startedAtNs: 1_000 * MS,
      frames: [
        { at: 30_000 * MS, markerPixels: 50, changedPixels: 12_000 },
        { at: 62_000 * MS, markerPixels: 4800, changedPixels: 12_000 },
      ],
    };
    expect(detectThroughputRun(sample, options)).toEqual({ kind: "timeout" });
  });
});

describe("summarizeThroughputRuns", () => {
  it("按 5 次有效样本取中位数（奇数取正中）、最小值、最大值与均值", () => {
    const summary = summarizeThroughputRuns([1820, 1790, 1910, 1805, 1850], 50 * 1024 * 1024);
    expect(summary.n).toBe(5);
    expect(summary.medianMs).toBe(1820);
    expect(summary.minMs).toBe(1790);
    expect(summary.maxMs).toBe(1910);
    expect(summary.meanMs).toBeCloseTo(1835, 5);
    // 50 MiB / 1.82 s ≈ 27.47 MiB/s
    expect(summary.medianMiBPerSec).toBeCloseTo(50 / 1.82, 2);
  });

  it("偶数个样本取中间两项均值作为中位数", () => {
    const summary = summarizeThroughputRuns([1000, 1200, 1400, 2000], 10 * 1024 * 1024);
    expect(summary.medianMs).toBe(1300);
    expect(summary.medianMiBPerSec).toBeCloseTo(10 / 1.3, 2);
  });

  it("空样本数组抛出错误", () => {
    expect(() => summarizeThroughputRuns([], 1024)).toThrow("没有有效吞吐样本");
  });
});

import { describe, expect, test } from "vitest";

import type { DetectOptions } from "./detect.ts";
import { createSampleHealthMonitor, formatSampleSummary, type IndexedSample } from "./health.ts";

const DETECT: DetectOptions = { minChangedPixels: 20, timeoutMs: 500 };
const MS = 1_000_000;

function hitSample(index: number, atMs: number, latencyMs = 12, pixels = 64): IndexedSample {
  const keyDownAt = atMs * MS;
  return {
    index,
    keyDownAt,
    frames: [{ at: keyDownAt + latencyMs * MS, changedPixels: pixels }],
  };
}

function missSample(index: number, atMs: number, maxPixels = 4): IndexedSample {
  const keyDownAt = atMs * MS;
  return {
    index,
    keyDownAt,
    frames: [{ at: keyDownAt + 20 * MS, changedPixels: maxPixels }],
  };
}

function unstableSample(index: number, atMs: number): IndexedSample {
  const keyDownAt = atMs * MS;
  return {
    index,
    keyDownAt,
    frames: [{ at: keyDownAt - 5 * MS, changedPixels: 80 }],
  };
}

describe("formatSampleSummary", () => {
  test("输出样本编号、检测结果、帧数和最大像素变化", () => {
    const line = formatSampleSummary(missSample(0, 1000, 7), { kind: "miss" });
    expect(line).toContain("#0");
    expect(line).toContain("miss");
    expect(line).toContain("maxChanged=7");
  });
});

describe("createSampleHealthMonitor", () => {
  test("正常命中且间隔合理的样本不触发早停", () => {
    const monitor = createSampleHealthMonitor(DETECT);
    for (let i = 0; i < 10; i++) {
      expect(monitor.push(hitSample(i, 1000 + i * 900))).toBeNull();
    }
  });

  test("前 5 个样本中 miss + unstable 达到 3 次时立即早停并打印前 2 样本摘要与 ROI 提示", () => {
    const monitor = createSampleHealthMonitor(DETECT);
    expect(monitor.push(missSample(0, 1000, 3))).toBeNull();
    expect(monitor.push(hitSample(1, 1900))).toBeNull();
    expect(monitor.push(unstableSample(2, 2800))).toBeNull();
    const error = monitor.push(missSample(3, 3700, 0));
    expect(error).not.toBeNull();
    expect(error).toContain("miss=2");
    expect(error).toContain("unstable=1");
    expect(error).toContain("#0");
    expect(error).toContain("#1");
    expect(error).toContain("--roi");
  });

  test("前 5 个样本只坏 2 次随后恢复健康时不早停", () => {
    const monitor = createSampleHealthMonitor(DETECT);
    expect(monitor.push(missSample(0, 1000))).toBeNull();
    expect(monitor.push(unstableSample(1, 1900))).toBeNull();
    for (let i = 2; i < 8; i++) {
      expect(monitor.push(hitSample(i, 1000 + i * 900))).toBeNull();
    }
  });

  test("连续 2 次样本间隔超过 2500ms（waitQuiet 超时信号）时立即早停", () => {
    const monitor = createSampleHealthMonitor(DETECT);
    expect(monitor.push(hitSample(0, 1000))).toBeNull();
    expect(monitor.push(hitSample(1, 4200))).toBeNull();
    const error = monitor.push(hitSample(2, 7400));
    expect(error).not.toBeNull();
    expect(error).toContain("2500 ms");
    expect(error).toContain("waitQuiet");
    expect(error).toContain("#0");
    expect(error).toContain("#1");
    expect(error).toContain("--roi");
  });

  test("单次偶发慢间隔后恢复正常时不早停", () => {
    const monitor = createSampleHealthMonitor(DETECT);
    expect(monitor.push(hitSample(0, 1000))).toBeNull();
    expect(monitor.push(hitSample(1, 4200))).toBeNull();
    expect(monitor.push(hitSample(2, 5100))).toBeNull();
    expect(monitor.push(hitSample(3, 8300))).toBeNull();
  });
});

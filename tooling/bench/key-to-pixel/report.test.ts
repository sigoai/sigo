import { describe, expect, it } from "vitest";

import { renderReport } from "./report.ts";
import type { RunFile } from "./run-file.ts";

const MS = 1_000_000;

function runOf(terminal: string, refreshHz: number, latenciesMs: readonly number[]): RunFile {
  return {
    meta: {
      terminal,
      appVersion: "1.0.0",
      refreshHz,
      display: "Built-in Liquid Retina XDR Display",
      window: { width: 1200, height: 800 },
      font: "Menlo 14",
      command: `node tooling/bench/key-to-pixel/cli.ts run --terminal ${terminal}`,
      startedAt: "2026-11-29T00:00:00.000Z",
    },
    samples: latenciesMs.map((latencyMs, index) => ({
      index,
      keyDownAt: 1_000 * MS,
      frames: [{ at: (1_000 + latencyMs) * MS, changedPixels: 200 }],
    })),
  };
}

const env = { machine: "Mac14,10", os: "macOS 26.7.3 (25G342)", sigoCommit: "abc1234" };
const detect = { minChangedPixels: 20, timeoutMs: 500 };

describe("renderReport", () => {
  it("每个终端按刷新率分列 p50/p95/p99", () => {
    const latencies = Array.from({ length: 100 }, (_, i) => i + 1);
    const report = renderReport([runOf("ghostty", 120, latencies)], env, detect);
    expect(report).toContain("| ghostty | 1.0.0 | 120 Hz | 100 | 0 | 0 | 50.0 | 95.0 | 99.0 |");
  });

  it("附环境与每轮复跑命令", () => {
    const report = renderReport([runOf("vscode", 60, [10, 20])], env, detect);
    expect(report).toContain("Mac14,10");
    expect(report).toContain("macOS 26.7.3 (25G342)");
    expect(report).toContain("abc1234");
    expect(report).toContain("node tooling/bench/key-to-pixel/cli.ts run --terminal vscode");
    expect(report).toContain("Menlo 14");
    expect(report).toContain("1200×800");
  });

  it("有效样本不足 100 的轮次单独警示", () => {
    const report = renderReport([runOf("herdr", 60, [10, 20])], env, detect);
    expect(report).toContain("注意：herdr @ 60 Hz 只有 2 个有效样本，不足 100");
  });

  it("慢动作抽查与自动工具中位数相差 1 帧以内判为一致", () => {
    // Tool p50 = 50 ms; at 240 fps, 12 frames = 50 ms and 14 frames ~= 58.3 ms, so median 12 frames = 50 ms.
    const latencies = Array.from({ length: 100 }, (_, i) => i + 1);
    const calibration = {
      terminal: "ghostty",
      refreshHz: 120,
      fps: 240,
      presses: [
        { keyFrame: 100, glyphFrame: 112 },
        { keyFrame: 300, glyphFrame: 312 },
        { keyFrame: 500, glyphFrame: 514 },
      ],
    };
    const report = renderReport([runOf("ghostty", 120, latencies)], env, detect, [calibration]);
    expect(report).toContain("| ghostty | 120 Hz | 3 | 50.0 | 50.0 | 0.0 | 8.3 | 一致 |");
  });

  it("差距超过 1 帧时标为超差，并提示写明偏差来源", () => {
    const latencies = Array.from({ length: 100 }, (_, i) => i + 1);
    // Median 20 frames / 240 fps ~= 83.3 ms, 33.3 ms higher than tool p50 and exceeding the 16.7 ms budget at 60 Hz.
    const calibration = {
      terminal: "ghostty",
      refreshHz: 60,
      fps: 240,
      presses: [{ keyFrame: 0, glyphFrame: 20 }],
    };
    const report = renderReport([runOf("ghostty", 60, latencies)], env, detect, [calibration]);
    expect(report).toContain("| ghostty | 60 Hz | 1 | 83.3 | 50.0 | 33.3 | 16.7 | 超差 |");
    expect(report).toContain("超差项须在下方写明偏差来源");
  });
});

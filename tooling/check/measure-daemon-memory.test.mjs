import { describe, expect, test } from "vitest";

import {
  evaluateRustMemoryBudgets,
  formatRustMemoryBenchmarkMarkdown,
  RUST_MEMORY_BUDGETS,
  summarizeSustainedRounds,
} from "./measure-daemon-memory.mjs";

describe("Rust Host daemon memory budget evaluation (ADR-0072)", () => {
  test("passes when idle, per-terminal, and peak measurements stay within ADR-0072 budgets", () => {
    const result = evaluateRustMemoryBudgets({
      idlePrimaryMiB: 6.4,
      perIdleTerminalKiB: 92.5,
      perSustainedTerminalKiB: 318.2,
      peakPrimaryMiB: 14.8,
    });
    expect(result.passed).toBe(true);
    expect(result.checks).toHaveLength(4);
    expect(result.checks.every((check) => check.passed)).toBe(true);
  });

  test("fails specifically on each breached ADR-0072 budget", () => {
    const idleBreach = evaluateRustMemoryBudgets({
      idlePrimaryMiB: RUST_MEMORY_BUDGETS.idleMiB + 0.1,
      perIdleTerminalKiB: 100,
      perSustainedTerminalKiB: 300,
      peakPrimaryMiB: 25,
    });
    expect(idleBreach.passed).toBe(false);
    expect(idleBreach.checks.find((c) => c.id === "idle")?.passed).toBe(false);

    const terminalBreach = evaluateRustMemoryBudgets({
      idlePrimaryMiB: 8,
      perIdleTerminalKiB: RUST_MEMORY_BUDGETS.perIdleTerminalKiB + 5,
      perSustainedTerminalKiB: RUST_MEMORY_BUDGETS.perSustainedTerminalKiB + 10,
      peakPrimaryMiB: RUST_MEMORY_BUDGETS.peakMiB + 2,
    });
    expect(terminalBreach.passed).toBe(false);
    expect(terminalBreach.checks.find((c) => c.id === "per_idle_terminal")?.passed).toBe(false);
    expect(terminalBreach.checks.find((c) => c.id === "per_sustained_terminal")?.passed).toBe(
      false,
    );
    expect(terminalBreach.checks.find((c) => c.id === "peak")?.passed).toBe(false);
  });

  const round = (perTerminalKiB, peakMiB) => ({
    perTerminalKiB,
    loadedPrimaryMiB: 18,
    loadedRssMiB: 18,
    peakPrimaryMiB: peakMiB,
    peakRssMiB: peakMiB,
  });

  test("gates the median sustained round but the worst peak", () => {
    const summary = summarizeSustainedRounds([round(697, 19), round(474, 61), round(525, 18)]);
    expect(summary.perTerminalKiB).toBe(525);
    expect(summary.peakPrimaryMiB).toBe(61);
    expect(summary.roundsPerTerminalKiB).toEqual([697, 474, 525]);
  });

  test("still reports a breach when most rounds exceed the budget", () => {
    const summary = summarizeSustainedRounds([round(650, 19), round(500, 19), round(660, 19)]);
    expect(summary.perTerminalKiB).toBeGreaterThan(RUST_MEMORY_BUDGETS.perSustainedTerminalKiB);
  });

  test("rejects an even number of rounds, which has no middle round", () => {
    expect(() => summarizeSustainedRounds([])).toThrow("odd number");
    expect(() => summarizeSustainedRounds([round(1, 1), round(2, 2)])).toThrow("odd number");
  });

  test("renders Markdown report with macOS physical footprint or Linux PSS label", () => {
    const md = formatRustMemoryBenchmarkMarkdown({
      generatedAt: "2026-12-15T00:00:00.000Z",
      platform: "darwin",
      arch: "arm64",
      primaryMetric: "macos_physical_footprint",
      binaryPath: "target/release/sigo",
      executableBytes: 4_200_000,
      appVersion: "0.0.0",
      hcVersion: "hc 0.1.23",
      idle: {
        processes: 1,
        primaryMiB: 5.2,
        rssMiB: 11.4,
      },
      attachedIdle: {
        terminalCount: 8,
        primaryMiB: 6.0,
        rssMiB: 12.1,
        perTerminalKiB: 102.4,
      },
      sustainedOutput: {
        terminalCount: 4,
        floodRateBytesPerSec: 131_072,
        loadedPrimaryMiB: 7.4,
        loadedRssMiB: 13.5,
        peakPrimaryMiB: 8.1,
        peakRssMiB: 14.2,
        perTerminalKiB: 320.0,
        roundsPerTerminalKiB: [310.0, 320.0, 700.0],
      },
      evaluation: evaluateRustMemoryBudgets({
        idlePrimaryMiB: 5.2,
        perIdleTerminalKiB: 102.4,
        perSustainedTerminalKiB: 320.0,
        peakPrimaryMiB: 8.1,
      }),
    });

    expect(md).toContain("macOS physical footprint");
    expect(md).toContain("<= 20 MiB");
    expect(md).toContain("<= 400 KiB");
    expect(md).toContain("<= 640 KiB");
    expect(md).toContain("<= 60 MiB");
    expect(md).toContain("PASS");
    expect(md).toContain("median of 3 rounds (KiB/term): 310.0, 320.0, 700.0");
  });
});

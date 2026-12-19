import { describe, expect, it } from "vitest";

import {
  computeCpuBreakdown,
  evaluateQuietGate,
  mergeQuietMetadata,
  parseLoadAvgOutput,
  parsePsProcessTable,
  summarizeQuietSamples,
} from "./quiet-guard.ts";

describe("quiet-guard", () => {
  it("parses macOS sysctl vm.loadavg output", () => {
    expect(parseLoadAvgOutput("{ 2.41 2.85 3.10 }\n")).toBeCloseTo(2.41, 2);
    expect(parseLoadAvgOutput("3.99 4.10 4.20")).toBeCloseTo(3.99, 2);
    expect(() => parseLoadAvgOutput("not-a-load")).toThrow(/Unable to parse/);
  });

  it("attributes own process trees and external CPU accurately", () => {
    const raw = [
      "100   1  18.5  90000 /Applications/Sigo.app/Contents/MacOS/Sigo",
      "101 100   4.2  12000 /Applications/Sigo.app/Contents/Helpers/Helper",
      "200   1   6.0  24000 /repo/target/release/sigo",
      "300   1 110.0  45000 /opt/homebrew/bin/herdr-core",
      "301 300  85.0   8000 /bin/zsh",
      "302 301  40.0   5000 /usr/bin/python3",
      "400   1  12.3  50000 /System/Library/Frameworks/WindowServer",
      "500   1  55.0 120000 /usr/bin/cargo",
    ].join("\n");

    const rows = parsePsProcessTable(raw);
    expect(rows).toHaveLength(8);

    const split = computeCpuBreakdown(rows, {
      appPids: [100],
      daemonPids: [200],
      corePids: [300],
    });
    expect(split.appCpuPct).toBeCloseTo(22.7, 1);
    expect(split.daemonCpuPct).toBeCloseTo(6.0, 1);
    expect(split.coreCpuPct).toBeCloseTo(110.0, 1);
    expect(split.ptyChildrenCpuPct).toBeCloseTo(125.0, 1);
    expect(split.ownCpuPct).toBeCloseTo(263.7, 1);
    expect(split.windowServerCpuPct).toBeCloseTo(12.3, 1);
    expect(split.externalCpuPct).toBeCloseTo(67.3, 1);
  });

  it("enforces ADR-0087 strict and flood-aware quiet-machine rules", () => {
    const baseQuiet = {
      loadBefore: 3.2,
      loadDuringMean: 3.1,
      loadDuringMax: 3.9,
      loadAfter: 2.9,
      sampleCount: 10,
      externalCpuMean: 95.0,
      externalCpuMax: 180.0,
      ownCpuMean: 120.0,
      ownCpuMax: 150.0,
      ruleMode: "strict" as const,
    };
    expect(evaluateQuietGate(baseQuiet).valid).toBe(true);

    // Fails when load_before exceeds 4.0 regardless of mode.
    const noisyBefore = evaluateQuietGate({
      ...baseQuiet,
      loadBefore: 4.05,
      ruleMode: "flood-aware",
    });
    expect(noisyBefore.valid).toBe(false);
    expect(noisyBefore.violations[0]).toMatch(/load_before/);

    // High load_during fails strict mode, passes flood-aware if external CPU <= 400%.
    const highLoadLowExt = { ...baseQuiet, loadDuringMax: 9.5, externalCpuMax: 253.4 };
    expect(evaluateQuietGate({ ...highLoadLowExt, ruleMode: "strict" }).valid).toBe(false);
    expect(evaluateQuietGate({ ...highLoadLowExt, ruleMode: "flood-aware" }).valid).toBe(true);

    // High load_during AND high external CPU (> 400%) fails even flood-aware mode.
    const highLoadHighExt = {
      ...baseQuiet,
      loadDuringMax: 9.5,
      externalCpuMax: 435.1,
      ruleMode: "flood-aware" as const,
    };
    const res = evaluateQuietGate(highLoadHighExt);
    expect(res.valid).toBe(false);
    expect(res.violations[0]).toMatch(/external_cpu/);
  });

  it("summarizes ticks and merges multiple child quiet metadata records", () => {
    const summary = summarizeQuietSamples({
      loadBefore: 2.5,
      loadAfter: 3.0,
      ruleMode: "flood-aware",
      ticks: [
        {
          atMs: 0,
          load1: 3.1,
          cpu: {
            ownCpuPct: 100,
            externalCpuPct: 80,
            appCpuPct: 40,
            daemonCpuPct: 10,
            coreCpuPct: 30,
            ptyChildrenCpuPct: 20,
            windowServerCpuPct: 5,
          },
        },
        {
          atMs: 1000,
          load1: 4.5,
          cpu: {
            ownCpuPct: 140,
            externalCpuPct: 120,
            appCpuPct: 50,
            daemonCpuPct: 12,
            coreCpuPct: 48,
            ptyChildrenCpuPct: 30,
            windowServerCpuPct: 7,
          },
        },
      ],
    });
    expect(summary.valid).toBe(true);
    expect(summary.loadDuringMax).toBe(4.5);
    expect(summary.externalCpuMax).toBe(120);
    expect(summary.cpuBreakdown?.coreMean).toBe(39);

    const merged = mergeQuietMetadata(
      [
        summary,
        {
          ...summary,
          loadBefore: 4.6,
          valid: false,
          violations: ["load_before 4.60 exceeded threshold 4.00"],
        },
      ],
      "flood-aware",
    );
    expect(merged.valid).toBe(false);
    expect(merged.loadBefore).toBe(4.6);
    expect(merged.violations).toHaveLength(1);
  });
});

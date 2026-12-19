import { describe, expect, it } from "vitest";

import { renderSuiteReportMarkdown } from "./report.ts";
import type { QuietMetadata, SuiteReport } from "./types.ts";

const QUIET: QuietMetadata = {
  loadBefore: 2.64,
  loadDuringMean: 3.12,
  loadDuringMax: 3.85,
  loadAfter: 2.71,
  sampleCount: 20,
  externalCpuMean: 85,
  externalCpuMax: 140,
  ownCpuMean: 52,
  ownCpuMax: 80,
  ruleMode: "strict",
  valid: true,
  violations: [],
};

describe("report generator", () => {
  it("renders a structured Markdown report with quiet-machine load metadata for every gate", () => {
    const report: SuiteReport = {
      schemaVersion: 1,
      overallVerdict: "pass",
      host: {
        machine: "Mac14,6",
        chip: "Apple M2 Max",
        os: "macOS 27.2.1 (26C56)",
        hcVersion: "hc 0.12.0",
        sigoCommit: "abc1234",
        appBundle: "apps/desktop/.nsh/out/automation/Sigo.app",
        appMode: "automation",
        displays: [
          {
            name: "Built-in Retina Display",
            refreshHz: 120,
            scaleFactor: 2,
            width: 1728,
            height: 1117,
          },
        ],
        startedAt: "2026-12-19T02:00:00.000Z",
        finishedAt: "2026-12-19T02:15:00.000Z",
      },
      gates: [
        {
          gate: "gate1",
          verdict: "pass",
          reasons: [],
          quiet: QUIET,
          runs: [
            {
              target: "nsh-immediate",
              refreshHz: 120,
              samplesRequested: 200,
              dp088Mode: true,
              latency: {
                n: 200,
                misses: 0,
                unstable: 0,
                minMs: 8.1,
                meanMs: 14.2,
                p50Ms: 13.6,
                p95Ms: 25.4,
                p99Ms: 36.1,
                maxMs: 42.0,
              },
              quiet: QUIET,
              rawFile: "gate1/nsh-immediate-120hz-dp088.json",
            },
          ],
        },
        {
          gate: "gate9",
          verdict: "pass",
          reasons: [],
          quiet: QUIET,
          nshSteady: {
            runtime: "nsh",
            durationSec: 30,
            appCpuTimeDeltaSec: 3.1,
            appCpuPercentMean: 10.3,
            appCpuPercentPeak: 17.5,
            daemonCpuTimeDeltaSec: 0.9,
            coreCpuTimeDeltaSec: 1.4,
            processCount: 1,
            quiet: QUIET,
          },
          electronSteady: {
            runtime: "electron",
            durationSec: 30,
            appCpuTimeDeltaSec: 11.8,
            appCpuPercentMean: 39.3,
            appCpuPercentPeak: 55.2,
            daemonCpuTimeDeltaSec: 1.0,
            coreCpuTimeDeltaSec: 1.5,
            processCount: 4,
            quiet: QUIET,
          },
        },
      ],
    };

    const md = renderSuiteReportMarkdown(report);
    expect(md).toContain("Overall verdict: **PASS**");
    expect(md).toContain("DP-088 (200)");
    expect(md).toContain("2.64 -> 3.12/3.85 -> 2.71 (ext 85%/140%, quiet)");
    expect(md).toContain("Gate 9: Shell Stalls & 12-Agent Steady-State CPU vs Electron");
    expect(md).toContain("**3.10**");
    expect(md).toContain("**11.80**");
  });
});

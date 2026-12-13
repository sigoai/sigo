import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  aggregateTreeMemory,
  buildRunSchedule,
  collectProcessTree,
  computeLatencyStats,
  computeNumericStats,
  formatBenchmarkReportMarkdown,
  hostDaemonBenchmarkReportSchema,
  parseBenchmarkConfig,
  parsePsSnapshot,
  parseSmapsRollup,
  parseVmmapSummary,
  summarizeBenchmarkRuns,
  type HostDaemonBenchmarkReport,
  type HostDaemonBenchmarkRun,
} from "./host-daemon-memory-metrics.ts";

describe("parsePsSnapshot and collectProcessTree", () => {
  it("parses ps rows and collects a multi-level Host daemon process tree", () => {
    const psOutput = [
      "  100     1  12340 launchd",
      " 2000   100  48200 /path/to/sigo",
      " 2001  2000  32100 sigo",
      " 2002  2000  41000 sigo",
      " 2003  2000  52000 sigo",
      " 2004  2003  28400 sigo",
      " 3000   100  19000 unrelated",
      "",
      "bad line without numbers",
    ].join("\n");

    const snapshot = parsePsSnapshot(psOutput);
    expect(snapshot).toHaveLength(7);

    const tree = collectProcessTree(snapshot, 2000);
    expect(tree.map((entry) => entry.pid)).toEqual([2000, 2001, 2002, 2003, 2004]);
    expect(tree.reduce((sum, entry) => sum + entry.rssKiB, 0)).toBe(201_700);
  });

  it("handles a single-process tree and protects against cycles", () => {
    const snapshot = [
      { pid: 400, ppid: 400, rssKiB: 51_200, command: "sigo" },
      { pid: 401, ppid: 1, rssKiB: 10_000, command: "other" },
    ];
    const tree = collectProcessTree(snapshot, 400);
    expect(tree).toEqual([{ pid: 400, ppid: 400, rssKiB: 51_200, command: "sigo" }]);
    expect(collectProcessTree(snapshot, 9999)).toEqual([]);
  });
});

describe("parseVmmapSummary (macOS physical footprint)", () => {
  it("parses Physical footprint and peak footprint across B, K, M, G units", () => {
    const vmmapOutput = [
      "Process:         sigo [2000]",
      "Path:            /tmp/sigo",
      "Physical footprint:         54.2M",
      "Physical footprint (peak):  1.25G",
      "Idle exit:                  untracked",
    ].join("\n");

    const parsed = parseVmmapSummary(vmmapOutput);
    expect(parsed).toEqual({
      physicalBytes: Math.round(54.2 * 1024 * 1024),
      peakPhysicalBytes: Math.round(1.25 * 1024 * 1024 * 1024),
    });

    expect(parseVmmapSummary("Physical footprint: 8192K\n")?.physicalBytes).toBe(8192 * 1024);
    expect(parseVmmapSummary("Physical footprint: 512B\n")?.physicalBytes).toBe(512);
  });

  it("returns null when Physical footprint is missing or malformed", () => {
    expect(parseVmmapSummary("Process: sigo [2000]\nNo memory lines")).toBeNull();
    expect(parseVmmapSummary("Physical footprint: unknown")).toBeNull();
  });
});

describe("parseSmapsRollup (Linux PSS)", () => {
  it("parses Pss and Rss in kB from real /proc/<pid>/smaps_rollup format", () => {
    const smapsRollup = [
      "5598a4400000-7ffc24d9f000 ---p 00000000 00:00 0                          [rollup]",
      "Rss:              128512 kB",
      "Pss:               94208 kB",
      "Pss_Dirty:         71680 kB",
      "Pss_Anon:          71680 kB",
      "Pss_File:          22528 kB",
      "Pss_Shmem:             0 kB",
      "Shared_Clean:      42000 kB",
      "Shared_Dirty:          0 kB",
      "Private_Clean:      5000 kB",
      "Private_Dirty:     81512 kB",
    ].join("\n");

    expect(parseSmapsRollup(smapsRollup)).toEqual({
      pssBytes: 94_208 * 1024,
      rssBytes: 128_512 * 1024,
    });
  });

  it("returns null when Pss line is missing", () => {
    expect(parseSmapsRollup("Rss: 12000 kB\n")).toBeNull();
    expect(parseSmapsRollup("")).toBeNull();
  });
});

describe("computeLatencyStats (nearest-rank percentiles)", () => {
  it("computes nearest-rank p50, p95, min, max without mutating input", () => {
    const input = [12, 3, 20, 1, 8, 15, 2, 19, 10, 5, 17, 6, 11, 4, 14, 7, 18, 9, 16, 13];
    const snapshot = [...input];
    const stats = computeLatencyStats(input);

    // 20 sorted values 1..20:
    // ceil(0.50 * 20) = 10 -> value 10
    // ceil(0.95 * 20) = 19 -> value 19
    expect(input).toEqual(snapshot);
    expect(stats).toEqual({
      count: 20,
      minMs: 1,
      p50Ms: 10,
      p95Ms: 19,
      maxMs: 20,
      samplesMs: snapshot,
    });
  });

  it("returns null percentiles for empty sample lists and exact value for single sample", () => {
    expect(computeLatencyStats([])).toEqual({
      count: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      samplesMs: [],
    });

    expect(computeLatencyStats([4.25])).toEqual({
      count: 1,
      minMs: 4.25,
      p50Ms: 4.25,
      p95Ms: 4.25,
      maxMs: 4.25,
      samplesMs: [4.25],
    });

    expect(computeNumericStats([12.4, 8.2, 19.8])).toEqual({
      count: 3,
      min: 8.2,
      p50: 12.4,
      p95: 19.8,
      max: 19.8,
      samples: [12.4, 8.2, 19.8],
    });
  });
});

describe("aggregateTreeMemory", () => {
  it("aggregates whole-tree MiB and counts skipped transient PIDs", () => {
    const MiB = 1024 * 1024;
    const summary = aggregateTreeMemory("darwin", [
      { pid: 10, rssKiB: 100 * 1024, primaryBytes: 50 * MiB },
      { pid: 11, rssKiB: 50 * 1024, primaryBytes: 25 * MiB },
      { pid: 12, rssKiB: 10 * 1024, primaryBytes: null },
    ]);

    expect(summary).toEqual({
      processes: 3,
      sampledProcesses: 2,
      skippedProcesses: 1,
      primaryMetric: "macos_physical_footprint",
      primaryMiB: 75,
      rssMiB: 160,
    });
  });
});

describe("hostDaemonBenchmarkReportSchema and Markdown formatter", () => {
  const sampleMemory = {
    processes: 6,
    sampledProcesses: 6,
    skippedProcesses: 0,
    primaryMetric: "macos_physical_footprint" as const,
    primaryMiB: 248.5,
    rssMiB: 312.2,
  };

  const sampleRun: HostDaemonBenchmarkRun = {
    iteration: 0,
    build: "baseline",
    scenarios: {
      workbenchClosed: {
        idle: sampleMemory,
        sampleCount: 3,
      },
      backgroundConfiguredIdle: {
        botsCount: 1,
        routinesCount: 2,
        idle: { ...sampleMemory, primaryMiB: 256.1 },
        sampleCount: 3,
      },
      workspaceOutboxPending: {
        queuedMutations: 2,
        drainedWithoutWorkbench: true,
        drainElapsedMs: 420.5,
        beforeDrain: { ...sampleMemory, primaryMiB: 262.4 },
        afterDrain: { ...sampleMemory, primaryMiB: 258.0 },
        peakPrimaryMiB: 270.6,
        peakRssMiB: 330.1,
      },
      sustainedOutput: {
        terminalCount: 3,
        floodTerminalCount: 2,
        floodRateBytesPerSec: 128 * 1024,
        idleBeforeLoad: sampleMemory,
        loaded: { ...sampleMemory, primaryMiB: 274.3 },
        peakMemory: {
          primaryMetric: "macos_physical_footprint",
          primaryMiB: 281.0,
          rssMiB: 348.5,
          sampleCount: 18,
        },
        inputReceiptMs: {
          local: computeLatencyStats([1.2, 1.8, 2.4]),
          relay: computeLatencyStats([4.5, 5.1, 8.9]),
        },
      },
      ordinaryRestart: {
        scriptExplicitReattach: {
          local: computeLatencyStats([410, 445, 490]),
          relay: computeLatencyStats([510, 560, 620]),
          combined: computeLatencyStats([520, 575, 635]),
          probePidPreserved: true,
        },
        realClientAutoReconnect: {
          local: {
            attempts: 1,
            recoveredCount: 0,
            latencyMs: computeLatencyStats([]),
            outcomes: [
              {
                recovered: false,
                outcome: "auth_lost",
                elapsedMs: null,
                detail: "Local owner secret rotated across restart (HTTP 401/403).",
              },
            ],
            probePidPreserved: true,
          },
          relay: {
            attempts: 1,
            recoveredCount: 1,
            latencyMs: computeLatencyStats([3420.5]),
            outcomes: [
              {
                recovered: true,
                outcome: "recovered",
                elapsedMs: 3420.5,
                detail: "Relay page auto-reconnected and delivered fresh PTY input.",
              },
            ],
            probePidPreserved: true,
          },
        },
      },
    },
  };

  it("validates a complete benchmark report and renders readable Markdown", () => {
    const report: HostDaemonBenchmarkReport = {
      schemaVersion: 1,
      generatedAt: "2026-12-13T14:30:00.000Z",
      mode: "single_build",
      environment: {
        commitSha: "a52e840e",
        appVersion: "0.0.0",
        platform: "darwin",
        osRelease: "25.6.0",
        arch: "arm64",
        cpuModel: "Apple M2 Pro",
        memoryGiB: 32,
        nodeVersion: "v26.3.1",
        bunVersion: "1.4.5",
        hcVersion: "hc 0.1.23",
      },
      methodology: {
        memoryMetric: "macos_physical_footprint",
        memoryDefinition:
          "Whole Host daemon process tree summed via vmmap -summary Physical footprint on macOS (or /proc/<pid>/smaps_rollup PSS on Linux), plus ps RSS.",
        percentileMethod: "nearest_rank",
        inputReceiptDefinition: {
          startPoint: "monotonic clock right before sending input record on mounted terminal",
          endPoint:
            "event-driven receipt of matching accepted input_receipt record (no polling sleep)",
          transportPhases: [
            "carrier-connected",
            "handshake-complete",
            "first-snapshot:terminals",
            "live:terminals",
            "terminal-first-frame",
            "resumed",
          ],
        },
        restartRecoveryDefinitions: {
          real_client_auto_reconnect: {
            startPoint: "existing terminal records channel closes when Host daemon stops",
            endPoint:
              "already-open Workbench page clears transport reconnect banner, paints fresh PTY output, and delivers a new input byte to the original PTY without manual reload",
            targetP95Ms: 2000,
            enforcement: "record_only",
          },
          script_explicit_reattach: {
            startPoint: "existing terminal records channel closes when Host daemon stops",
            endPoint:
              "freshly opened local and Relay channels mount the original PTY, receive KEYS[ frame, and receive an accepted input_receipt",
            targetP95Ms: null,
            enforcement: "record_only",
          },
        },
      },
      builds: {
        baseline: {
          label: "baseline",
          binaryPath: "apps/cli/dist-bin/sigo",
          executableBytes: 117_000_000,
          appVersion: "0.0.0",
          bunVersion: "1.4.5",
          versionOutput: "0.0.0",
        },
      },
      runs: [sampleRun],
      summary: summarizeBenchmarkRuns([sampleRun]),
    };

    const parsed = hostDaemonBenchmarkReportSchema.parse(report);
    expect(parsed.summary.baseline?.workbenchClosed.primaryMiB.p50).toBe(248.5);
    expect(parsed.summary.baseline?.workspaceOutboxPending.peakPrimaryMiB.p50).toBe(270.6);
    expect(parsed.summary.baseline?.realClientAutoReconnect.local.recoveredCount).toBe(0);
    expect(parsed.summary.baseline?.realClientAutoReconnect.relay.recoveredCount).toBe(1);

    const markdown = formatBenchmarkReportMarkdown(parsed);
    expect(markdown).toContain("macOS physical footprint");
    expect(markdown).toContain("270.6 MiB");
    expect(markdown).toContain("Real client auto-reconnect");
    expect(markdown).toContain("Script explicit reattach");
    expect(markdown).toContain("record-only");
    expect(markdown).toContain("auth_lost");
    expect(markdown).toContain("3420.50 ms");
  });

  it("validates the committed macOS baseline JSON artifact against the report schema", () => {
    const raw = readFileSync(
      new URL(
        "../../docs/research/data/host-daemon-memory-baseline-darwin-arm64.json",
        import.meta.url,
      ),
      "utf8",
    );
    const parsed = hostDaemonBenchmarkReportSchema.parse(JSON.parse(raw));
    expect(parsed.builds.baseline.bunVersion).toBe("1.4.5");
    expect(parsed.summary.baseline?.workbenchClosed.primaryMiB.p50).toBe(309.5);
  });

  it("rejects reports missing required environment metadata", () => {
    const result = hostDaemonBenchmarkReportSchema.safeParse({
      schemaVersion: 1,
      mode: "single_build",
    });
    expect(result.success).toBe(false);
  });

  it("renders Linux PSS and A/B alternating baseline vs candidate summaries", () => {
    const linuxMem = aggregateTreeMemory("linux", [
      { pid: 500, rssKiB: 120 * 1024, primaryBytes: 96 * 1024 * 1024 },
    ]);
    expect(linuxMem.primaryMetric).toBe("linux_pss");
    expect(linuxMem.primaryMiB).toBe(96);

    const baselineRun: HostDaemonBenchmarkRun = {
      ...sampleRun,
      iteration: 0,
      build: "baseline",
      scenarios: {
        ...sampleRun.scenarios,
        workbenchClosed: { idle: linuxMem, sampleCount: 1 },
        backgroundConfiguredIdle: {
          botsCount: 1,
          routinesCount: 2,
          idle: linuxMem,
          sampleCount: 1,
        },
        workspaceOutboxPending: {
          ...sampleRun.scenarios.workspaceOutboxPending,
          beforeDrain: linuxMem,
          afterDrain: linuxMem,
        },
        sustainedOutput: {
          ...sampleRun.scenarios.sustainedOutput,
          idleBeforeLoad: linuxMem,
          loaded: linuxMem,
          peakMemory: { primaryMetric: "linux_pss", primaryMiB: 108, rssMiB: 140, sampleCount: 5 },
        },
      },
    };
    const candidateRun: HostDaemonBenchmarkRun = {
      ...baselineRun,
      iteration: 1,
      build: "candidate",
      scenarios: {
        ...baselineRun.scenarios,
        workbenchClosed: {
          idle: { ...linuxMem, processes: 1, sampledProcesses: 1, primaryMiB: 48 },
          sampleCount: 1,
        },
      },
    };
    const report: HostDaemonBenchmarkReport = {
      schemaVersion: 1,
      generatedAt: "2026-12-13T14:45:00.000Z",
      mode: "ab_alternating",
      environment: {
        commitSha: "a52e840e",
        appVersion: "0.0.0",
        platform: "linux",
        osRelease: "6.8.0",
        arch: "arm64",
        cpuModel: "Neoverse-N1",
        memoryGiB: 16,
        nodeVersion: "v26.3.1",
        bunVersion: "1.4.5",
        hcVersion: "hc 0.1.23",
      },
      methodology: {
        memoryMetric: "linux_pss",
        memoryDefinition:
          "Whole process tree summed from /proc/<pid>/smaps_rollup PSS plus ps RSS.",
        percentileMethod: "nearest_rank",
        inputReceiptDefinition: {
          startPoint: "before send",
          endPoint: "event-driven input_receipt",
          transportPhases: ["carrier-connected", "handshake-complete", "terminal-first-frame"],
        },
        restartRecoveryDefinitions: {
          real_client_auto_reconnect: {
            startPoint: "disconnect",
            endPoint: "auto-recovered PTY input",
            targetP95Ms: 2000,
            enforcement: "record_only",
          },
          script_explicit_reattach: {
            startPoint: "disconnect",
            endPoint: "explicit reattach KEYS[ + input_receipt",
            targetP95Ms: null,
            enforcement: "record_only",
          },
        },
      },
      builds: {
        baseline: {
          label: "baseline",
          binaryPath: "/tmp/sigo-base",
          executableBytes: 120_000_000,
          appVersion: "0.1.0",
          bunVersion: "1.4.4",
          versionOutput: "0.1.0",
        },
        candidate: {
          label: "candidate",
          binaryPath: "/tmp/sigo-cand",
          executableBytes: 118_000_000,
          appVersion: "0.2.0",
          bunVersion: "1.4.5",
          versionOutput: "0.2.0",
        },
      },
      runs: [baselineRun, candidateRun],
      summary: summarizeBenchmarkRuns([baselineRun, candidateRun]),
    };

    const parsed = hostDaemonBenchmarkReportSchema.parse(report);
    const md = formatBenchmarkReportMarkdown(parsed);
    expect(md).toContain("Linux PSS");
    expect(md).toContain("Build: `baseline`");
    expect(md).toContain("Build: `candidate`");
    expect(md).toContain("app `0.1.0`, Bun `1.4.4`");
    expect(md).toContain("app `0.2.0`, Bun `1.4.5`");
    expect(md).toContain("48.0 MiB");
  });
});

describe("parseBenchmarkConfig and buildRunSchedule", () => {
  it("produces a single-build schedule by default and alternating A/B schedule when candidate is set", () => {
    const single = parseBenchmarkConfig({}, "/default/sigo");
    expect(single).toEqual({
      mode: "single_build",
      baselineExecutable: "/default/sigo",
      iterations: 3,
      receiptSamples: 20,
      restartSamples: 3,
      runtimeIdleMs: 2_000,
      replicaIdleMs: 2_000,
      idleStableWindowMs: 1_200,
      idleSettleMaxMs: 12_000,
    });
    expect(buildRunSchedule(single)).toEqual(["baseline", "baseline", "baseline"]);

    const ab = parseBenchmarkConfig(
      {
        SIGO_BENCH_BASELINE: "/tmp/base",
        SIGO_BENCH_CANDIDATE: "/tmp/cand",
        SIGO_BENCH_ITERATIONS: "2",
        SIGO_BENCH_RECEIPT_SAMPLES: "10",
        SIGO_BENCH_RESTART_SAMPLES: "1",
        SIGO_BENCH_RUNTIME_IDLE_MS: "3000",
        SIGO_BENCH_REPLICA_IDLE_MS: "1500",
        SIGO_BENCH_IDLE_STABLE_WINDOW_MS: "900",
        SIGO_BENCH_IDLE_SETTLE_MAX_MS: "15000",
        SIGO_BENCH_REPORT_JSON: "/tmp/out.json",
        SIGO_BENCH_REPORT_MD: "/tmp/out.md",
      },
      "/default/sigo",
    );
    expect(ab).toEqual({
      mode: "ab_alternating",
      baselineExecutable: "/tmp/base",
      candidateExecutable: "/tmp/cand",
      iterations: 2,
      receiptSamples: 10,
      restartSamples: 1,
      runtimeIdleMs: 3_000,
      replicaIdleMs: 1_500,
      idleStableWindowMs: 900,
      idleSettleMaxMs: 15_000,
      reportJsonPath: "/tmp/out.json",
      reportMarkdownPath: "/tmp/out.md",
    });
    expect(buildRunSchedule(ab)).toEqual(["baseline", "candidate", "baseline", "candidate"]);
  });

  it("rejects non-positive iteration counts", () => {
    expect(() => parseBenchmarkConfig({ SIGO_BENCH_ITERATIONS: "0" }, "/default/sigo")).toThrow(
      /Too small|>0/i,
    );
  });
});

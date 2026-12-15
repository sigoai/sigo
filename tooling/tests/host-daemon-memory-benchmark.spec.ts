// Repeatable packaged Host daemon benchmark (SIGO-766, ADR-0067).
// Runs single-build baselines or alternating baseline-vs-candidate comparisons on one linked Computer,
// real isolated herdr-core PTYs, and a disposable Service + Relay.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  buildRunSchedule,
  formatBenchmarkReportMarkdown,
  hostDaemonBenchmarkReportSchema,
  parseBenchmarkConfig,
  primaryMetricForPlatform,
  summarizeBenchmarkRuns,
  type HostDaemonBenchmarkReport,
  type HostDaemonBenchmarkRun,
} from "../bench/host-daemon-memory-metrics.ts";
import {
  formatRustMemoryBenchmarkMarkdown,
  runRustDaemonMemoryBenchmark,
} from "../check/measure-daemon-memory.mjs";
import { cleanUp, startCore } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import {
  collectBuildMetadata,
  collectEnvironmentMetadata,
  detectBinaryRuntime,
  supportedPlatform,
  waitForProcessTreeSteadyIdle,
} from "./host-daemon-memory-benchmark-helpers.ts";
import {
  clearConfiguredBackground,
  ensureBenchmarkWorkspace,
  ensureConfiguredBackgroundIdle,
  runRealClientAutoReconnectScenario,
  runScriptExplicitReattachScenario,
  runSustainedOutputScenario,
  runWorkspaceOutboxScenario,
  sampleMedianTreeMemory,
  type BenchmarkWorkspaceState,
} from "./host-daemon-memory-benchmark-scenarios.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { isProtoTestBackend } from "./proto-backend/index.ts";

const ALIGNED_TRANSPORT_PHASES = [
  "carrier-connected",
  "handshake-complete",
  "first-snapshot:terminals",
  "live:terminals",
  "terminal-first-frame",
  "resumed",
];

test("packaged Host daemon memory, input receipt, and restart recovery benchmark @perf", async ({
  browser,
}, info) => {
  requirePerfLane(true);
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Requires SIGO_TEST_HC (isolated real herdr-core) to benchmark the packaged Host daemon.",
  );

  const defaultBaseline = process.env.SIGO_BENCH_BASELINE?.trim() || compiledSigo();
  const config = parseBenchmarkConfig(process.env, defaultBaseline);
  const baselineRuntime = await detectBinaryRuntime(config.baselineExecutable);

  if (!config.candidateExecutable && (baselineRuntime === "rust" || isProtoTestBackend())) {
    test.setTimeout(180_000);
    const rustReport = await runRustDaemonMemoryBenchmark({
      executablePath: config.baselineExecutable,
      ...(process.env.SIGO_TEST_HC && { hcBinary: process.env.SIGO_TEST_HC }),
    });
    const jsonText = `${JSON.stringify(rustReport, null, 2)}\n`;
    const markdownText = formatRustMemoryBenchmarkMarkdown(rustReport);

    if (config.reportJsonPath) {
      mkdirSync(dirname(config.reportJsonPath), { recursive: true });
      writeFileSync(config.reportJsonPath, jsonText, "utf8");
    }
    if (config.reportMarkdownPath) {
      mkdirSync(dirname(config.reportMarkdownPath), { recursive: true });
      writeFileSync(config.reportMarkdownPath, markdownText, "utf8");
    }

    await info.attach("host-daemon-benchmark-report.json", {
      contentType: "application/json",
      body: jsonText,
    });
    await info.attach("host-daemon-benchmark-report.md", {
      contentType: "text/markdown",
      body: markdownText,
    });
    console.log("SIGO_HOST_DAEMON_BENCHMARK_SUMMARY\n" + markdownText);
    expect(
      rustReport.evaluation.passed,
      `Rust memory benchmark breached ADR-0072 budgets:\n${markdownText}`,
    ).toBe(true);
    return;
  }

  const schedule = buildRunSchedule(config);
  test.setTimeout(Math.max(240_000, schedule.length * 180_000));

  const binaries = {
    baseline: config.baselineExecutable,
    ...(config.candidateExecutable && { candidate: config.candidateExecutable }),
  };
  const previousBinary = process.env.SIGO_TEST_CLI;
  const root = mkdtempSync("/tmp/sigo-host-daemon-bench-");
  const core = await startCore(join(root, "core"), "memory-probe", undefined, {
    floods: [
      { name: "continuous-1", history: 0, rate: 128 * 1024 },
      { name: "continuous-2", history: 0, rate: 128 * 1024 },
    ],
  });

  let linked: LinkedEnvironment | undefined;
  let workspace: BenchmarkWorkspaceState | undefined;
  const runs: HostDaemonBenchmarkRun[] = [];

  try {
    process.env.SIGO_TEST_CLI = binaries.baseline;
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: {
        SIGO_RUNTIME_IDLE_MS: String(config.runtimeIdleMs),
        SIGO_WORKSPACE_REPLICA_IDLE_MS: String(config.replicaIdleMs),
      },
    });
    const environment = linked;
    const device = await createDevice();
    const session = await environment.trust(device);

    for (const [iteration, build] of schedule.entries()) {
      const executable =
        build === "candidate" && binaries.candidate ? binaries.candidate : binaries.baseline;
      process.env.SIGO_TEST_CLI = executable;

      // Clear any benchmark Bot/Routines from prior iterations before measuring pure idle.
      if (iteration > 0) {
        await clearConfiguredBackground(join(root, "state"), await environment.hostDaemon.origin);
      }

      // Start fresh from a clean daemon restart on the same linked Computer and state directory.
      await environment.restartHostDaemon();
      let pid = environment.hostDaemon.pid;
      if (!pid) throw new Error("Expected Host daemon PID.");
      const workbenchClosedSettle = await waitForProcessTreeSteadyIdle(pid, {
        minWaitMs: 1_500,
        stableWindowMs: config.idleStableWindowMs,
        maxWaitMs: config.idleSettleMaxMs,
      });

      console.log(
        `[bench] iter=${iteration} build=${build}: starting workbenchClosed (settled=${workbenchClosedSettle.settled} in ${workbenchClosedSettle.elapsedMs}ms, ${workbenchClosedSettle.processes} procs)`,
      );
      // 1. Workbench closed (pure idle linked Computer; record actual process count without hardcoding).
      const workbenchClosedSample = await sampleMedianTreeMemory(pid, 3, 400);
      expect(workbenchClosedSample.sample.processes).toBeGreaterThanOrEqual(1);

      console.log(
        `[bench] iter=${iteration} build=${build}: workbenchClosed=${workbenchClosedSample.sample.primaryMiB}MiB (${workbenchClosedSample.sample.processes} procs); starting backgroundConfiguredIdle`,
      );
      // 2. Configured-but-idle background Bot + Routines (seeded, then restarted and settled past boot webhook wake).
      const origin = await environment.hostDaemon.origin;
      const backgroundCounts = await ensureConfiguredBackgroundIdle(join(root, "state"), origin);
      await environment.restartHostDaemon();
      pid = environment.hostDaemon.pid;
      if (!pid) throw new Error("Expected Host daemon PID after seeding background tasks.");
      const backgroundIdleSettle = await waitForProcessTreeSteadyIdle(pid, {
        minWaitMs: config.runtimeIdleMs + 1_500,
        stableWindowMs: config.idleStableWindowMs,
        maxWaitMs: config.idleSettleMaxMs,
      });
      const backgroundIdleSample = await sampleMedianTreeMemory(pid, 3, 400);
      expect(backgroundIdleSample.sample.processes).toBeGreaterThanOrEqual(1);

      console.log(
        `[bench] iter=${iteration} build=${build}: backgroundIdle=${backgroundIdleSample.sample.primaryMiB}MiB (${backgroundIdleSample.sample.processes} procs, settled=${backgroundIdleSettle.settled} in ${backgroundIdleSettle.elapsedMs}ms); starting workspaceOutboxPending`,
      );
      // 3. Workspace outbox pending writes draining while Workbench stays closed.
      workspace = await ensureBenchmarkWorkspace(environment, workspace);
      const workspaceOutboxPending = await runWorkspaceOutboxScenario({
        environment,
        workspace,
        root,
        daemonPid: pid,
        executable,
        iteration,
      });
      expect(workspaceOutboxPending.drainedWithoutWorkbench).toBe(true);

      console.log(
        `[bench] iter=${iteration} build=${build}: outboxDrain=${workspaceOutboxPending.drainElapsedMs}ms; starting sustainedOutput`,
      );
      // 4. Multiple terminals under sustained output (2x 128 KiB/s floods + interactive probe).
      const sustainedOutput = await runSustainedOutputScenario({
        environment,
        root,
        core,
        device,
        session,
        daemonPid: pid,
        receiptSamples: config.receiptSamples,
      });
      expect(sustainedOutput.inputReceiptMs.local.count).toBe(config.receiptSamples);
      expect(sustainedOutput.inputReceiptMs.relay.count).toBe(config.receiptSamples);

      console.log(
        `[bench] iter=${iteration} build=${build}: sustainedOutput peak=${sustainedOutput.peakMemory.primaryMiB}MiB; starting scriptExplicitReattach`,
      );
      // 5. Ordinary Host daemon restart: distinguish script explicit reattach vs real client auto-reconnect.
      const scriptExplicitReattach = await runScriptExplicitReattachScenario({
        environment,
        root,
        core,
        device,
        session,
        samples: config.restartSamples,
      });
      expect(scriptExplicitReattach.probePidPreserved).toBe(true);

      console.log(
        `[bench] iter=${iteration} build=${build}: scriptExplicitReattach p50=${scriptExplicitReattach.combined.p50Ms}ms; starting realClientAutoReconnect`,
      );
      const realClientAutoReconnect = await runRealClientAutoReconnectScenario({
        browser,
        environment,
        core,
        device,
        session,
        samples: config.restartSamples,
      });
      expect(realClientAutoReconnect.local.probePidPreserved).toBe(true);
      expect(realClientAutoReconnect.relay.probePidPreserved).toBe(true);

      runs.push({
        iteration,
        build,
        scenarios: {
          workbenchClosed: {
            idle: workbenchClosedSample.sample,
            sampleCount: workbenchClosedSample.sampleCount,
            settleElapsedMs: workbenchClosedSettle.elapsedMs,
          },
          backgroundConfiguredIdle: {
            botsCount: backgroundCounts.botsCount,
            routinesCount: backgroundCounts.routinesCount,
            idle: backgroundIdleSample.sample,
            sampleCount: backgroundIdleSample.sampleCount,
            settleElapsedMs: backgroundIdleSettle.elapsedMs,
          },
          workspaceOutboxPending,
          sustainedOutput,
          ordinaryRestart: {
            scriptExplicitReattach,
            realClientAutoReconnect,
          },
        },
      });
    }

    const platform = supportedPlatform();
    const envMeta = await collectEnvironmentMetadata(binaries.baseline);
    const baselineMeta = await collectBuildMetadata("baseline", binaries.baseline);
    const candidateMeta = binaries.candidate
      ? await collectBuildMetadata("candidate", binaries.candidate)
      : undefined;

    const report: HostDaemonBenchmarkReport = hostDaemonBenchmarkReportSchema.parse({
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      mode: config.mode,
      environment: envMeta,
      methodology: {
        memoryMetric: primaryMetricForPlatform(platform),
        memoryDefinition:
          "Whole Host daemon process tree summed via vmmap -summary Physical footprint on macOS or /proc/<pid>/smaps_rollup PSS on Linux, alongside ps RSS and peak polling.",
        percentileMethod: "nearest_rank",
        idleSettle: {
          runtimeIdleMs: config.runtimeIdleMs,
          replicaIdleMs: config.replicaIdleMs,
          stableWindowMs: config.idleStableWindowMs,
          maxWaitMs: config.idleSettleMaxMs,
        },
        inputReceiptDefinition: {
          startPoint: "monotonic clock immediately before sending single-byte input record",
          endPoint:
            "event-driven microtask receipt of matching accepted input_receipt record (zero polling quantization)",
          transportPhases: ALIGNED_TRANSPORT_PHASES,
        },
        restartRecoveryDefinitions: {
          real_client_auto_reconnect: {
            startPoint: "existing terminal records channel closes when Host daemon stops",
            endPoint:
              "already-open Workbench page clears transport reconnect banner, renders fresh PTY output, and delivers a new input byte to the original PTY without manual reload",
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
        baseline: baselineMeta,
        ...(candidateMeta && { candidate: candidateMeta }),
      },
      runs,
      summary: summarizeBenchmarkRuns(runs),
    });

    const jsonText = `${JSON.stringify(report, null, 2)}\n`;
    const markdownText = formatBenchmarkReportMarkdown(report);

    if (config.reportJsonPath) {
      mkdirSync(dirname(config.reportJsonPath), { recursive: true });
      writeFileSync(config.reportJsonPath, jsonText, "utf8");
    }
    if (config.reportMarkdownPath) {
      mkdirSync(dirname(config.reportMarkdownPath), { recursive: true });
      writeFileSync(config.reportMarkdownPath, markdownText, "utf8");
    }

    await info.attach("host-daemon-benchmark-report.json", {
      contentType: "application/json",
      body: jsonText,
    });
    await info.attach("host-daemon-benchmark-report.md", {
      contentType: "text/markdown",
      body: markdownText,
    });
    console.log("SIGO_HOST_DAEMON_BENCHMARK_SUMMARY\n" + markdownText);
  } finally {
    if (previousBinary === undefined) delete process.env.SIGO_TEST_CLI;
    else process.env.SIGO_TEST_CLI = previousBinary;
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

// Rust Host daemon physical footprint (macOS `vmmap -summary`) / PSS (Linux `/proc/<pid>/smaps_rollup`)
// memory benchmark enforcing ADR-0072 budgets (SIGO-829).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { primaryMetricForPlatform } from "../bench/host-daemon-memory-metrics.ts";
import { runHostDaemon } from "../tests/host-daemon-fixture.ts";
import {
  sampleMedianTreeMemoryDetailed,
  startPeakMemoryMonitor,
  supportedPlatform,
  waitForProcessTreeSteadyIdle,
} from "../tests/host-daemon-memory-benchmark-helpers.ts";
import { connectProtoLocalDaemon } from "../tests/proto-backend/index.ts";

const clientInstance = randomBytes(16).toString("hex");

const KIB = 1024;
/** Resume ring each attached terminal keeps; a terminal reaches its full cost once this much is sent. */
const RESUME_RING_BYTES = 256 * KIB;

/** ADR-0072 Rust Host daemon memory budgets. */
export const RUST_MEMORY_BUDGETS = Object.freeze({
  idleMiB: 20,
  perIdleTerminalKiB: 400,
  perSustainedTerminalKiB: 640,
  peakMiB: 60,
});

function roundTwo(value) {
  return Math.round(value * 100) / 100;
}

/** Evaluate Rust Host daemon memory measurements against ADR-0072 budgets. */
export function evaluateRustMemoryBudgets(measurement, budgets = RUST_MEMORY_BUDGETS) {
  const checks = [
    {
      id: "idle",
      label: "Idle resident daemon",
      actual: roundTwo(measurement.idlePrimaryMiB),
      budget: budgets.idleMiB,
      unit: "MiB",
      passed: measurement.idlePrimaryMiB <= budgets.idleMiB,
    },
  ];

  if (measurement.perIdleTerminalKiB !== undefined && measurement.perIdleTerminalKiB !== null) {
    checks.push({
      id: "per_idle_terminal",
      label: "Per attached idle terminal",
      actual: roundTwo(measurement.perIdleTerminalKiB),
      budget: budgets.perIdleTerminalKiB,
      unit: "KiB",
      passed: measurement.perIdleTerminalKiB <= budgets.perIdleTerminalKiB,
    });
  }

  if (
    measurement.perSustainedTerminalKiB !== undefined &&
    measurement.perSustainedTerminalKiB !== null
  ) {
    checks.push({
      id: "per_sustained_terminal",
      label: "Per sustained-output terminal (incl. 256 KiB ring)",
      actual: roundTwo(measurement.perSustainedTerminalKiB),
      budget: budgets.perSustainedTerminalKiB,
      unit: "KiB",
      passed: measurement.perSustainedTerminalKiB <= budgets.perSustainedTerminalKiB,
    });
  }

  if (measurement.peakPrimaryMiB !== undefined && measurement.peakPrimaryMiB !== null) {
    checks.push({
      id: "peak",
      label: "Peak under multi-terminal sustained output",
      actual: roundTwo(measurement.peakPrimaryMiB),
      budget: budgets.peakMiB,
      unit: "MiB",
      passed: measurement.peakPrimaryMiB <= budgets.peakMiB,
    });
  }

  return {
    passed: checks.every((check) => check.passed),
    checks,
  };
}

/**
 * Combine independent sustained-output rounds. The per-terminal delta is the median, because one
 * round also counts allocator arenas that happen to be touched between its two samples. The peak is
 * a ceiling, so it stays the worst round.
 */
export function summarizeSustainedRounds(rounds) {
  const sorted = rounds.toSorted((a, b) => a.perTerminalKiB - b.perTerminalKiB);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (!median || rounds.length % 2 === 0) {
    throw new Error(`Expected an odd number of sustained-output rounds, got ${rounds.length}.`);
  }
  return {
    ...median,
    peakPrimaryMiB: Math.max(...rounds.map((round) => round.peakPrimaryMiB)),
    peakRssMiB: Math.max(...rounds.map((round) => round.peakRssMiB)),
    roundsPerTerminalKiB: rounds.map((round) => round.perTerminalKiB),
  };
}

function metricDisplayName(metric) {
  return metric === "macos_physical_footprint" ? "macOS physical footprint" : "Linux PSS";
}

/** Render a Rust Host daemon memory benchmark report as Markdown. */
export function formatRustMemoryBenchmarkMarkdown(report) {
  const metricName = metricDisplayName(report.primaryMetric);
  const lines = [
    "# Rust Host Daemon Memory Benchmark (ADR-0072)",
    "",
    `- **Generated at**: \`${report.generatedAt}\``,
    `- **Platform**: \`${report.platform}/${report.arch}\``,
    `- **Primary memory metric**: ${metricName} (\`${report.primaryMetric}\`; RSS logged only)`,
    `- **Binary**: \`${report.binaryPath}\` (${report.executableBytes.toLocaleString("en-US")} bytes, app \`${report.appVersion ?? "unknown"}\`)`,
    `- **herdr-core**: \`${report.hcVersion ?? "skipped (idle-only)"}\``,
    `- **Overall verdict**: **${report.evaluation.passed ? "PASS" : "FAIL"}**`,
    "",
    "| Scenario | Primary (" + metricName + ") | RSS (logged) | ADR-0072 Budget | Status |",
    "| --- | --- | --- | --- | --- |",
  ];

  const checkById = new Map(report.evaluation.checks.map((check) => [check.id, check]));
  const statusOf = (id) => {
    const check = checkById.get(id);
    if (!check) return "n/a";
    return check.passed ? "PASS" : "FAIL";
  };

  lines.push(
    `| Idle resident daemon (${report.idle.processes} proc) | ${report.idle.primaryMiB.toFixed(2)} MiB | ${report.idle.rssMiB.toFixed(2)} MiB | <= ${RUST_MEMORY_BUDGETS.idleMiB} MiB | ${statusOf("idle")} |`,
  );

  if (report.attachedIdle) {
    lines.push(
      `| Attached idle terminals (${report.attachedIdle.terminalCount}x, delta/term) | ${report.attachedIdle.perTerminalKiB.toFixed(1)} KiB/term (total ${report.attachedIdle.primaryMiB.toFixed(2)} MiB) | ${report.attachedIdle.rssMiB.toFixed(2)} MiB | <= ${RUST_MEMORY_BUDGETS.perIdleTerminalKiB} KiB | ${statusOf("per_idle_terminal")} |`,
    );
  }

  if (report.sustainedOutput) {
    lines.push(
      `| Sustained output (${report.sustainedOutput.terminalCount}x @ ${Math.round(report.sustainedOutput.floodRateBytesPerSec / KIB)} KiB/s, delta/term) | ${report.sustainedOutput.perTerminalKiB.toFixed(1)} KiB/term (loaded ${report.sustainedOutput.loadedPrimaryMiB.toFixed(2)} MiB) | ${report.sustainedOutput.loadedRssMiB.toFixed(2)} MiB | <= ${RUST_MEMORY_BUDGETS.perSustainedTerminalKiB} KiB | ${statusOf("per_sustained_terminal")} |`,
    );
    lines.push(
      `| Peak under multi-terminal sustained output | ${report.sustainedOutput.peakPrimaryMiB.toFixed(2)} MiB | ${report.sustainedOutput.peakRssMiB.toFixed(2)} MiB | <= ${RUST_MEMORY_BUDGETS.peakMiB} MiB | ${statusOf("peak")} |`,
    );
  }

  if (report.sustainedOutput) {
    const rounds = report.sustainedOutput.roundsPerTerminalKiB;
    lines.push(
      "",
      `Sustained output is the median of ${rounds.length} rounds (KiB/term): ${rounds.map((value) => value.toFixed(1)).join(", ")}. Peak is the worst round.`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function tryCommandOutput(command, args) {
  try {
    return (
      execFileSync(command, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function resolveHcBinary(explicit) {
  if (explicit) return explicit;
  if (process.env.SIGO_TEST_HC?.trim()) return process.env.SIGO_TEST_HC.trim();
  return tryCommandOutput("which", ["hc"]);
}

function sanitizePath(targetPath) {
  const resolved = resolve(targetPath);
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const rel = relative(repoRoot, resolved);
  if (rel && !rel.startsWith("..") && !rel.startsWith("/")) return rel;
  return basename(resolved);
}

async function waitForMounted(channel, mountIds, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mounted = new Set(
      channel.records.filter((record) => record.kind === "mounted").map((record) => record.mountId),
    );
    if (mountIds.every((id) => mounted.has(id))) return;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for mounts [${mountIds.join(", ")}] to report mounted.`);
}

async function waitForAllOutput(channel, mountIds, minBytes, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (mountIds.every((id) => channel.output(id).byteLength >= minBytes)) return;
    await sleep(50);
  }
  throw new Error(
    `Timed out waiting for ${minBytes} output bytes on mounts [${mountIds.join(", ")}].`,
  );
}

function startIsolatedHc(hcBinary, coreRoot, idleCount, floodCount, floodRate) {
  mkdirSync(coreRoot, { recursive: true, mode: 0o700 });
  const socketPath = join(coreRoot, "core.sock");
  const floodScript = fileURLToPath(new URL("../tests/flood.py", import.meta.url));
  const env = {
    PATH: process.env.PATH,
    HOME: coreRoot,
    HC_SESSION: basename(coreRoot),
    HC_SOCKET: socketPath,
    XDG_RUNTIME_DIR: coreRoot,
    XDG_CONFIG_HOME: coreRoot,
    XDG_STATE_HOME: coreRoot,
    XDG_DATA_HOME: coreRoot,
    XDG_CACHE_HOME: coreRoot,
  };
  const runHc = (...args) =>
    execFileSync(hcBinary, args, {
      env,
      cwd: coreRoot,
      encoding: "utf8",
      timeout: 10_000,
    });

  runHc("server", "start");
  const idleAddresses = [];
  for (let index = 0; index < idleCount; index++) {
    const raw = runHc(
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      `idle-${index + 1}`,
      "/bin/sleep",
      "600",
    );
    idleAddresses.push(JSON.parse(raw).address);
  }

  const floodAddresses = [];
  for (let index = 0; index < floodCount; index++) {
    const raw = runHc(
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      `flood-${index + 1}`,
      "python3",
      floodScript,
      "0",
      String(floodRate),
      join(coreRoot, `flood-${index + 1}.bytes`),
    );
    floodAddresses.push(JSON.parse(raw).address);
  }

  return {
    socketPath,
    idleAddresses,
    floodAddresses,
    stop() {
      try {
        runHc("server", "stop");
      } catch {
        // Ignore teardown errors if core already exited.
      }
    },
  };
}

/** Measure one fresh daemon under sustained output: marginal cost per terminal and peak memory. */
async function measureSustainedRound({
  pid,
  stateDir,
  environmentId,
  coreId,
  floodAddresses,
  sustainedDurationMs,
  idlePrimaryBytes,
}) {
  const peakMonitor = startPeakMemoryMonitor(pid);
  const sustainedClient = await connectProtoLocalDaemon(stateDir);
  try {
    const channel = await sustainedClient.openTerminalRecords();
    try {
      const [firstFlood, ...additionalFloods] = floodAddresses;
      if (!firstFlood) throw new Error("Expected at least one flood terminal.");

      // Mount 1 sustained terminal first to establish the active mux + herdr-core session baseline,
      // then add the remaining flood terminals so per-terminal delta measures marginal cost
      // `(M(N) - M(1)) / (N - 1)` without conflating one-time Tokio/mux arena allocation. Sample
      // only after its resume ring is full, or the rest of that ring counts against the others.
      channel.send({
        kind: "mount",
        mountId: 1,
        clientInstance,
        visible: true,
        grid: { cols: 80, rows: 24 },
        reference: { environmentId, coreId, terminalId: firstFlood },
        resume: {},
      });
      await waitForMounted(channel, [1]);
      await waitForAllOutput(channel, [1], RESUME_RING_BYTES);
      await sleep(1_500);
      const oneFloodSample = await sampleMedianTreeMemoryDetailed(pid, 3, 250);

      const additionalMountIds = [];
      for (const [index, address] of additionalFloods.entries()) {
        const mountId = index + 2;
        additionalMountIds.push(mountId);
        channel.send({
          kind: "mount",
          mountId,
          clientInstance,
          visible: true,
          grid: { cols: 80, rows: 24 },
          reference: { environmentId, coreId, terminalId: address },
          resume: {},
        });
      }
      if (additionalMountIds.length > 0) {
        await waitForMounted(channel, additionalMountIds);
        await waitForAllOutput(channel, additionalMountIds, RESUME_RING_BYTES);
      }
      await sleep(sustainedDurationMs);
      const loadedSample = await sampleMedianTreeMemoryDetailed(pid, 3, 300);
      const peakSample = await peakMonitor.stop();
      const denominator = Math.max(1, additionalFloods.length);
      const baselineBytes =
        additionalFloods.length > 0 ? oneFloodSample.primaryBytes : idlePrimaryBytes;
      const deltaBytes = Math.max(0, loadedSample.primaryBytes - baselineBytes);
      return {
        loadedPrimaryMiB: loadedSample.sample.primaryMiB,
        loadedRssMiB: loadedSample.sample.rssMiB,
        peakPrimaryMiB: peakSample.primaryMiB,
        peakRssMiB: peakSample.rssMiB,
        perTerminalKiB: roundTwo(deltaBytes / denominator / KIB),
      };
    } finally {
      channel.close();
    }
  } finally {
    await peakMonitor.stop().catch(() => undefined);
    sustainedClient.close();
  }
}

/** Run the full Rust Host daemon memory benchmark against `executablePath`. */
export async function runRustDaemonMemoryBenchmark(options) {
  const platform = supportedPlatform();
  const executablePath = resolve(options.executablePath);
  const idleTerminalCount = options.idleTerminalCount ?? 8;
  const floodTerminalCount = options.floodTerminalCount ?? 5;
  const floodRateBytesPerSec = options.floodRateBytesPerSec ?? 128 * KIB;
  const sustainedDurationMs = options.sustainedDurationMs ?? 2_500;
  const sustainedRounds = options.sustainedRounds ?? 5;
  const hcBinary = options.hcBinary ?? resolveHcBinary();
  const root = mkdtempSync(join("/tmp", "sigo-rust-mem-"));
  const stateDir = join(root, "state");
  const coreRoot = join(root, "core");

  let core;
  let daemon;
  try {
    if (hcBinary) {
      core = startIsolatedHc(
        hcBinary,
        coreRoot,
        idleTerminalCount,
        floodTerminalCount,
        floodRateBytesPerSec,
      );
    }

    const env = {
      ...process.env,
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
      ...(core && { HC_SOCKET: core.socketPath }),
      SIGO_CORE_SOCKETS: "[]",
    };
    delete env.SIGO_RELAY_ORIGIN;

    daemon = runHostDaemon(env, 15_000, false, executablePath);
    await daemon.origin;
    const pid = daemon.pid;
    if (!pid) throw new Error("Rust Host daemon did not expose a PID.");

    // Verify Unix socket mux readiness via generated client `hello`.
    const probeClient = await connectProtoLocalDaemon(stateDir);
    let environmentId;
    let coreId;
    try {
      const hello = await probeClient.hello();
      environmentId = hello.daemon?.environmentId;
      if (core) {
        const { catalog } = await probeClient.listCatalog();
        coreId = catalog?.targets[0]?.id;
      }
    } finally {
      probeClient.close();
    }

    // 1. Idle resident daemon footprint/PSS.
    await waitForProcessTreeSteadyIdle(pid, {
      minWaitMs: 1_200,
      stableWindowMs: 800,
      maxWaitMs: 6_000,
    });
    const idleSample = await sampleMedianTreeMemoryDetailed(pid, 3, 300);

    let attachedIdle;
    let sustainedOutput;

    if (core && environmentId && coreId) {
      // 2. Per attached idle terminal delta (resumable mounts over Unix socket mux).
      const idleClient = await connectProtoLocalDaemon(stateDir);
      try {
        const channel = await idleClient.openTerminalRecords();
        try {
          const mountIds = [];
          for (const [index, address] of core.idleAddresses.entries()) {
            const mountId = index + 1;
            mountIds.push(mountId);
            channel.send({
              kind: "mount",
              mountId,
              clientInstance,
              visible: true,
              grid: { cols: 80, rows: 24 },
              reference: { environmentId, coreId, terminalId: address },
              resume: {},
            });
          }
          await waitForMounted(channel, mountIds);
          await sleep(1_000);
          const attachedSample = await sampleMedianTreeMemoryDetailed(pid, 3, 300);
          const deltaBytes = Math.max(0, attachedSample.primaryBytes - idleSample.primaryBytes);
          attachedIdle = {
            terminalCount: core.idleAddresses.length,
            primaryMiB: attachedSample.sample.primaryMiB,
            rssMiB: attachedSample.sample.rssMiB,
            perTerminalKiB: roundTwo(deltaBytes / core.idleAddresses.length / KIB),
          };
        } finally {
          channel.close();
        }
      } finally {
        idleClient.close();
      }

      // 3. Multi-terminal sustained output (resumable mounts with 256 KiB resume rings) + peak.
      // Every round restarts the daemon, so phase 2's 30s detach-grace idle streams and earlier
      // rounds are not double-counted.
      const rounds = [];
      for (let round = 0; round < sustainedRounds; round++) {
        await daemon.stop();
        daemon = runHostDaemon(env, 15_000, false, executablePath);
        await daemon.origin;
        if (!daemon.pid) throw new Error("Rust Host daemon did not expose a PID on phase 3.");
        rounds.push(
          await measureSustainedRound({
            pid: daemon.pid,
            stateDir,
            environmentId,
            coreId,
            floodAddresses: core.floodAddresses,
            sustainedDurationMs,
            idlePrimaryBytes: idleSample.primaryBytes,
          }),
        );
      }
      sustainedOutput = {
        terminalCount: core.floodAddresses.length,
        floodRateBytesPerSec,
        ...summarizeSustainedRounds(rounds),
      };
    }

    const evaluation = evaluateRustMemoryBudgets({
      idlePrimaryMiB: idleSample.sample.primaryMiB,
      ...(attachedIdle && { perIdleTerminalKiB: attachedIdle.perTerminalKiB }),
      ...(sustainedOutput && {
        perSustainedTerminalKiB: sustainedOutput.perTerminalKiB,
        peakPrimaryMiB: sustainedOutput.peakPrimaryMiB,
      }),
    });

    const appVersion =
      tryCommandOutput(executablePath, ["version"]) ??
      tryCommandOutput(executablePath, ["--version"]);
    const hcVersion = hcBinary ? tryCommandOutput(hcBinary, ["--version"]) : null;

    return {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      platform,
      arch: os.arch(),
      primaryMetric: primaryMetricForPlatform(platform),
      binaryPath: sanitizePath(executablePath),
      executableBytes: statSync(executablePath).size,
      appVersion,
      hcVersion,
      idle: {
        processes: idleSample.sample.processes,
        primaryMiB: idleSample.sample.primaryMiB,
        rssMiB: idleSample.sample.rssMiB,
      },
      ...(attachedIdle && { attachedIdle }),
      ...(sustainedOutput && { sustainedOutput }),
      evaluation,
    };
  } finally {
    await daemon?.stop().catch(() => undefined);
    core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let executablePath;
  let hcBinary;
  let idleTerminalCount = 8;
  let floodTerminalCount = 5;
  let floodRateBytesPerSec = 128 * KIB;
  let sustainedDurationMs = 2_500;
  let sustainedRounds = 5;
  let jsonOut;
  let mdOut;
  let failOnBreach = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--hc") hcBinary = argv[++i];
    else if (arg === "--idle-terminals") idleTerminalCount = Number(argv[++i]);
    else if (arg === "--flood-terminals") floodTerminalCount = Number(argv[++i]);
    else if (arg === "--flood-rate") floodRateBytesPerSec = Number(argv[++i]);
    else if (arg === "--sustained-ms") sustainedDurationMs = Number(argv[++i]);
    else if (arg === "--sustained-rounds") sustainedRounds = Number(argv[++i]);
    else if (arg === "--json") jsonOut = argv[++i];
    else if (arg === "--md") mdOut = argv[++i];
    else if (arg === "--no-fail") failOnBreach = false;
    else if (!arg.startsWith("-") && executablePath === undefined) executablePath = arg;
    else throw new Error(`Unknown option: ${arg}`);
  }

  return {
    executablePath:
      executablePath ?? fileURLToPath(new URL("../../target/release/sigo", import.meta.url)),
    hcBinary,
    idleTerminalCount,
    floodTerminalCount,
    floodRateBytesPerSec,
    sustainedDurationMs,
    sustainedRounds,
    jsonOut,
    mdOut,
    failOnBreach,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const options = parseCliArgs(process.argv.slice(2));
  const report = await runRustDaemonMemoryBenchmark(options);
  const markdown = formatRustMemoryBenchmarkMarkdown(report);
  process.stdout.write(markdown);
  if (options.jsonOut) {
    mkdirSync(dirname(options.jsonOut), { recursive: true });
    writeFileSync(options.jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  if (options.mdOut) {
    mkdirSync(dirname(options.mdOut), { recursive: true });
    writeFileSync(options.mdOut, markdown, "utf8");
  }
  if (options.failOnBreach && !report.evaluation.passed) {
    process.exitCode = 1;
  }
}

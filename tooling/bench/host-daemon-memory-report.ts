import { z } from "zod";

import type {
  BuildBenchmarkSummary,
  BuildLabel,
  BuildMetadata,
  HostDaemonBenchmarkReport,
  LatencyStats,
  PrimaryMemoryMetric,
  RealClientRestartOutcome,
} from "./host-daemon-memory-metrics.ts";

export interface HostDaemonBenchmarkConfig {
  readonly mode: "single_build" | "ab_alternating";
  readonly baselineExecutable: string;
  readonly candidateExecutable?: string;
  readonly iterations: number;
  readonly receiptSamples: number;
  readonly restartSamples: number;
  readonly runtimeIdleMs: number;
  readonly replicaIdleMs: number;
  readonly idleStableWindowMs: number;
  readonly idleSettleMaxMs: number;
  readonly reportJsonPath?: string;
  readonly reportMarkdownPath?: string;
}

const positiveIntEnvSchema = z.coerce.number().int().positive();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  return positiveIntEnvSchema.parse(raw);
}

/** Parse benchmark configuration from environment variables with validated defaults. */
export function parseBenchmarkConfig(
  env: Readonly<Record<string, string | undefined>>,
  defaultBaselineExecutable: string,
): HostDaemonBenchmarkConfig {
  const baselineExecutable = env.SIGO_BENCH_BASELINE?.trim() || defaultBaselineExecutable;
  const candidateExecutable = env.SIGO_BENCH_CANDIDATE?.trim() || undefined;
  const reportJsonPath = env.SIGO_BENCH_REPORT_JSON?.trim() || undefined;
  const reportMarkdownPath = env.SIGO_BENCH_REPORT_MD?.trim() || undefined;
  const runtimeIdleMs = parsePositiveInt(env.SIGO_BENCH_RUNTIME_IDLE_MS, 2_000);
  const replicaIdleMs = parsePositiveInt(env.SIGO_BENCH_REPLICA_IDLE_MS, 2_000);
  const idleStableWindowMs = parsePositiveInt(env.SIGO_BENCH_IDLE_STABLE_WINDOW_MS, 1_200);
  const idleSettleMaxMs = parsePositiveInt(
    env.SIGO_BENCH_IDLE_SETTLE_MAX_MS,
    Math.max(12_000, runtimeIdleMs + 8_000),
  );
  return {
    mode: candidateExecutable ? "ab_alternating" : "single_build",
    baselineExecutable,
    ...(candidateExecutable && { candidateExecutable }),
    iterations: parsePositiveInt(env.SIGO_BENCH_ITERATIONS, 3),
    receiptSamples: parsePositiveInt(env.SIGO_BENCH_RECEIPT_SAMPLES, 20),
    restartSamples: parsePositiveInt(env.SIGO_BENCH_RESTART_SAMPLES, 3),
    runtimeIdleMs,
    replicaIdleMs,
    idleStableWindowMs,
    idleSettleMaxMs,
    ...(reportJsonPath && { reportJsonPath }),
    ...(reportMarkdownPath && { reportMarkdownPath }),
  };
}

/** Build the ordered iteration schedule for single-build or alternating A/B runs. */
export function buildRunSchedule(config: HostDaemonBenchmarkConfig): BuildLabel[] {
  const schedule: BuildLabel[] = [];
  for (let index = 0; index < config.iterations; index++) {
    schedule.push("baseline");
    if (config.mode === "ab_alternating") schedule.push("candidate");
  }
  return schedule;
}

function memoryMetricLabel(metric: PrimaryMemoryMetric): string {
  return metric === "macos_physical_footprint" ? "macOS physical footprint" : "Linux PSS";
}

function formatMs(value: number | null): string {
  return value === null ? "n/a" : `${value.toFixed(2)} ms`;
}

function formatMiB(value: number | null): string {
  return value === null ? "n/a" : `${value.toFixed(1)} MiB`;
}

function formatLatencyTriple(stats: LatencyStats): string {
  if (stats.count === 0) return "n/a (n=0)";
  return `${formatMs(stats.p50Ms)} / ${formatMs(stats.p95Ms)} / ${formatMs(stats.maxMs)} (n=${stats.count})`;
}

function formatOutcomeSummary(outcomes: readonly RealClientRestartOutcome[]): string {
  if (outcomes.length === 0) return "none";
  const counts = new Map<string, number>();
  for (const item of outcomes) {
    counts.set(item.outcome, (counts.get(item.outcome) ?? 0) + 1);
  }
  return [...counts.entries()].map(([outcome, count]) => `${outcome}:${count}`).join(", ");
}

function formatBuildLine(build: BuildMetadata): string {
  return `- **Build \`${build.label}\`**: \`${build.binaryPath}\` (app \`${build.appVersion ?? "unknown"}\`, Bun \`${build.bunVersion ?? "unknown"}\`, ${build.executableBytes.toLocaleString("en-US")} bytes${build.versionOutput ? `, version output \`${build.versionOutput}\`` : ""})`;
}

function buildRows(label: string, summary: BuildBenchmarkSummary, metricName: string): string[] {
  return [
    `### Build: \`${label}\` (${summary.runCount} iteration${summary.runCount === 1 ? "" : "s"})`,
    "",
    `| Scenario / Metric | Value |`,
    `| --- | --- |`,
    `| Workbench closed — process count (median / max) | ${summary.workbenchClosed.processes.p50 ?? "n/a"} / ${summary.workbenchClosed.processes.max ?? "n/a"} |`,
    `| Workbench closed — ${metricName} (median / p95) | ${formatMiB(summary.workbenchClosed.primaryMiB.p50)} / ${formatMiB(summary.workbenchClosed.primaryMiB.p95)} |`,
    `| Workbench closed — RSS (median / p95) | ${formatMiB(summary.workbenchClosed.rssMiB.p50)} / ${formatMiB(summary.workbenchClosed.rssMiB.p95)} |`,
    `| Background configured idle — process count (median / max) | ${summary.backgroundConfiguredIdle.processes.p50 ?? "n/a"} / ${summary.backgroundConfiguredIdle.processes.max ?? "n/a"} |`,
    `| Background configured idle — ${metricName} (median / p95) | ${formatMiB(summary.backgroundConfiguredIdle.primaryMiB.p50)} / ${formatMiB(summary.backgroundConfiguredIdle.primaryMiB.p95)} |`,
    `| Workspace outbox pending — before / after drain (${metricName}, median) | ${formatMiB(summary.workspaceOutboxPending.beforeDrainPrimaryMiB.p50)} / ${formatMiB(summary.workspaceOutboxPending.afterDrainPrimaryMiB.p50)} |`,
    `| Workspace outbox pending — peak ${metricName} / peak RSS (median / max) | ${formatMiB(summary.workspaceOutboxPending.peakPrimaryMiB.p50)} / ${formatMiB(summary.workspaceOutboxPending.peakPrimaryMiB.max)} (${formatMiB(summary.workspaceOutboxPending.peakRssMiB.p50)} / ${formatMiB(summary.workspaceOutboxPending.peakRssMiB.max)} RSS) |`,
    `| Workspace outbox pending — drain elapsed (p50 / p95 / max), drained w/o Workbench | ${formatLatencyTriple(summary.workspaceOutboxPending.drainElapsedMs)}, all=${summary.workspaceOutboxPending.allDrainedWithoutWorkbench} |`,
    `| Sustained output — loaded / peak ${metricName} (median) | ${formatMiB(summary.sustainedOutput.loadedPrimaryMiB.p50)} / ${formatMiB(summary.sustainedOutput.peakPrimaryMiB.p50)} |`,
    `| Sustained output — peak RSS (median / max) | ${formatMiB(summary.sustainedOutput.peakRssMiB.p50)} / ${formatMiB(summary.sustainedOutput.peakRssMiB.max)} |`,
    `| Local input_receipt latency (p50 / p95 / max) | ${formatLatencyTriple(summary.sustainedOutput.localInputReceiptMs)} |`,
    `| Relay input_receipt latency (p50 / p95 / max) | ${formatLatencyTriple(summary.sustainedOutput.relayInputReceiptMs)} |`,
    `| Script explicit reattach — local (p50 / p95 / max) | ${formatLatencyTriple(summary.scriptExplicitReattach.localMs)} |`,
    `| Script explicit reattach — relay (p50 / p95 / max) | ${formatLatencyTriple(summary.scriptExplicitReattach.relayMs)} |`,
    `| Script explicit reattach — combined (p50 / p95 / max), PTY PID preserved | ${formatLatencyTriple(summary.scriptExplicitReattach.combinedMs)}, pidPreserved=${summary.scriptExplicitReattach.allProbePidsPreserved} |`,
    `| Real client auto-reconnect — local (recovered / attempts, p50 / p95 / max) | ${summary.realClientAutoReconnect.local.recoveredCount}/${summary.realClientAutoReconnect.local.attempts} (${formatOutcomeSummary(summary.realClientAutoReconnect.local.outcomes)}), ${formatLatencyTriple(summary.realClientAutoReconnect.local.latencyMs)} |`,
    `| Real client auto-reconnect — relay (recovered / attempts, p50 / p95 / max) | ${summary.realClientAutoReconnect.relay.recoveredCount}/${summary.realClientAutoReconnect.relay.attempts} (${formatOutcomeSummary(summary.realClientAutoReconnect.relay.outcomes)}), ${formatLatencyTriple(summary.realClientAutoReconnect.relay.latencyMs)} |`,
    "",
  ];
}

/** Render a validated benchmark report as Markdown for docs and Playwright attachments. */
export function formatBenchmarkReportMarkdown(report: HostDaemonBenchmarkReport): string {
  const metricName = memoryMetricLabel(report.methodology.memoryMetric);
  const lines: string[] = [
    "# Packaged Host Daemon Benchmark Report",
    "",
    `- **Generated at**: \`${report.generatedAt}\``,
    `- **Mode**: \`${report.mode}\``,
    `- **Commit**: \`${report.environment.commitSha}\` (app version \`${report.environment.appVersion}\`)`,
    `- **Platform**: \`${report.environment.platform}/${report.environment.arch}\` (OS \`${report.environment.osRelease}\`, ${report.environment.cpuModel}, ${report.environment.memoryGiB} GiB RAM)`,
    `- **Toolchain**: Node \`${report.environment.nodeVersion}\`, Bun \`${report.environment.bunVersion ?? "unknown"}\`, \`${report.environment.hcVersion}\``,
    formatBuildLine(report.builds.baseline),
    ...(report.builds.candidate ? [formatBuildLine(report.builds.candidate)] : []),
    `- **Primary memory metric**: ${metricName} (\`${report.methodology.memoryMetric}\`)`,
    `- **Percentile method**: \`${report.methodology.percentileMethod}\``,
    ...(report.methodology.idleSettle
      ? [
          `- **Idle settle config**: Runtime idle \`${report.methodology.idleSettle.runtimeIdleMs} ms\`, Replica idle \`${report.methodology.idleSettle.replicaIdleMs} ms\`, stable window \`${report.methodology.idleSettle.stableWindowMs} ms\`, max wait \`${report.methodology.idleSettle.maxWaitMs} ms\``,
        ]
      : []),
    "",
    "## Methodology & Recovery Definitions",
    "",
    `- **Memory**: ${report.methodology.memoryDefinition}`,
    `- **Input receipt**: start = ${report.methodology.inputReceiptDefinition.startPoint}; end = ${report.methodology.inputReceiptDefinition.endPoint}.`,
    `- **Aligned transport phases (SIGO-751)**: ${report.methodology.inputReceiptDefinition.transportPhases.map((phase) => `\`${phase}\``).join(", ")}.`,
    `- **Real client auto-reconnect** (${report.methodology.restartRecoveryDefinitions.real_client_auto_reconnect.enforcement === "record_only" ? "record-only; target p95 <= 2000 ms enforced in later release gate" : "enforced"}): start = ${report.methodology.restartRecoveryDefinitions.real_client_auto_reconnect.startPoint}; end = ${report.methodology.restartRecoveryDefinitions.real_client_auto_reconnect.endPoint}.`,
    `- **Script explicit reattach** (${report.methodology.restartRecoveryDefinitions.script_explicit_reattach.enforcement === "record_only" ? "record-only" : "enforced"}): start = ${report.methodology.restartRecoveryDefinitions.script_explicit_reattach.startPoint}; end = ${report.methodology.restartRecoveryDefinitions.script_explicit_reattach.endPoint}.`,
    "",
    "## Summary",
    "",
  ];

  if (report.summary.baseline) {
    lines.push(...buildRows("baseline", report.summary.baseline, metricName));
  }
  if (report.summary.candidate) {
    lines.push(...buildRows("candidate", report.summary.candidate, metricName));
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

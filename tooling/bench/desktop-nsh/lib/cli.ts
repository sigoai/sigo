// Unified orchestrator and report aggregator for `tooling/bench/desktop-nsh/run.mjs`.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveCandidateIdentity } from "./candidate.ts";
import { parseCliArgs, usageText, type ParsedCliOptions } from "./cli-args.ts";
import { withDisplayLock } from "./device-lock.ts";
import type { CandidateIdentity } from "./idle-types.ts";
import { REPO_ROOT } from "./product-env.ts";
import { renderSuiteReportMarkdown } from "./report.ts";
import { resolveHcBinary } from "./shared/core.ts";
import { detectConnectedDisplays, detectHostMetadata } from "./shared/os-sampler.ts";
import { evaluateSuiteVerdict } from "./thresholds.ts";
import {
  anyGateResultSchema,
  type AnyGateResult,
  type SuiteHostMetadata,
  type SuiteReport,
} from "./types.ts";

export { ALL_GATES, expandGateSelection, parseCliArgs, usageText } from "./cli-args.ts";

/** Load and validate all `gate*.json` files in a directory into a sorted list of gate results. */
export function loadGateResultsFromDir(dir: string): AnyGateResult[] {
  const results: AnyGateResult[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.startsWith("gate") || !name.endsWith(".json")) continue;
    const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as unknown;
    results.push(anyGateResultSchema.parse(raw));
  }
  return results;
}

function collectSuiteHostMetadata(
  options: ParsedCliOptions,
  startedAt: string,
  finishedAt: string,
  candidate?: CandidateIdentity,
): SuiteHostMetadata {
  const hcPath = resolveHcBinary();
  const meta = detectHostMetadata(REPO_ROOT, hcPath);
  const displays = detectConnectedDisplays();
  return {
    ...meta,
    ...(candidate !== undefined && { candidate }),
    appBundle: options.appBundlePath,
    appMode: options.appMode,
    displays: displays.map((d) => ({
      name: d.name,
      refreshHz: d.refreshHz,
      scaleFactor: d.scaleFactor,
      width: d.width,
      height: d.height,
    })),
    startedAt,
    finishedAt,
  };
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const options = parseCliArgs(argv);
  if (options.help) {
    console.log(usageText());
    return 0;
  }

  if (options.reportOnlyDir) {
    const startedAt = new Date().toISOString();
    const gates = loadGateResultsFromDir(options.reportOnlyDir);
    const gate10 = gates.find((gate) => gate.gate === "gate10-idle-recovery");
    const report: SuiteReport = {
      schemaVersion: 1,
      host: collectSuiteHostMetadata(
        options,
        startedAt,
        new Date().toISOString(),
        gate10?.gate === "gate10-idle-recovery" ? gate10.candidate : undefined,
      ),
      overallVerdict: evaluateSuiteVerdict(gates),
      gates,
    };
    const md = renderSuiteReportMarkdown(report);
    writeFileSync(
      join(options.reportOnlyDir, "summary.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    writeFileSync(join(options.reportOnlyDir, "REPORT.md"), md);
    console.log(md);
    return report.overallVerdict === "fail" ? 1 : 0;
  }

  if (options.dryRun) {
    const plan = {
      dryRun: true,
      gates: options.gates,
      appBundlePath: options.appBundlePath,
      appExists: existsSync(options.appBundlePath),
      appMode: options.appMode,
      daemonBin: options.daemonBin ?? "auto-resolve",
      outDir: options.outDir,
      maxLoad: options.maxLoad,
      dp088: options.dp088,
      samples: options.samples ?? (options.dp088 ? 200 : 120),
      warmup: options.warmup,
      includeFifo: options.includeFifo,
      includeGhostty: options.includeGhostty,
      includeWebSurface: options.includeWebSurface,
      steadyDurationSec: options.steadyDurationSec,
      recoveryDurationSec: options.recoveryDurationSec,
      steadyWarmupSec: options.steadyWarmupSec,
      scenarios: options.scenarios,
      ...(options.candidateCommit !== undefined && { candidateCommit: options.candidateCommit }),
      ...(options.packageDigest !== undefined && { packageDigest: options.packageDigest }),
      ...(options.packageArchivePath !== undefined && {
        packageArchivePath: options.packageArchivePath,
      }),
      ...(options.packageVersion !== undefined && { packageVersion: options.packageVersion }),
      ...(options.signedPackageAppPath !== undefined && {
        signedPackageAppPath: options.signedPackageAppPath,
      }),
      ...(options.signedPackageManifestPath !== undefined && {
        signedPackageManifestPath: options.signedPackageManifestPath,
      }),
      displayLock: !options.noDisplayLock,
    };
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }

  mkdirSync(options.outDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const displays = detectConnectedDisplays();
  let resolvedCandidate: CandidateIdentity | undefined;
  const needsCandidate =
    options.gates.includes("gate10-idle-recovery") ||
    options.candidateCommit !== undefined ||
    options.packageDigest !== undefined ||
    options.packageArchivePath !== undefined ||
    options.packageVersion !== undefined ||
    options.signedPackageAppPath !== undefined ||
    options.signedPackageManifestPath !== undefined;
  const ensureCandidate = (): CandidateIdentity => {
    if (resolvedCandidate) return resolvedCandidate;
    const meta = detectHostMetadata(REPO_ROOT, resolveHcBinary());
    resolvedCandidate = resolveCandidateIdentity({
      appBundlePath: options.appBundlePath,
      appMode: options.appMode,
      runner: {
        machine: meta.machine,
        chip: meta.chip,
        os: meta.os,
        hcVersion: meta.hcVersion,
      },
      repoRoot: REPO_ROOT,
      ...(options.candidateCommit !== undefined && { candidateCommit: options.candidateCommit }),
      ...(options.packageDigest !== undefined && { packageDigest: options.packageDigest }),
      ...(options.packageArchivePath !== undefined && {
        packageArchivePath: options.packageArchivePath,
      }),
      ...(options.packageVersion !== undefined && { packageVersion: options.packageVersion }),
      ...(options.signedPackageAppPath !== undefined && {
        signedPackageAppPath: options.signedPackageAppPath,
      }),
      ...(options.signedPackageManifestPath !== undefined && {
        signedPackageManifestPath: options.signedPackageManifestPath,
      }),
      ...(options.daemonBin !== undefined && { daemonBinaryPath: options.daemonBin }),
    });
    return resolvedCandidate;
  };

  if (needsCandidate && !options.gates.includes("gate10-idle-recovery")) ensureCandidate();
  const results = await withDisplayLock(
    {
      repoRoot: REPO_ROOT,
      owner: "SIGO-1058 desktop-nsh bench",
      command: `node tooling/bench/desktop-nsh/run.mjs --gates ${options.gates.join(",")}`,
      waitSeconds: 30,
      disabled: options.noDisplayLock,
    },
    async () => {
      const gateResults: AnyGateResult[] = [];
      let ghosttyIdle120P50Ms: number | undefined;

      for (const gate of options.gates) {
        console.error(`\n[desktop-nsh-bench] === Running ${gate} ===`);
        switch (gate) {
          case "gate1": {
            const { runGate1 } = await import("../gates/gate1-key-to-pixel.ts");
            const res = await runGate1({
              outDir: options.outDir,
              appBundlePath: options.appBundlePath,
              appMode: options.appMode,
              ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
              displays,
              ...(options.samples !== undefined && { samples: options.samples }),
              warmup: options.warmup,
              dp088: options.dp088,
              includeFifo: options.includeFifo,
              includeGhostty: options.includeGhostty,
              maxLoad: options.maxLoad,
              skipQuietWait: options.skipQuietWait,
            });
            ghosttyIdle120P50Ms = res.runs.find((r) => r.target === "ghostty" && r.refreshHz >= 119)
              ?.latency.p50Ms;
            gateResults.push(res);
            break;
          }
          case "gate2-startup": {
            const { runGate2Startup } = await import("../gates/gate2-startup.ts");
            gateResults.push(
              await runGate2Startup({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                warmTrials: options.startupTrials,
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate2-throughput": {
            const { runGate2Throughput } = await import("../gates/gate2-throughput.ts");
            gateResults.push(
              await runGate2Throughput({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate5": {
            const { runGate5 } = await import("../gates/gate5-memory.ts");
            gateResults.push(
              await runGate5({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                includeWebSurface: options.includeWebSurface,
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate7": {
            const { runGate7 } = await import("../gates/gate7-multiplex-load.ts");
            gateResults.push(
              await runGate7({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                ...(options.samples !== undefined && { samples: options.samples }),
                warmup: options.warmup,
                ...(ghosttyIdle120P50Ms !== undefined && { ghosttyIdleP50Ms: ghosttyIdle120P50Ms }),
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate8": {
            const { runGate8 } = await import("../gates/gate8-resize-scroll.ts");
            gateResults.push(
              await runGate8({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                includeFifoTear: options.includeFifo,
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate10-idle-recovery": {
            const { runGate10 } = await import("../gates/gate10-idle-recovery.ts");
            gateResults.push(
              await runGate10({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                windows: {
                  steadyDurationSec: options.steadyDurationSec,
                  recoveryDurationSec: options.recoveryDurationSec,
                },
                warmupSec: options.steadyWarmupSec,
                scenarios: options.scenarios,
                candidate: ensureCandidate(),
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
          case "gate9": {
            const { runGate9 } = await import("../gates/gate9-steady-cpu.ts");
            gateResults.push(
              await runGate9({
                outDir: options.outDir,
                appBundlePath: options.appBundlePath,
                appMode: options.appMode,
                ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
                ...(options.unfocusedFpsCap !== undefined && {
                  unfocusedFpsCap: options.unfocusedFpsCap,
                }),
                maxLoad: options.maxLoad,
                skipQuietWait: options.skipQuietWait,
              }),
            );
            break;
          }
        }
      }
      return gateResults;
    },
  );

  const report: SuiteReport = {
    schemaVersion: 1,
    host: collectSuiteHostMetadata(options, startedAt, new Date().toISOString(), resolvedCandidate),
    overallVerdict: evaluateSuiteVerdict(results),
    gates: results,
  };
  const markdown = renderSuiteReportMarkdown(report);
  writeFileSync(join(options.outDir, "summary.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(options.outDir, "REPORT.md"), markdown);
  console.log(markdown);
  return report.overallVerdict === "fail" ? 1 : 0;
}

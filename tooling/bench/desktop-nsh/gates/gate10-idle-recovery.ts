// Gate 10: Formal packaged Desktop idle/recovery baseline (ADR-0093, SIGO-1140).
// Runs the ten required scenarios over an isolated core/Host daemon/app stack, measures a
// warm steady-state window per scenario (five minutes idle, one minute recovery), attributes CPU/wakeups/physical memory to
// Dashboard roles + WebKit helpers, records WindowServer/external load separately, and binds
// evidence to candidate commit/package identity.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { waitForCondition, type ScenarioContext } from "../lib/idle-harness.ts";
import {
  runColdWebOpen,
  runDesktopClosedMobileConnected,
  runDisconnectedIdleHostDaemon,
  runForegroundIdleTerminal,
  runHiddenRestoredPane,
  runMenuOnlyDesktop,
} from "../lib/idle-scenarios-idle.ts";
import {
  runActiveMultipane,
  runCoreRestart,
  runHostDaemonRestart,
  runSleepWake,
} from "../lib/idle-scenarios-recovery.ts";
import {
  IDLE_SCENARIO_IDS,
  evaluateGate10,
  idleWindowSec,
  type IdleWindows,
} from "../lib/idle-thresholds.ts";
import type {
  CandidateIdentity,
  Gate10Result,
  IdleScenarioId,
  IdleScenarioResult,
} from "../lib/idle-types.ts";
import { discoverWebKitHelperPids } from "../lib/memory-sampler.ts";
import { mergeQuietMetadata } from "../lib/quiet-guard.ts";
import { buildDesktopIdleReleaseEvidence } from "../lib/release-evidence.ts";

export interface Gate10Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: "release" | "automation";
  readonly daemonBin?: string;
  readonly windows: IdleWindows;
  readonly warmupSec: number;
  readonly scenarios?: readonly IdleScenarioId[];
  readonly candidate: CandidateIdentity;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

type ScenarioRunner = (ctx: ScenarioContext, outDir: string) => Promise<IdleScenarioResult>;

const RUNNERS: Record<IdleScenarioId, ScenarioRunner> = {
  "foreground-idle-terminal": runForegroundIdleTerminal,
  "menu-only-desktop": runMenuOnlyDesktop,
  "disconnected-idle-host-daemon": runDisconnectedIdleHostDaemon,
  "desktop-closed-mobile-connected": runDesktopClosedMobileConnected,
  "hidden-restored-pane": runHiddenRestoredPane,
  "cold-web-open": runColdWebOpen,
  "sleep-wake": runSleepWake,
  "host-daemon-restart": runHostDaemonRestart,
  "core-restart": runCoreRestart,
  "active-multipane": runActiveMultipane,
};

export async function runGate10(options: Gate10Options): Promise<Gate10Result> {
  const outDir = options.outDir;
  mkdirSync(outDir, { recursive: true });
  // WebKit helpers are found by app name, so those of an installed Sigo would be counted too.
  await waitForCondition(
    () => discoverWebKitHelperPids("Sigo").length === 0,
    "every other Sigo app on this Mac to quit (quit it, then run again)",
    10_000,
    500,
  );
  const requestedScenarios = options.scenarios ?? IDLE_SCENARIO_IDS;
  const scenarioResults: IdleScenarioResult[] = [];
  const contextBase = {
    outDir,
    appBundlePath: options.appBundlePath,
    appMode: options.appMode,
    warmupSec: options.warmupSec,
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipQuietWait: options.skipQuietWait }),
  };
  for (const id of IDLE_SCENARIO_IDS) {
    if (!requestedScenarios.includes(id)) continue;
    const durationSec = idleWindowSec(id, options.windows);
    console.error(
      `\n[idle-recovery] === Scenario ${id} (${durationSec}s steady, ${options.warmupSec}s warmup) ===`,
    );
    const raw = await RUNNERS[id]({ ...contextBase, durationSec }, outDir);
    scenarioResults.push(raw);
  }
  const quiet = mergeQuietMetadata(
    scenarioResults.map((scenario) => scenario.measurement.quiet),
    requestedScenarios.includes("active-multipane") ? "flood-aware" : "strict",
  );
  const firstEvaluation = evaluateGate10({ scenarios: scenarioResults, quiet });
  const withVerdicts = scenarioResults.map((scenario) => {
    const evaluation = firstEvaluation.scenarioVerdicts[scenario.scenario];
    const next = structuredClone(scenario);
    next.verdict = evaluation?.verdict ?? "skipped";
    next.reasons = evaluation?.reasons ?? [];
    return next;
  });
  const finalEvaluation = evaluateGate10({ scenarios: withVerdicts, quiet });
  const result: Gate10Result = {
    gate: "gate10-idle-recovery",
    verdict: finalEvaluation.verdict,
    reasons: finalEvaluation.reasons,
    candidate: options.candidate,
    steadyDurationSec: options.windows.steadyDurationSec,
    recoveryDurationSec: options.windows.recoveryDurationSec,
    warmupSec: options.warmupSec,
    requestedScenarios: [...requestedScenarios],
    scenarios: withVerdicts,
    quiet,
  };
  writeFileSync(join(outDir, "gate10.json"), `${JSON.stringify(result, null, 2)}\n`);
  const evidence = buildDesktopIdleReleaseEvidence(result);
  writeFileSync(join(outDir, "release-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  return result;
}

// Canonical ADR-0087 performance gate threshold evaluators (SIGO-1058).
// Each evaluator enforces both the ADR-0087 numeric threshold and the quiet-machine validity rule.
import type {
  AnyGateResult,
  Gate1TargetRun,
  Gate2StartupResult,
  Gate5Result,
  Gate7ScenarioResult,
  Gate8Result,
  Gate9Result,
  QuietMetadata,
  ThroughputScenarioResult,
  Verdict,
} from "./types.ts";

export {
  ADR0093_IDLE_THRESHOLDS,
  IDLE_SCENARIO_IDS,
  evaluateGate10,
  evaluateIdleScenario,
} from "./idle-thresholds.ts";

export const ADR0087_THRESHOLDS = {
  frameBudget120HzMs: 8.3,
  mainThreadMaxCpuPct: 30.0,
  idleMaxFps: 0.5,
  coldStartupBudgetMs: 4_000,
  warmStartupBudgetMs: 2_000,
  oneFrameStall120HzMs: 16.67,
  /** ADR-0111. An empty AppKit window takes 11 ms by the same measure, and 29 ms at worst. */
  switchP95Ms: 50,
  gate7BackendCoreCpuSaturationPct: 300.0,
  gate7ClientPresentBudgetMs: 8.3,
} as const;

export interface GateEvaluation {
  readonly verdict: Verdict;
  readonly reasons: string[];
}

function appendQuietViolations(quiet: QuietMetadata, reasons: string[]): void {
  if (!quiet.valid) {
    for (const violation of quiet.violations) {
      reasons.push(`Quiet-machine rule failed: ${violation}`);
    }
  }
}

/** Gate 1: keystroke-to-photon p50 no worse than Ghostty at 60 Hz and 120 Hz. */
export function evaluateGate1(
  runs: readonly Gate1TargetRun[],
  quiet: QuietMetadata,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(quiet, reasons);

  const byHz = new Map<number, Gate1TargetRun[]>();
  for (const run of runs) {
    const list = byHz.get(run.refreshHz) ?? [];
    list.push(run);
    byHz.set(run.refreshHz, list);
    if (run.latency.n === 0 || run.latency.misses > 0) {
      reasons.push(
        `${run.target} @ ${run.refreshHz} Hz had misses=${run.latency.misses} (hits=${run.latency.n})`,
      );
    }
  }

  if (byHz.size === 0) {
    reasons.push("No Gate 1 latency runs were recorded.");
  }

  for (const [hz, group] of byHz.entries()) {
    const nshImm = group.find((r) => r.target === "nsh-immediate");
    const ghostty = group.find((r) => r.target === "ghostty");
    if (!nshImm) {
      reasons.push(`Missing nsh-immediate measurement at ${hz} Hz.`);
      continue;
    }
    if (ghostty && nshImm.latency.p50Ms > ghostty.latency.p50Ms) {
      reasons.push(
        `At ${hz} Hz, nsh-immediate p50 (${nshImm.latency.p50Ms.toFixed(2)} ms) exceeded Ghostty (${ghostty.latency.p50Ms.toFixed(2)} ms).`,
      );
    }
  }

  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Gate 2 (Startup): cold and warm launch to interactive terminal prompt on packaged Sigo.app. */
export function evaluateGate2Startup(
  params: Pick<
    Gate2StartupResult,
    "coldMedianPromptMs" | "warmMedianPromptMs" | "trials" | "quiet"
  >,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(params.quiet, reasons);

  if (params.trials.length === 0) {
    reasons.push("No startup trials were recorded.");
  }
  if (params.coldMedianPromptMs > ADR0087_THRESHOLDS.coldStartupBudgetMs) {
    reasons.push(
      `Cold launch median (${params.coldMedianPromptMs.toFixed(0)} ms) exceeded ${ADR0087_THRESHOLDS.coldStartupBudgetMs} ms budget.`,
    );
  }
  if (params.warmMedianPromptMs > ADR0087_THRESHOLDS.warmStartupBudgetMs) {
    reasons.push(
      `Warm launch median (${params.warmMedianPromptMs.toFixed(0)} ms) exceeded ${ADR0087_THRESHOLDS.warmStartupBudgetMs} ms budget.`,
    );
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Gate 2 (Throughput): 4 & 12 panes at full output keep p95 <= 8.3 ms, main thread < 30%, idle 0 FPS. */
export function evaluateGate2Throughput(
  scenarios: readonly ThroughputScenarioResult[],
  quiet: QuietMetadata,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(quiet, reasons);

  if (scenarios.length === 0) {
    reasons.push("No Gate 2 throughput scenarios were recorded.");
  }
  for (const s of scenarios) {
    if (s.frameP95Ms > ADR0087_THRESHOLDS.frameBudget120HzMs) {
      reasons.push(
        `${s.scenario}: frame p95 ${s.frameP95Ms.toFixed(2)} ms > ${ADR0087_THRESHOLDS.frameBudget120HzMs} ms`,
      );
    }
    if (s.mainThreadCpuMeanPct >= ADR0087_THRESHOLDS.mainThreadMaxCpuPct) {
      reasons.push(
        `${s.scenario}: main-thread CPU mean ${s.mainThreadCpuMeanPct.toFixed(1)}% >= ${ADR0087_THRESHOLDS.mainThreadMaxCpuPct}%`,
      );
    }
    if (s.idleFpsAfterStop > ADR0087_THRESHOLDS.idleMaxFps) {
      reasons.push(
        `${s.scenario}: post-stop idle FPS ${s.idleFpsAfterStop.toFixed(2)} > ${ADR0087_THRESHOLDS.idleMaxFps}`,
      );
    }
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Gate 5 (Memory): 12 terminals (+ optional Web surface) use less memory than Electron in the same scene. */
export function evaluateGate5(
  params: Pick<Gate5Result, "nsh" | "electronBaseline" | "quiet">,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(params.quiet, reasons);

  if (params.nsh.length === 0) {
    reasons.push("No NSH memory scenes were recorded.");
  }
  if (params.electronBaseline) {
    for (const nshScene of params.nsh) {
      const electronScene = params.electronBaseline.find(
        (e) =>
          e.scene === nshScene.scene || (nshScene.scene === "idle12-web" && e.scene === "idle12"),
      );
      if (!electronScene) continue;
      if (nshScene.medianFootprintMiB >= electronScene.medianFootprintMiB) {
        reasons.push(
          `Scene ${nshScene.scene}: NSH median footprint (${nshScene.medianFootprintMiB.toFixed(1)} MiB) >= Electron (${electronScene.medianFootprintMiB.toFixed(1)} MiB).`,
        );
      }
    }
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/**
 * Gate 7 (Latency under load): with 11 panes at full output, 12th pane p50 stays <= standalone Ghostty.
 * For extreme unthrottled mixed floods where backend `herdr-core` + PTY children saturate host CPU,
 * cleanly separate client-side sub-frame latency (`keyToPresent` / `render p95 <= 8.3 ms`) per SIGO-1066.
 */
export function evaluateGate7(
  scenarios: readonly Gate7ScenarioResult[],
  ghosttyIdleP50Ms: number | undefined,
  quiet: QuietMetadata,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(quiet, reasons);

  if (scenarios.length === 0) {
    reasons.push("No Gate 7 multiplex-load scenarios were recorded.");
  }
  const htop = scenarios.find((s) => s.workload === "htop");
  if (!htop) {
    reasons.push("Missing Gate 7 11-pane htop scenario.");
  }
  for (const s of scenarios) {
    if (s.clientRenderP95Ms > ADR0087_THRESHOLDS.gate7ClientPresentBudgetMs) {
      reasons.push(
        `Gate 7 ${s.workload}: client render p95 ${s.clientRenderP95Ms.toFixed(2)} ms > ${ADR0087_THRESHOLDS.gate7ClientPresentBudgetMs} ms`,
      );
    }
    if (s.workload === "htop") {
      if (s.latency.misses > 0) {
        reasons.push(`Gate 7 htop: ${s.latency.misses} missed key-to-pixel samples.`);
      }
      if (ghosttyIdleP50Ms !== undefined && s.latency.p50Ms > ghosttyIdleP50Ms) {
        reasons.push(
          `Gate 7 htop: 12th pane p50 (${s.latency.p50Ms.toFixed(2)} ms) exceeded standalone Ghostty (${ghosttyIdleP50Ms.toFixed(2)} ms).`,
        );
      }
    } else if (s.workload === "mixed") {
      // Unthrottled cat/seq saturates herdr-core CPU; assert client-side sub-frame budget when isolated.
      if (
        s.clientKeyToPresentP50Ms !== undefined &&
        s.clientKeyToPresentP50Ms > ADR0087_THRESHOLDS.gate7ClientPresentBudgetMs
      ) {
        reasons.push(
          `Gate 7 mixed: client keyToPresent p50 (${s.clientKeyToPresentP50Ms.toFixed(2)} ms) exceeded ${ADR0087_THRESHOLDS.gate7ClientPresentBudgetMs} ms.`,
        );
      }
      if (
        !s.backendCpuIsolated &&
        ghosttyIdleP50Ms !== undefined &&
        s.latency.p50Ms > ghosttyIdleP50Ms
      ) {
        reasons.push(
          `Gate 7 mixed: end-to-end p50 (${s.latency.p50Ms.toFixed(2)} ms) exceeded standalone Ghostty (${ghosttyIdleP50Ms.toFixed(2)} ms) without backend CPU saturation isolation.`,
        );
      }
    }
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Gate 8: live window resize, sigo.divider drag, 0 tearing (windowed & fullscreen), inertial scroll p95 <= 8.3 ms. */
export function evaluateGate8(
  params: Pick<
    Gate8Result,
    "windowResize" | "dividerDrag" | "tearing" | "inertialScroll" | "quiet"
  >,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(params.quiet, reasons);

  if (params.windowResize) {
    const r = params.windowResize;
    if (r.blankFrames > 0 || r.staleFrames > 0) {
      reasons.push(`Window resize audit found blank=${r.blankFrames}, stale=${r.staleFrames}.`);
    }
    if (r.presentP95Ms > ADR0087_THRESHOLDS.frameBudget120HzMs) {
      reasons.push(
        `Window resize present p95 (${r.presentP95Ms.toFixed(2)} ms) > ${ADR0087_THRESHOLDS.frameBudget120HzMs} ms.`,
      );
    }
  }
  if (params.dividerDrag) {
    const d = params.dividerDrag;
    if (d.blankFrames > 0 || d.staleFrames > 0) {
      reasons.push(`Divider drag audit found blank=${d.blankFrames}, stale=${d.staleFrames}.`);
    }
    if (d.dividerSpanPx <= 0) {
      reasons.push("Divider drag audit observed 0 px horizontal divider movement.");
    }
    if (d.presentP95Ms > ADR0087_THRESHOLDS.frameBudget120HzMs) {
      reasons.push(
        `Divider drag present p95 (${d.presentP95Ms.toFixed(2)} ms) > ${ADR0087_THRESHOLDS.frameBudget120HzMs} ms.`,
      );
    }
  }
  for (const tear of params.tearing) {
    if (tear.validBarFrames === 0) {
      reasons.push(`Tearing check ${tear.label} captured 0 valid bar frames.`);
    } else if (tear.tornFrames > 0) {
      reasons.push(`Tearing check ${tear.label} observed ${tear.tornFrames} torn frames.`);
    }
  }
  if (params.inertialScroll) {
    const sc = params.inertialScroll;
    if (sc.presentP95Ms > ADR0087_THRESHOLDS.frameBudget120HzMs) {
      reasons.push(
        `Inertial scroll present p95 (${sc.presentP95Ms.toFixed(2)} ms) > ${ADR0087_THRESHOLDS.frameBudget120HzMs} ms.`,
      );
    }
    if (sc.idleFpsAfterSettle > ADR0087_THRESHOLDS.idleMaxFps) {
      reasons.push(
        `Inertial scroll post-settle idle FPS (${sc.idleFpsAfterSettle.toFixed(2)}) > ${ADR0087_THRESHOLDS.idleMaxFps}.`,
      );
    }
  }
  if (
    !params.windowResize &&
    !params.dividerDrag &&
    params.tearing.length === 0 &&
    !params.inertialScroll
  ) {
    reasons.push("No Gate 8 sub-checks were recorded.");
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Gate 9: no >1-frame QuickJS stalls on divider drag; a click shows its content at once; 12-agent steady CPU time < Electron. */
export function evaluateGate9(
  params: Pick<
    Gate9Result,
    "shellStall" | "switchCheck" | "nshSteady" | "electronSteady" | "quiet"
  >,
): GateEvaluation {
  const reasons: string[] = [];
  appendQuietViolations(params.quiet, reasons);

  if (params.shellStall) {
    if (params.shellStall.stallsOverOneFrame > 0) {
      reasons.push(
        `Shell stall check observed ${params.shellStall.stallsOverOneFrame} stalls exceeding one frame (max divider gap ${params.shellStall.dividerDragFrameGapMaxMs.toFixed(2)} ms).`,
      );
    }
  }
  for (const { name, missed, p95Ms } of params.switchCheck?.switches ?? []) {
    if (missed > 0) reasons.push(`${missed} ${name} clicks never showed their content.`);
    if (p95Ms > ADR0087_THRESHOLDS.switchP95Ms) {
      reasons.push(
        `A ${name} click showed its content after p95 ${p95Ms.toFixed(1)} ms (limit ${ADR0087_THRESHOLDS.switchP95Ms} ms).`,
      );
    }
  }
  if (params.nshSteady && params.electronSteady) {
    if (params.nshSteady.appCpuTimeDeltaSec >= params.electronSteady.appCpuTimeDeltaSec) {
      reasons.push(
        `12-agent steady CPU time: NSH (${params.nshSteady.appCpuTimeDeltaSec.toFixed(2)}s) >= Electron (${params.electronSteady.appCpuTimeDeltaSec.toFixed(2)}s).`,
      );
    }
  } else if (!params.nshSteady && !params.shellStall) {
    reasons.push("No Gate 9 measurements were recorded.");
  }
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Compute overall suite verdict from individual gate results. */
export function evaluateSuiteVerdict(gates: readonly AnyGateResult[]): Verdict {
  if (gates.length === 0) return "skipped";
  if (gates.some((g) => g.verdict === "fail")) return "fail";
  if (gates.some((g) => g.verdict === "warn")) return "warn";
  if (gates.every((g) => g.verdict === "skipped")) return "skipped";
  return "pass";
}

// ADR-0093 idle/recovery gate evaluation (SIGO-1140): engineering targets and zero-tolerance
// constraints for equivalent tray commits, healthy-connection probes, and hidden frame submissions.
import type {
  IdleScenarioId,
  IdleScenarioResult,
  IdleSteadyMeasurement,
  SteadyRoleMetrics,
} from "./idle-types.ts";
import type { QuietMetadata, Verdict } from "./metrics-types.ts";

export const IDLE_SCENARIO_IDS: readonly IdleScenarioId[] = [
  "foreground-idle-terminal",
  "menu-only-desktop",
  "disconnected-idle-host-daemon",
  "desktop-closed-mobile-connected",
  "hidden-restored-pane",
  "cold-web-open",
  "sleep-wake",
  "host-daemon-restart",
  "core-restart",
  "active-multipane",
];

/** Scenarios about staying idle. The other six are about recovering, which shows in a shorter window. */
const LONG_WINDOW_SCENARIOS: ReadonlySet<IdleScenarioId> = new Set([
  "foreground-idle-terminal",
  "menu-only-desktop",
  "disconnected-idle-host-daemon",
  "desktop-closed-mobile-connected",
]);

/** The measuring windows of one Gate 10 run (ADR-0106). */
export interface IdleWindows {
  readonly steadyDurationSec: number;
  readonly recoveryDurationSec: number;
}

export function idleWindowSec(scenario: IdleScenarioId, windows: IdleWindows): number {
  return LONG_WINDOW_SCENARIOS.has(scenario)
    ? windows.steadyDurationSec
    : windows.recoveryDurationSec;
}

export const ADR0093_IDLE_THRESHOLDS = {
  idleCpuPercentMeanTarget: 1.0,
  disconnectedIdleDaemonWakeupsPerMinute: 1.0,
  requiredSteadyDurationSec: 300,
  requiredRecoveryDurationSec: 60,
  extraMenuCommitsBudget: 0,
  periodicLivenessProbesBudget: 0,
  hiddenFrameSubmissionBudget: 0,
  hiddenRenderCountBudget: 0,
  hostDaemonRestartWorstCaseMs: 2_000,
  sleepWakeRecoveryWorstCaseMs: 1_500,
  coreRestartWorstCaseMs: 2_000,
  activeMultipaneFrameP95Ms: 8.3,
  coldWebFirstActionableMaxMs: 4_000,
} as const;

export interface IdleGateLimits {
  readonly desktopCpuPercentMean: number;
  readonly hostDaemonCpuPercentMean: number;
  readonly disconnectedIdleDaemonWakeupsPerMinute: number;
  readonly requiredSteadyDurationSec: number;
  readonly requiredRecoveryDurationSec: number;
  readonly hostDaemonRestartWorstCaseMs: number;
  readonly sleepWakeRecoveryWorstCaseMs: number;
  readonly coreRestartWorstCaseMs: number;
  readonly activeMultipanePresentP95Ms: number;
}

export const DEFAULT_IDLE_GATE_LIMITS: IdleGateLimits = {
  desktopCpuPercentMean: ADR0093_IDLE_THRESHOLDS.idleCpuPercentMeanTarget,
  hostDaemonCpuPercentMean: ADR0093_IDLE_THRESHOLDS.idleCpuPercentMeanTarget,
  disconnectedIdleDaemonWakeupsPerMinute:
    ADR0093_IDLE_THRESHOLDS.disconnectedIdleDaemonWakeupsPerMinute,
  requiredSteadyDurationSec: ADR0093_IDLE_THRESHOLDS.requiredSteadyDurationSec,
  requiredRecoveryDurationSec: ADR0093_IDLE_THRESHOLDS.requiredRecoveryDurationSec,
  hostDaemonRestartWorstCaseMs: ADR0093_IDLE_THRESHOLDS.hostDaemonRestartWorstCaseMs,
  sleepWakeRecoveryWorstCaseMs: ADR0093_IDLE_THRESHOLDS.sleepWakeRecoveryWorstCaseMs,
  coreRestartWorstCaseMs: ADR0093_IDLE_THRESHOLDS.coreRestartWorstCaseMs,
  activeMultipanePresentP95Ms: ADR0093_IDLE_THRESHOLDS.activeMultipaneFrameP95Ms,
};

export function resolveIdleGateLimits(overrides?: Partial<IdleGateLimits>): IdleGateLimits {
  return { ...DEFAULT_IDLE_GATE_LIMITS, ...overrides };
}

export interface IdleGateEvaluation {
  readonly verdict: Verdict;
  readonly reasons: string[];
  readonly scenarioVerdicts: Partial<Record<IdleScenarioId, IdleScenarioEvaluation>>;
}

export interface IdleScenarioEvaluation {
  readonly verdict: Verdict;
  readonly reasons: string[];
}

const DESKTOP_EXPECTED: ReadonlySet<IdleScenarioId> = new Set([
  "foreground-idle-terminal",
  "menu-only-desktop",
  "desktop-closed-mobile-connected",
  "hidden-restored-pane",
  "cold-web-open",
  "sleep-wake",
  "host-daemon-restart",
  "core-restart",
  "active-multipane",
]);

function roleCpuReasons(
  scenario: IdleScenarioId,
  roles: IdleSteadyMeasurement["roles"],
  limits: IdleGateLimits,
): string[] {
  if (scenario === "active-multipane") return [];
  const reasons: string[] = [];
  for (const [label, role, target] of [
    ["Desktop", roles.desktop, limits.desktopCpuPercentMean],
    ["Host daemon", roles.hostDaemon, limits.hostDaemonCpuPercentMean],
  ] as const satisfies readonly (readonly [string, SteadyRoleMetrics, number])[]) {
    if (role.processCount > 0 && role.cpuPercentMean > target) {
      reasons.push(
        `${label} mean CPU ${role.cpuPercentMean.toFixed(2)}% (${role.cpuTimeSec.toFixed(2)}s) exceeded ${target.toFixed(1)}% of one core engineering target.`,
      );
    }
  }
  return reasons;
}

function instrumentationReasons(measurement: IdleSteadyMeasurement): string[] {
  const delta = measurement.instrumentationDelta;
  const reasons: string[] = [];
  if (delta.trayEquivalentCommits > ADR0093_IDLE_THRESHOLDS.extraMenuCommitsBudget) {
    reasons.push(
      `Equal-state menu projections triggered ${delta.trayEquivalentCommits} additional native tray commit(s) (budget ${ADR0093_IDLE_THRESHOLDS.extraMenuCommitsBudget}).`,
    );
  } else if (delta.trayCommits > ADR0093_IDLE_THRESHOLDS.extraMenuCommitsBudget) {
    reasons.push(
      `Native tray committed ${delta.trayCommits} time(s) during an unchanged steady-state window (budget ${ADR0093_IDLE_THRESHOLDS.extraMenuCommitsBudget}).`,
    );
  }
  const probeCount =
    delta.daemonLivenessPolls +
    delta.localConnectProbes +
    delta.connectAttempts +
    delta.helloCalls +
    delta.pingCalls +
    delta.statusCalls +
    delta.diagnosticsCalls +
    delta.coreStateCalls;
  if (probeCount > ADR0093_IDLE_THRESHOLDS.periodicLivenessProbesBudget) {
    reasons.push(
      `Healthy local connection observed ${probeCount} periodic liveness probe(s): livenessPolls=${delta.daemonLivenessPolls}, localConnectProbes=${delta.localConnectProbes}, connectAttempts=${delta.connectAttempts}, hello=${delta.helloCalls}, ping=${delta.pingCalls}, status=${delta.statusCalls}, diagnostics=${delta.diagnosticsCalls}, coreState=${delta.coreStateCalls} (budget ${ADR0093_IDLE_THRESHOLDS.periodicLivenessProbesBudget}).`,
    );
  }
  return reasons;
}

function scenarioSpecificReasons(scenario: IdleScenarioResult, limits: IdleGateLimits): string[] {
  const reasons: string[] = [];
  const id = scenario.scenario;
  const { roles } = scenario.measurement;
  if (roles.hostDaemon.processCount === 0) {
    reasons.push("Host daemon process was not observed during the steady window.");
  }
  if (DESKTOP_EXPECTED.has(id) && roles.desktop.processCount === 0) {
    reasons.push("Desktop process was not observed during the steady window.");
  }
  if (id === "desktop-closed-mobile-connected") {
    const mobile = scenario.mobileConnected;
    if (!mobile) {
      reasons.push(
        "Missing connected Mobile Relay/account client evidence for the window-closed Desktop scenario.",
      );
    } else {
      if (!mobile.desktopWindowClosed) {
        reasons.push(
          "Desktop last workbench window was not closed in desktop-closed-mobile-connected.",
        );
      }
      if (!mobile.desktopProcessRunning) {
        reasons.push(
          "Desktop app process was not kept alive (menu-only) after closing its last window.",
        );
      }
      if (!mobile.relayConnected) {
        reasons.push("Connected Mobile-style Relay/account client was not observed as connected.");
      }
    }
  }
  if (id === "disconnected-idle-host-daemon") {
    const budget = limits.disconnectedIdleDaemonWakeupsPerMinute;
    if (roles.hostDaemon.wakeupsPerMinute > budget) {
      reasons.push(
        `Disconnected idle Host daemon averaged ${roles.hostDaemon.wakeupsPerMinute.toFixed(2)} wakeups/min (${roles.hostDaemon.wakeups} total), budget ${budget}.`,
      );
    }
  }
  if (id === "hidden-restored-pane") {
    const hidden = scenario.hiddenRestore;
    if (!hidden) {
      reasons.push("Missing hidden/restored pane evidence.");
    } else {
      if (
        hidden.hiddenRenderCountDelta > ADR0093_IDLE_THRESHOLDS.hiddenRenderCountBudget ||
        hidden.hiddenFrameSubmissions > ADR0093_IDLE_THRESHOLDS.hiddenFrameSubmissionBudget
      ) {
        reasons.push(
          `Hidden pane rendered ${hidden.hiddenRenderCountDelta} time(s) and submitted ${hidden.hiddenFrameSubmissions} terminal frame(s) while hidden (budget 0).`,
        );
      }
      if (hidden.restoredRenderCountDelta === 0 || !hidden.restoredStateCurrent) {
        reasons.push("Restored pane did not render current terminal state.");
      }
    }
  }
  if (id === "cold-web-open") {
    const web = scenario.coldWebOpen;
    if (!web) {
      reasons.push("Missing cold Web open evidence.");
    } else {
      if (!web.terminalOnlyWebkitUnallocated || web.webkitHelpersBeforeOpen > 0) {
        reasons.push(
          `Terminal-only launch allocated ${web.webkitHelpersBeforeOpen} WebKit helper process(es) before first Web demand (expected 0).`,
        );
      }
      if (web.webkitHelpersAfterOpen === 0) {
        reasons.push("Cold Web open did not allocate a WebKit helper process.");
      }
      if (web.terminalStartupMs <= 0) {
        reasons.push("Cold Web open evidence is missing terminal startup time.");
      }
      if (web.idlePhysicalFootprintMiB <= 0) {
        reasons.push("Cold Web open evidence is missing idle physical memory before open.");
      }
      if (web.firstActionableMs <= 0) {
        reasons.push("Cold Web open evidence is missing first-actionable time.");
      } else if (web.firstActionableMs > ADR0093_IDLE_THRESHOLDS.coldWebFirstActionableMaxMs) {
        reasons.push(
          `Cold Web open first-actionable ${web.firstActionableMs.toFixed(1)} ms exceeded ${ADR0093_IDLE_THRESHOLDS.coldWebFirstActionableMaxMs} ms budget.`,
        );
      }
      if (web.openTabAckMs > web.firstActionableMs) {
        reasons.push(
          `Cold Web open native feedback ack ${web.openTabAckMs.toFixed(1)} ms was not earlier than first-actionable ${web.firstActionableMs.toFixed(1)} ms.`,
        );
      }
    }
  }
  if (id === "sleep-wake" || id === "host-daemon-restart" || id === "core-restart") {
    const recovery = scenario.recovery;
    if (!recovery) {
      reasons.push(`Missing ${id} recovery evidence.`);
    } else {
      if (!recovery.recovered || !recovery.inputRestored || !recovery.stateCurrent) {
        reasons.push(
          `${id} recovery incomplete: recovered=${recovery.recovered}, inputRestored=${recovery.inputRestored}, stateCurrent=${recovery.stateCurrent}.`,
        );
      }
      if (recovery.panesRestored === 0) {
        reasons.push(`${id} recovered with 0 panes restored.`);
      }
      const budgetMs =
        id === "sleep-wake"
          ? limits.sleepWakeRecoveryWorstCaseMs
          : id === "core-restart"
            ? limits.coreRestartWorstCaseMs
            : limits.hostDaemonRestartWorstCaseMs;
      if (recovery.elapsedMs > budgetMs) {
        reasons.push(
          `${id} recovery ${recovery.elapsedMs.toFixed(0)} ms exceeded ADR-0072 worst-case budget ${budgetMs} ms.`,
        );
      }
    }
  }
  if (id === "active-multipane") {
    const active = scenario.activeMultipane;
    if (!active) {
      reasons.push("Missing active multi-pane evidence.");
    } else {
      if (active.renderCountDelta === 0 || active.outputBytes === 0 || active.panes < 2) {
        reasons.push(
          "Active multi-pane scenario did not observe live multi-pane output and renders.",
        );
      }
      if (active.presentP95Ms > limits.activeMultipanePresentP95Ms) {
        reasons.push(
          `Active multi-pane present p95 ${active.presentP95Ms.toFixed(2)} ms exceeded ${limits.activeMultipanePresentP95Ms} ms budget.`,
        );
      }
    }
  }
  return reasons;
}

/** Evaluates a single idle/recovery scenario result against ADR-0093 constraints. */
export function evaluateIdleScenario(
  scenario: IdleScenarioResult,
  overrides?: Partial<IdleGateLimits>,
): IdleScenarioEvaluation {
  const limits = resolveIdleGateLimits(overrides);
  const reasons: string[] = [];
  const requiredSec = idleWindowSec(scenario.scenario, {
    steadyDurationSec: limits.requiredSteadyDurationSec,
    recoveryDurationSec: limits.requiredRecoveryDurationSec,
  });
  if (scenario.measurement.durationSec < requiredSec) {
    reasons.push(
      `Steady window ${scenario.measurement.durationSec.toFixed(1)}s is shorter than required ${requiredSec}s after warm-up.`,
    );
  }
  if (!scenario.measurement.quiet.valid) {
    const detail =
      scenario.measurement.quiet.violations.length > 0
        ? scenario.measurement.quiet.violations.join("; ")
        : "external load exceeded quiet-machine threshold";
    reasons.push(`Invalid noisy measurement; rerun on a quiet machine: ${detail}.`);
  }
  reasons.push(...roleCpuReasons(scenario.scenario, scenario.measurement.roles, limits));
  reasons.push(...instrumentationReasons(scenario.measurement));
  reasons.push(...scenarioSpecificReasons(scenario, limits));
  return { verdict: reasons.length === 0 ? "pass" : "fail", reasons };
}

/** Evaluates the complete ADR-0093 idle/recovery gate result. */
export function evaluateGate10(params: {
  readonly scenarios: readonly IdleScenarioResult[];
  readonly quiet: QuietMetadata;
  readonly requiredScenarios?: readonly IdleScenarioId[];
  readonly limits?: Partial<IdleGateLimits>;
}): IdleGateEvaluation {
  const limits = resolveIdleGateLimits(params.limits);
  const reasons: string[] = [];
  const scenarioVerdicts: Partial<Record<IdleScenarioId, IdleScenarioEvaluation>> = {};
  const required = params.requiredScenarios ?? IDLE_SCENARIO_IDS;
  if (!params.quiet.valid) {
    for (const violation of params.quiet.violations) {
      reasons.push(`Quiet-machine rule failed: ${violation}`);
    }
  }
  const byId = new Map<IdleScenarioId, IdleScenarioResult>();
  for (const scenario of params.scenarios) {
    if (byId.has(scenario.scenario)) {
      reasons.push(`Duplicate idle/recovery scenario result: ${scenario.scenario}.`);
    }
    byId.set(scenario.scenario, scenario);
  }
  for (const id of required) {
    if (!byId.has(id)) {
      reasons.push(`Missing required idle/recovery scenario: ${id}.`);
    }
  }
  for (const [id, scenario] of byId) {
    const evaluation = evaluateIdleScenario(scenario, limits);
    scenarioVerdicts[id] = evaluation;
    for (const reason of evaluation.reasons) {
      reasons.push(`${id}: ${reason}`);
    }
  }
  return {
    verdict: reasons.length === 0 ? "pass" : "fail",
    reasons,
    scenarioVerdicts,
  };
}

import { describe, expect, it } from "vitest";

import {
  ADR0093_IDLE_THRESHOLDS,
  IDLE_SCENARIO_IDS,
  evaluateGate10,
  evaluateIdleScenario,
} from "./idle-thresholds.ts";
import type { IdleScenarioId, IdleScenarioResult, IdleSteadyMeasurement } from "./idle-types.ts";
import type { QuietMetadata } from "./metrics-types.ts";

const QUIET: QuietMetadata = {
  loadBefore: 2.4,
  loadDuringMean: 2.5,
  loadDuringMax: 3.1,
  loadAfter: 2.6,
  sampleCount: 300,
  externalCpuMean: 90,
  externalCpuMax: 160,
  ownCpuMean: 12,
  ownCpuMax: 20,
  ruleMode: "strict",
  valid: true,
  violations: [],
};

const ZERO_ROLE = {
  processCount: 1,
  cpuTimeSec: 0.3,
  cpuPercentMean: 0.2,
  cpuPercentPeak: 0.5,
  wakeups: 2,
  wakeupsPerMinute: 0.4,
  physicalFootprintMiBMean: 100,
  physicalFootprintMiBMax: 105,
  physicalFootprintMiBLatest: 104,
};

function measurement(overrides?: Partial<IdleSteadyMeasurement>): IdleSteadyMeasurement {
  return {
    durationSec: 300,
    warmupSec: 15,
    sampleCount: 301,
    roles: {
      desktop: { ...ZERO_ROLE },
      hostDaemon: {
        ...ZERO_ROLE,
        physicalFootprintMiBMean: 8,
        physicalFootprintMiBMax: 9,
        physicalFootprintMiBLatest: 9,
      },
      core: {
        ...ZERO_ROLE,
        physicalFootprintMiBMean: 10,
        physicalFootprintMiBMax: 11,
        physicalFootprintMiBLatest: 11,
      },
      webkitHelpers: {
        ...ZERO_ROLE,
        processCount: 0,
        cpuTimeSec: 0,
        cpuPercentMean: 0,
        cpuPercentPeak: 0,
        wakeups: 0,
        wakeupsPerMinute: 0,
        physicalFootprintMiBMean: 0,
        physicalFootprintMiBMax: 0,
        physicalFootprintMiBLatest: 0,
      },
      ptyChildren: {
        ...ZERO_ROLE,
        processCount: 0,
        cpuTimeSec: 0,
        cpuPercentMean: 0,
        cpuPercentPeak: 0,
        wakeups: 0,
        wakeupsPerMinute: 0,
        physicalFootprintMiBMean: 0,
        physicalFootprintMiBMax: 0,
        physicalFootprintMiBLatest: 0,
      },
      windowServer: {
        cpuTimeSec: 6,
        cpuPercentMean: 2,
        cpuPercentPeak: 3,
        wakeups: null,
        wakeupsPerMinute: null,
        physicalFootprintMiBMean: null,
        physicalFootprintMiBMax: null,
      },
    },
    external: { cpuPercentMean: 90, cpuPercentMax: 160 },
    instrumentationDelta: {
      trayCommits: 0,
      trayEquivalentCommits: 0,
      trayProjectionFetches: 0,
      periodicSupervisorTicks: 0,
      projectionRefreshes: 0,
      trayProjectionSyncs: 0,
      daemonLivenessPolls: 0,
      localConnectProbes: 0,
      connectAttempts: 0,
      helloCalls: 0,
      pingCalls: 0,
      statusCalls: 0,
      diagnosticsCalls: 0,
      coreStateCalls: 0,
      reconnectRequests: 0,
    },
    quiet: QUIET,
    ...overrides,
  };
}

function scenario(id: IdleScenarioId, overrides?: Partial<IdleScenarioResult>): IdleScenarioResult {
  const base: IdleScenarioResult = {
    scenario: id,
    verdict: "pass",
    reasons: [],
    measurement: measurement(),
  };
  if (id === "disconnected-idle-host-daemon") {
    base.measurement = measurement({
      roles: {
        ...measurement().roles,
        desktop: {
          ...ZERO_ROLE,
          processCount: 0,
          cpuTimeSec: 0,
          cpuPercentMean: 0,
          cpuPercentPeak: 0,
          wakeups: 0,
          wakeupsPerMinute: 0,
          physicalFootprintMiBMean: 0,
          physicalFootprintMiBMax: 0,
          physicalFootprintMiBLatest: 0,
        },
      },
    });
  }
  if (id === "desktop-closed-mobile-connected") {
    base.mobileConnected = {
      desktopWindowClosed: true,
      desktopProcessRunning: true,
      relayConnected: true,
      clientKind: "relay-account-protocol-fixture",
      limitation: "Trusted-device Relay channel fixture, not native Mobile app.",
    };
  }
  if (id === "hidden-restored-pane") {
    base.hiddenRestore = {
      hiddenDurationSec: 3,
      hiddenRenderCountDelta: 0,
      hiddenFrameSubmissions: 0,
      restoredRenderCountDelta: 2,
      restoredStateCurrent: true,
    };
  }
  if (id === "cold-web-open") {
    base.coldWebOpen = {
      firstActionableMs: 420,
      openTabAckMs: 12,
      terminalStartupMs: 2100,
      idlePhysicalFootprintMiB: 132.4,
      webkitHelpersBeforeOpen: 0,
      webkitHelpersAfterOpen: 3,
      terminalOnlyWebkitUnallocated: true,
    };
    base.measurement = measurement();
    base.measurement.roles.webkitHelpers = {
      ...ZERO_ROLE,
      processCount: 3,
      cpuTimeSec: 0.5,
      physicalFootprintMiBMean: 180,
      physicalFootprintMiBMax: 190,
      physicalFootprintMiBLatest: 185,
    };
  }
  if (id === "sleep-wake" || id === "host-daemon-restart" || id === "core-restart") {
    base.recovery = {
      kind: id,
      elapsedMs: 250,
      recovered: true,
      panesRestored: 2,
      inputRestored: true,
      stateCurrent: true,
    };
  }
  if (id === "active-multipane") {
    base.activeMultipane = {
      panes: 12,
      outputBytes: 1_000_000,
      renderCountDelta: 50,
      presentP50Ms: 1.2,
      presentP95Ms: 4.8,
      keyToEchoP50Ms: 1.1,
      keyToEchoP95Ms: 2.4,
    };
    base.measurement = measurement({
      roles: {
        ...measurement().roles,
        desktop: {
          ...ZERO_ROLE,
          cpuTimeSec: 60,
          cpuPercentMean: 20,
          cpuPercentPeak: 45,
          wakeups: 300,
          wakeupsPerMinute: 60,
        },
        hostDaemon: { ...ZERO_ROLE, cpuTimeSec: 20, cpuPercentMean: 7, cpuPercentPeak: 15 },
      },
    });
  }
  return { ...base, ...overrides };
}

function fullSuite(): IdleScenarioResult[] {
  return IDLE_SCENARIO_IDS.map((id) => scenario(id));
}

describe("ADR-0093 idle/recovery gate evaluator", () => {
  it("passes a complete quiet baseline with zero extra commits, probes, and hidden frames", () => {
    const evaluation = evaluateGate10({ scenarios: fullSuite(), quiet: QUIET });
    expect(evaluation.verdict).toBe("pass");
    expect(evaluation.reasons).toEqual([]);
    expect(Object.keys(evaluation.scenarioVerdicts)).toHaveLength(IDLE_SCENARIO_IDS.length);
  });

  it("rejects 0.1.27-style equal-state extra menu commits and periodic health probes", () => {
    const scenarios = fullSuite();
    scenarios[0] = scenario("foreground-idle-terminal");
    scenarios[0].measurement.instrumentationDelta = {
      ...scenarios[0].measurement.instrumentationDelta,
      trayCommits: 1200,
      trayEquivalentCommits: 1200,
      trayProjectionFetches: 1200,
      periodicSupervisorTicks: 1200,
      projectionRefreshes: 1200,
      trayProjectionSyncs: 1200,
      daemonLivenessPolls: 1200,
    };
    const evaluation = evaluateGate10({ scenarios, quiet: QUIET });
    expect(evaluation.verdict).toBe("fail");
    expect(evaluation.reasons.join("\n")).toMatch(/Equal-state menu projections triggered 1200/);
    expect(evaluation.reasons.join("\n")).toMatch(/periodic liveness probe/);
  });

  it("invalidates noisy measurements and requires all ten scenarios", () => {
    const noisy = fullSuite();
    noisy[2] = scenario("disconnected-idle-host-daemon");
    noisy[2].measurement.quiet = {
      ...QUIET,
      loadBefore: 5.4,
      valid: false,
      violations: ["load_before 5.40 exceeded threshold 4.00"],
    };
    const noisyEval = evaluateGate10({ scenarios: noisy, quiet: QUIET });
    expect(noisyEval.verdict).toBe("fail");
    expect(noisyEval.reasons.join("\n")).toMatch(/Invalid noisy measurement; rerun/);

    const missingEval = evaluateGate10({ scenarios: fullSuite().slice(0, 9), quiet: QUIET });
    expect(missingEval.verdict).toBe("fail");
    expect(missingEval.reasons.join("\n")).toMatch(/Missing required idle\/recovery scenario/);

    const gateNoisy = evaluateGate10({
      scenarios: fullSuite(),
      quiet: { ...QUIET, valid: false, violations: ["gate noise"] },
    });
    expect(gateNoisy.verdict).toBe("fail");
  });

  it("enforces idle CPU target, wakeup budget, hidden frames, cold Web allocation, and recovery", () => {
    const cpu = scenario("menu-only-desktop");
    cpu.measurement.roles.desktop.cpuPercentMean = 12.5;
    cpu.measurement.roles.hostDaemon.cpuPercentMean = 2.1;
    const cpuEval = evaluateIdleScenario(cpu);
    expect(cpuEval.verdict).toBe("fail");
    expect(cpuEval.reasons.join("\n")).toMatch(/Desktop mean CPU 12.50%/);
    expect(cpuEval.reasons.join("\n")).toMatch(/Host daemon mean CPU 2.10%/);

    const daemon = scenario("disconnected-idle-host-daemon");
    daemon.measurement.roles.hostDaemon.wakeupsPerMinute = 1.5;
    daemon.measurement.roles.hostDaemon.wakeups = 7;
    expect(evaluateIdleScenario(daemon).reasons.join("\n")).toMatch(/wakeups\/min/);

    const hidden = scenario("hidden-restored-pane");
    hidden.hiddenRestore = {
      ...hidden.hiddenRestore!,
      hiddenRenderCountDelta: 2,
      hiddenFrameSubmissions: 3,
    };
    expect(evaluateIdleScenario(hidden).reasons.join("\n")).toMatch(/Hidden pane rendered/);

    const cold = scenario("cold-web-open");
    cold.coldWebOpen = {
      ...cold.coldWebOpen!,
      webkitHelpersBeforeOpen: 3,
      terminalOnlyWebkitUnallocated: false,
    };
    expect(evaluateIdleScenario(cold).reasons.join("\n")).toMatch(
      /Terminal-only launch allocated 3 WebKit/,
    );
    const missingColdEvidence = scenario("cold-web-open");
    missingColdEvidence.coldWebOpen = {
      ...missingColdEvidence.coldWebOpen!,
      firstActionableMs: 0,
      openTabAckMs: 20,
      terminalStartupMs: 0,
      idlePhysicalFootprintMiB: 0,
    };
    const missingColdReasons = evaluateIdleScenario(missingColdEvidence).reasons.join("\n");
    expect(missingColdReasons).toMatch(/first-actionable/);
    expect(missingColdReasons).toMatch(/terminal startup time/);
    expect(missingColdReasons).toMatch(/idle physical memory/);

    const slowCold = scenario("cold-web-open");
    slowCold.coldWebOpen = {
      ...slowCold.coldWebOpen!,
      firstActionableMs: 4_500,
      openTabAckMs: 12,
    };
    expect(evaluateIdleScenario(slowCold).reasons.join("\n")).toMatch(
      /first-actionable 4500\.0 ms exceeded 4000 ms budget/,
    );

    const lateFeedback = scenario("cold-web-open");
    lateFeedback.coldWebOpen = {
      ...lateFeedback.coldWebOpen!,
      firstActionableMs: 420,
      openTabAckMs: 500,
    };
    expect(evaluateIdleScenario(lateFeedback).reasons.join("\n")).toMatch(
      /native feedback ack 500\.0 ms was not earlier than first-actionable 420\.0 ms/,
    );

    const restart = scenario("host-daemon-restart");
    restart.recovery = { ...restart.recovery!, elapsedMs: 2_500, recovered: false };
    const restartReasons = evaluateIdleScenario(restart).reasons.join("\n");
    expect(restartReasons).toMatch(/recovery incomplete/);
    expect(restartReasons).toMatch(/worst-case budget/);

    const short = scenario("foreground-idle-terminal");
    short.measurement.durationSec = 30;
    expect(evaluateIdleScenario(short).reasons.join("\n")).toMatch(/shorter than required 300s/);
    // One minute is enough to see a recovery, not to see that nothing wakes up.
    const recovery = scenario("core-restart");
    recovery.measurement.durationSec = 60;
    expect(evaluateIdleScenario(recovery).verdict).toBe("pass");
    recovery.measurement.durationSec = 59;
    expect(evaluateIdleScenario(recovery).reasons.join("\n")).toMatch(/shorter than required 60s/);

    const active = scenario("active-multipane");
    expect(active.measurement.roles.desktop.cpuPercentMean).toBeGreaterThan(
      ADR0093_IDLE_THRESHOLDS.idleCpuPercentMeanTarget,
    );
    expect(evaluateIdleScenario(active).verdict).toBe("pass");
    active.activeMultipane = { ...active.activeMultipane!, presentP95Ms: 9.5 };
    expect(evaluateIdleScenario(active).reasons.join("\n")).toMatch(/present p95/);
  });

  it("requires genuine last-window close and connected Relay mobile-style evidence", () => {
    const scenarioResult = scenario("desktop-closed-mobile-connected");
    expect(evaluateIdleScenario(scenarioResult).verdict).toBe("pass");

    const missing = scenario("desktop-closed-mobile-connected");
    delete missing.mobileConnected;
    expect(evaluateIdleScenario(missing).reasons.join("\n")).toMatch(
      /Missing connected Mobile Relay\/account client evidence/,
    );

    const notClosed = scenario("desktop-closed-mobile-connected");
    notClosed.mobileConnected = {
      ...notClosed.mobileConnected!,
      desktopWindowClosed: false,
      desktopProcessRunning: false,
      relayConnected: false,
    };
    const reasons = evaluateIdleScenario(notClosed).reasons.join("\n");
    expect(reasons).toMatch(/last workbench window was not closed/);
    expect(reasons).toMatch(/was not kept alive/);
    expect(reasons).toMatch(/not observed as connected/);
  });

  it("applies signed-off release limits and ADR-0072 recovery budgets per scenario", () => {
    const cpu = scenario("foreground-idle-terminal");
    cpu.measurement.roles.desktop.cpuPercentMean = 0.6;
    cpu.measurement.roles.hostDaemon.cpuPercentMean = 0.7;
    expect(evaluateIdleScenario(cpu, { desktopCpuPercentMean: 0.5 }).reasons.join("\n")).toMatch(
      /Desktop mean CPU 0.60%/,
    );
    expect(
      evaluateIdleScenario(cpu, {
        desktopCpuPercentMean: 1,
        hostDaemonCpuPercentMean: 0.65,
      }).reasons.join("\n"),
    ).toMatch(/Host daemon mean CPU 0.70%/);

    const sleep = scenario("sleep-wake");
    sleep.recovery = { ...sleep.recovery!, elapsedMs: 1_900 };
    expect(
      evaluateIdleScenario(sleep, { sleepWakeRecoveryWorstCaseMs: 1_500 }).reasons.join("\n"),
    ).toMatch(/sleep-wake recovery 1900 ms exceeded ADR-0072 worst-case budget 1500 ms/);

    const core = scenario("core-restart");
    core.recovery = { ...core.recovery!, elapsedMs: 2_600 };
    expect(
      evaluateIdleScenario(core, { coreRestartWorstCaseMs: 2_000 }).reasons.join("\n"),
    ).toMatch(/core-restart recovery 2600 ms exceeded ADR-0072 worst-case budget 2000 ms/);

    const active = scenario("active-multipane");
    active.activeMultipane = { ...active.activeMultipane!, presentP95Ms: 7.5 };
    expect(
      evaluateIdleScenario(active, { activeMultipanePresentP95Ms: 5 }).reasons.join("\n"),
    ).toMatch(/present p95 7.50 ms exceeded 5 ms budget/);
  });
});

import { IDLE_SCENARIO_IDS, evaluateGate10 } from "../bench/desktop-nsh/lib/idle-thresholds.ts";
// Deterministic fixtures for ADR-0093 / SIGO-1144 release-evidence unit tests.
import type {
  CandidateIdentity,
  Gate10Result,
  IdleScenarioId,
  IdleScenarioResult,
  IdleSteadyMeasurement,
} from "../bench/desktop-nsh/lib/idle-types.ts";
import type { QuietMetadata } from "../bench/desktop-nsh/lib/metrics-types.ts";

export const IDLE_RELEASE_TEST_COMMIT = "a".repeat(40);
export const IDLE_RELEASE_TEST_PACKAGE_DIGEST = "e".repeat(64);
export const IDLE_RELEASE_TEST_VERSION = "0.1.27";

export const IDLE_RELEASE_TEST_QUIET: QuietMetadata = {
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

const EMPTY_ROLE = {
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
};

export function makeIdleSteadyMeasurement(
  overrides: Partial<IdleSteadyMeasurement> = {},
): IdleSteadyMeasurement {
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
      webkitHelpers: { ...EMPTY_ROLE },
      ptyChildren: { ...EMPTY_ROLE },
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
    quiet: { ...IDLE_RELEASE_TEST_QUIET },
    ...overrides,
  };
}

export function makeCandidateIdentity(
  overrides: Partial<CandidateIdentity> = {},
): CandidateIdentity {
  const base: CandidateIdentity = {
    repoHead: IDLE_RELEASE_TEST_COMMIT,
    candidateCommit: IDLE_RELEASE_TEST_COMMIT,
    commitMatchesRepo: true,
    commitExplicit: true,
    gitDirty: false,
    packageVersion: IDLE_RELEASE_TEST_VERSION,
    packageBuild: "42",
    packageVersionSource: "info-plist",
    appMode: "automation",
    appBundle: "/tmp/Sigo.app",
    appExecutable: "/tmp/Sigo.app/Contents/MacOS/Sigo",
    appExecutableDigestSha256: "c".repeat(64),
    appBundleDigestSha256: "d".repeat(64),
    packageDigestSha256: IDLE_RELEASE_TEST_PACKAGE_DIGEST,
    packageDigestSource: "archive",
    packageArchivePath: "/tmp/Sigo-0.1.27-macos-aarch64.tar.gz",
    packageArchiveBytes: 1234,
    packageDigestExplicit: true,
    runner: {
      machine: "Mac14,6",
      chip: "Apple M2 Max",
      os: "macOS 27.2.1 (26B131)",
      hcVersion: "hc 0.1.23",
      nodeVersion: "v26.3.1",
      arch: "arm64",
    },
    capturedAt: "2026-12-21T00:00:00.000Z",
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    signedPackage:
      overrides.signedPackage !== undefined
        ? overrides.signedPackage
        : {
            verified: true,
            manifestCommit: merged.candidateCommit,
            manifestVersion: merged.packageVersion,
            manifestTag: `desktop-v${merged.packageVersion}`,
            archiveName: `Sigo-${merged.packageVersion}-macos-aarch64.tar.gz`,
            archiveSha256: merged.packageDigestSha256,
            appBundleDigestSha256: "1".repeat(64),
            appExecutableDigestSha256: "2".repeat(64),
            daemonExecutableDigestSha256: "3".repeat(64),
            measuredDaemonExecutableDigestSha256: "3".repeat(64),
          },
  };
}

export function makeIdleScenario(
  id: IdleScenarioId,
  overrides: Partial<IdleScenarioResult> = {},
): IdleScenarioResult {
  const base: IdleScenarioResult = {
    scenario: id,
    verdict: "pass",
    reasons: [],
    measurement: makeIdleSteadyMeasurement(),
  };
  if (id === "disconnected-idle-host-daemon") {
    base.measurement = makeIdleSteadyMeasurement({
      roles: {
        ...makeIdleSteadyMeasurement().roles,
        desktop: { ...EMPTY_ROLE },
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
    base.measurement = makeIdleSteadyMeasurement();
    base.measurement.roles.webkitHelpers = {
      ...ZERO_ROLE,
      processCount: 3,
      cpuTimeSec: 0.5,
      physicalFootprintMiBMean: 180,
      physicalFootprintMiBMax: 190,
      physicalFootprintMiBLatest: 185,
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
    base.measurement = makeIdleSteadyMeasurement({
      roles: {
        ...makeIdleSteadyMeasurement().roles,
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
  return {
    ...base,
    ...overrides,
    ...(overrides.measurement === undefined && base.measurement
      ? { measurement: base.measurement }
      : {}),
  };
}

export function makeGate10Fixture(
  overrides: {
    readonly scenarios?: readonly IdleScenarioResult[];
    readonly quiet?: QuietMetadata;
    readonly candidate?: CandidateIdentity;
    readonly steadyDurationSec?: number;
    readonly warmupSec?: number;
  } = {},
): Gate10Result {
  const scenarios = overrides.scenarios ?? IDLE_SCENARIO_IDS.map((id) => makeIdleScenario(id));
  const quiet = overrides.quiet ?? { ...IDLE_RELEASE_TEST_QUIET };
  const evaluation = evaluateGate10({
    scenarios,
    quiet,
    requiredScenarios: IDLE_SCENARIO_IDS,
  });
  const scenariosWithVerdicts: IdleScenarioResult[] = [];
  for (const scenario of scenarios) {
    const verdict = evaluation.scenarioVerdicts[scenario.scenario];
    scenariosWithVerdicts.push({
      ...scenario,
      verdict: verdict?.verdict ?? "skipped",
      reasons: verdict?.reasons ?? [],
    });
  }
  return {
    gate: "gate10-idle-recovery",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    candidate: overrides.candidate ?? makeCandidateIdentity(),
    steadyDurationSec: overrides.steadyDurationSec ?? 300,
    recoveryDurationSec: 60,
    warmupSec: overrides.warmupSec ?? 15,
    requestedScenarios: [...IDLE_SCENARIO_IDS],
    scenarios: scenariosWithVerdicts,
    quiet,
  };
}

export function makePendingIdleReleasePolicy(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    policyId: "adr-0093-desktop-idle-release-gate",
    engineeringTargets: {
      desktopCpuPercentMean: 1,
      hostDaemonCpuPercentMean: 1,
    },
    requiredReferenceRuns: 3,
    requiredSteadyDurationSec: 300,
    requiredRecoveryDurationSec: 60,
    status: "pending-reference-signoff",
    releaseLimits: null,
    referenceRunner: null,
    signoff: {
      signedOffAt: null,
      referenceRuns: [],
    },
    ...overrides,
  };
}

export function makeIdleReleaseLimits(overrides: Record<string, unknown> = {}) {
  return {
    desktopCpuPercentMean: 1,
    hostDaemonCpuPercentMean: 1,
    disconnectedIdleDaemonWakeupsPerMinute: 1,
    hostDaemonRestartWorstCaseMs: 2_000,
    sleepWakeRecoveryWorstCaseMs: 1_500,
    coreRestartWorstCaseMs: 2_000,
    activeMultipanePresentP95Ms: 8.3,
    ...overrides,
  };
}

export function makeReferenceRunSummary(index = 1) {
  return {
    evidenceSha256: String(index).repeat(64).slice(0, 64),
    candidateCommit: IDLE_RELEASE_TEST_COMMIT,
    packageVersion: IDLE_RELEASE_TEST_VERSION,
    packageDigestSha256: IDLE_RELEASE_TEST_PACKAGE_DIGEST,
    recordedAt: "2026-12-21T00:00:00.000Z",
    steadyDurationSec: 300,
    recoveryDurationSec: 60,
    quietValid: true,
    observed: {
      desktopCpuPercentMeanMax: 0.42,
      hostDaemonCpuPercentMeanMax: 0.31,
      disconnectedIdleDaemonWakeupsPerMinuteMax: 0.4,
      hostDaemonRestartElapsedMsMax: 250,
      sleepWakeElapsedMsMax: 250,
      coreRestartElapsedMsMax: 250,
      activeMultipanePresentP95MsMax: 4.8,
    },
  };
}

export function makeSignedOffIdleReleasePolicy(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    policyId: "adr-0093-desktop-idle-release-gate",
    engineeringTargets: {
      desktopCpuPercentMean: 1,
      hostDaemonCpuPercentMean: 1,
    },
    requiredReferenceRuns: 3,
    requiredSteadyDurationSec: 300,
    requiredRecoveryDurationSec: 60,
    status: "signed-off",
    releaseLimits: makeIdleReleaseLimits(),
    referenceRunner: {
      machine: "Mac14,6",
      chip: "Apple M2 Max",
      os: "macOS 27.2.1 (26B131)",
      hcVersion: "hc 0.1.23",
      nodeVersion: "v26.3.1",
      arch: "arm64",
    },
    signoff: {
      signedOffAt: "2026-12-21T00:00:00.000Z",
      referenceRuns: [
        makeReferenceRunSummary(1),
        makeReferenceRunSummary(2),
        makeReferenceRunSummary(3),
      ],
    },
    ...overrides,
  };
}

export function makeGate10FixtureInputs() {
  return {
    commit: IDLE_RELEASE_TEST_COMMIT,
    version: IDLE_RELEASE_TEST_VERSION,
    packageDigestSha256: IDLE_RELEASE_TEST_PACKAGE_DIGEST,
  };
}

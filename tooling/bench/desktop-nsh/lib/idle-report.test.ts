import { describe, expect, it } from "vitest";

import { evaluateGate10, IDLE_SCENARIO_IDS } from "./idle-thresholds.ts";
import type { Gate10Result, IdleScenarioResult } from "./idle-types.ts";
import { renderSuiteReportMarkdown } from "./report.ts";
import {
  anyGateResultSchema,
  gate10ResultSchema,
  suiteHostMetadataSchema,
  suiteReportSchema,
} from "./types.ts";

const QUIET = {
  loadBefore: 2.4,
  loadDuringMean: 2.5,
  loadDuringMax: 3.1,
  loadAfter: 2.6,
  sampleCount: 300,
  externalCpuMean: 90,
  externalCpuMax: 160,
  ownCpuMean: 12,
  ownCpuMax: 20,
  ruleMode: "strict" as const,
  valid: true,
  violations: [],
};

const ROLE = {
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

const INSTRUMENTATION = {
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
};

const MEASUREMENT = {
  durationSec: 300,
  warmupSec: 15,
  sampleCount: 301,
  roles: {
    desktop: ROLE,
    hostDaemon: { ...ROLE, physicalFootprintMiBMean: 8 },
    core: { ...ROLE, physicalFootprintMiBMean: 10 },
    webkitHelpers: {
      ...ROLE,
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
      ...ROLE,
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
  instrumentationDelta: INSTRUMENTATION,
  quiet: QUIET,
};

const CANDIDATE = {
  repoHead: "a".repeat(40),
  candidateCommit: "a".repeat(40),
  commitMatchesRepo: true,
  commitExplicit: true,
  gitDirty: false,
  packageVersion: "0.1.27",
  packageBuild: "42",
  packageVersionSource: "info-plist" as const,
  appMode: "automation" as const,
  appBundle: "/Applications/Sigo.app",
  appExecutable: "/Applications/Sigo.app/Contents/MacOS/Sigo",
  appExecutableDigestSha256: "c".repeat(64),
  appBundleDigestSha256: "d".repeat(64),
  packageDigestSha256: "e".repeat(64),
  packageDigestSource: "archive" as const,
  packageArchivePath: "/tmp/Sigo-0.1.27-macos-aarch64.tar.gz",
  packageArchiveBytes: 1234,
  packageDigestExplicit: true,
  runner: {
    machine: "Mac14,6",
    chip: "Apple M2 Max",
    os: "macOS 27.2.1 (26B131)",
    hcVersion: "hc 0.1.23",
    nodeVersion: "v24.0.0",
    arch: "arm64",
  },
  capturedAt: "2026-12-21T00:00:00.000Z",
};

function makeGate10() {
  const scenarios: Gate10Result["scenarios"] = IDLE_SCENARIO_IDS.map((id): IdleScenarioResult => ({
    scenario: id,
    verdict: "pass" as const,
    reasons: [],
    measurement:
      id === "disconnected-idle-host-daemon"
        ? {
            ...MEASUREMENT,
            roles: {
              ...MEASUREMENT.roles,
              desktop: {
                ...ROLE,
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
          }
        : MEASUREMENT,
    ...(id === "desktop-closed-mobile-connected"
      ? {
          mobileConnected: {
            desktopWindowClosed: true,
            desktopProcessRunning: true,
            relayConnected: true,
            clientKind: "relay-account-protocol-fixture",
            limitation: "Trusted-device Relay channel fixture, not native Mobile app.",
          },
        }
      : {}),
    ...(id === "cold-web-open"
      ? {
          coldWebOpen: {
            firstActionableMs: 420,
            openTabAckMs: 12,
            terminalStartupMs: 2100,
            idlePhysicalFootprintMiB: 132.4,
            webkitHelpersBeforeOpen: 0,
            webkitHelpersAfterOpen: 3,
            terminalOnlyWebkitUnallocated: true,
          },
        }
      : {}),
    ...(id === "hidden-restored-pane"
      ? {
          hiddenRestore: {
            hiddenDurationSec: 300,
            hiddenRenderCountDelta: 0,
            hiddenFrameSubmissions: 0,
            restoredRenderCountDelta: 2,
            restoredStateCurrent: true,
          },
        }
      : {}),
    ...(id === "active-multipane"
      ? {
          activeMultipane: {
            panes: 12,
            outputBytes: 1_000_000,
            renderCountDelta: 50,
            presentP50Ms: 1.2,
            presentP95Ms: 4.8,
            keyToEchoP50Ms: 1.1,
            keyToEchoP95Ms: 2.4,
          },
        }
      : {}),
    ...(id === "sleep-wake" || id === "host-daemon-restart" || id === "core-restart"
      ? {
          recovery: {
            kind: id,
            elapsedMs: 250,
            recovered: true,
            panesRestored: 2,
            inputRestored: true,
            stateCurrent: true,
          },
        }
      : {}),
  }));
  const evaluation = evaluateGate10({ scenarios, quiet: QUIET });
  return gate10ResultSchema.parse({
    gate: "gate10-idle-recovery",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    candidate: CANDIDATE,
    steadyDurationSec: 300,
    recoveryDurationSec: 60,
    warmupSec: 15,
    requestedScenarios: IDLE_SCENARIO_IDS,
    scenarios,
    quiet: QUIET,
  });
}

describe("Gate 10 idle/recovery report and schema", () => {
  it("renders candidate binding, per-role attribution, and scenario evidence", () => {
    const gate = makeGate10();
    expect(gate.verdict).toBe("pass");
    expect(anyGateResultSchema.parse(gate).gate).toBe("gate10-idle-recovery");
    const report = suiteReportSchema.parse({
      schemaVersion: 1,
      host: {
        machine: "Mac14,6",
        chip: "Apple M2 Max",
        os: "macOS 27.2.1 (26B131)",
        hcVersion: "hc 0.1.23",
        sigoCommit: "aaaaaaa",
        appBundle: "/Applications/Sigo.app",
        appMode: "automation",
        displays: [],
        candidate: CANDIDATE,
        startedAt: "2026-12-21T00:00:00.000Z",
        finishedAt: "2026-12-21T00:10:00.000Z",
      },
      overallVerdict: "pass",
      gates: [gate],
    });
    const md = renderSuiteReportMarkdown(report);
    expect(md).toContain("Gate 10: Formal Idle/Recovery Baseline");
    expect(md).toContain("0.1.27");
    expect(md).toContain("e".repeat(64));
    expect(md).toContain("foreground-idle-terminal");
    expect(md).toContain("cold Web first-actionable 420.0 ms");
    expect(md).toContain("tray commits=0 (equivalent=0");
    expect(md).toContain("Host daemon");
  });

  it("keeps host schema backward compatible without candidate metadata", () => {
    const host = suiteHostMetadataSchema.parse({
      machine: "Mac14,6",
      chip: "Apple M2 Max",
      os: "macOS 27.2.1 (26B131)",
      hcVersion: "hc 0.1.23",
      sigoCommit: "abc1234",
      appBundle: "/Applications/Sigo.app/MacOS/Sigo",
      appMode: "release",
      displays: [],
      startedAt: "2026-12-21T00:00:00.000Z",
      finishedAt: "2026-12-21T00:00:01.000Z",
    });
    expect(host.candidate).toBeUndefined();
  });
});

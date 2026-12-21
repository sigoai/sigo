import { describe, expect, it } from "vitest";

import { computeInstrumentationDelta, runtimeMetricsSnapshotSchema } from "./runtime-metrics.ts";

const base = runtimeMetricsSnapshotSchema.parse({
  tray: { commits: 10, equivalentCommits: 8, projectionFetches: 12 },
  desktop: {
    periodicSupervisorTicks: 100,
    projectionRefreshes: 100,
    trayProjectionSyncs: 100,
    daemonLivenessPolls: 100,
    localConnectProbes: 0,
  },
  environment: {
    connectAttempts: 1,
    helloCalls: 1,
    pingCalls: 0,
    statusCalls: 2,
    diagnosticsCalls: 0,
    coreStateCalls: 2,
    reconnectRequests: 0,
  },
});

describe("runtime metrics deltas", () => {
  it("computes exact deltas for tray commits and periodic probes", () => {
    const after = runtimeMetricsSnapshotSchema.parse({
      tray: { commits: 14, equivalentCommits: 12, projectionFetches: 16 },
      desktop: {
        periodicSupervisorTicks: 108,
        projectionRefreshes: 108,
        trayProjectionSyncs: 108,
        daemonLivenessPolls: 108,
        localConnectProbes: 2,
      },
      environment: {
        connectAttempts: 2,
        helloCalls: 2,
        pingCalls: 1,
        statusCalls: 4,
        diagnosticsCalls: 1,
        coreStateCalls: 4,
        reconnectRequests: 1,
      },
    });
    const delta = computeInstrumentationDelta(base, after);
    expect(delta.trayCommits).toBe(4);
    expect(delta.trayEquivalentCommits).toBe(4);
    expect(delta.trayProjectionFetches).toBe(4);
    expect(delta.periodicSupervisorTicks).toBe(8);
    expect(delta.projectionRefreshes).toBe(8);
    expect(delta.trayProjectionSyncs).toBe(8);
    expect(delta.daemonLivenessPolls).toBe(8);
    expect(delta.localConnectProbes).toBe(2);
    expect(delta.pingCalls).toBe(1);
    expect(delta.statusCalls).toBe(2);
    expect(delta.diagnosticsCalls).toBe(1);
    expect(delta.coreStateCalls).toBe(2);
    expect(delta.reconnectRequests).toBe(1);
  });

  it("clamps counter resets to zero", () => {
    const delta = computeInstrumentationDelta(base, base);
    expect(Object.values(delta).every((value) => value === 0)).toBe(true);
  });
});

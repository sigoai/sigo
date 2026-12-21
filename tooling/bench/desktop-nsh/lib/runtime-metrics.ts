// Typed automation snapshot and delta helpers for Desktop runtime measurement hooks (SIGO-1140).
import { z } from "zod";

import type { InstrumentationDelta } from "./idle-types.ts";

export const runtimeMetricsSnapshotSchema = z.object({
  tray: z.object({
    commits: z.number().int().nonnegative(),
    equivalentCommits: z.number().int().nonnegative(),
    projectionFetches: z.number().int().nonnegative(),
  }),
  desktop: z.object({
    periodicSupervisorTicks: z.number().int().nonnegative(),
    projectionRefreshes: z.number().int().nonnegative(),
    trayProjectionSyncs: z.number().int().nonnegative(),
    daemonLivenessPolls: z.number().int().nonnegative(),
    localConnectProbes: z.number().int().nonnegative(),
  }),
  environment: z.object({
    connectAttempts: z.number().int().nonnegative(),
    helloCalls: z.number().int().nonnegative(),
    pingCalls: z.number().int().nonnegative(),
    statusCalls: z.number().int().nonnegative(),
    diagnosticsCalls: z.number().int().nonnegative(),
    coreStateCalls: z.number().int().nonnegative(),
    reconnectRequests: z.number().int().nonnegative(),
  }),
});
export type RuntimeMetricsSnapshot = z.infer<typeof runtimeMetricsSnapshotSchema>;

export const ZERO_INSTRUMENTATION_DELTA: InstrumentationDelta = {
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

function delta(after: number, before: number): number {
  return Math.max(0, after - before);
}

/** Computes non-negative instrumentation deltas across one measured window. */
export function computeInstrumentationDelta(
  before: RuntimeMetricsSnapshot,
  after: RuntimeMetricsSnapshot,
): InstrumentationDelta {
  return {
    trayCommits: delta(after.tray.commits, before.tray.commits),
    trayEquivalentCommits: delta(after.tray.equivalentCommits, before.tray.equivalentCommits),
    trayProjectionFetches: delta(after.tray.projectionFetches, before.tray.projectionFetches),
    periodicSupervisorTicks: delta(
      after.desktop.periodicSupervisorTicks,
      before.desktop.periodicSupervisorTicks,
    ),
    projectionRefreshes: delta(
      after.desktop.projectionRefreshes,
      before.desktop.projectionRefreshes,
    ),
    trayProjectionSyncs: delta(
      after.desktop.trayProjectionSyncs,
      before.desktop.trayProjectionSyncs,
    ),
    daemonLivenessPolls: delta(
      after.desktop.daemonLivenessPolls,
      before.desktop.daemonLivenessPolls,
    ),
    localConnectProbes: delta(after.desktop.localConnectProbes, before.desktop.localConnectProbes),
    connectAttempts: delta(after.environment.connectAttempts, before.environment.connectAttempts),
    helloCalls: delta(after.environment.helloCalls, before.environment.helloCalls),
    pingCalls: delta(after.environment.pingCalls, before.environment.pingCalls),
    statusCalls: delta(after.environment.statusCalls, before.environment.statusCalls),
    diagnosticsCalls: delta(
      after.environment.diagnosticsCalls,
      before.environment.diagnosticsCalls,
    ),
    coreStateCalls: delta(after.environment.coreStateCalls, before.environment.coreStateCalls),
    reconnectRequests: delta(
      after.environment.reconnectRequests,
      before.environment.reconnectRequests,
    ),
  };
}

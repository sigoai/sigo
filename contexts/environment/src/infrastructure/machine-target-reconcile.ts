import {
  normalizeMachineTargetState,
  type CoreMachine,
  type MachineTargetStatus,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type {
  HostSchedule,
  MachineIdentityMismatchEvent,
  MachineSyncReason,
  TrackedMachine,
} from "./machine-target-types.ts";
import { statusesForHost } from "./machine-target-types.ts";

export interface MachineReconcileHost {
  now(): number;
  emitDiagnostic(event: CoreLogRecordInput): void;
  identityMismatch(event: MachineIdentityMismatchEvent): void;
  pushToProjection(host: HostSchedule, recoveredIds: readonly string[]): void;
  syncHostTerminals(path: string): Promise<unknown>;
}

export function reconcileMachines(
  context: MachineReconcileHost,
  host: HostSchedule,
  incoming: readonly CoreMachine[],
  reason: MachineSyncReason,
): MachineTargetStatus[] {
  const now = context.now();
  const valid = incoming.filter(
    (machine) => machine.name.length > 0 && !machine.name.includes("/"),
  );

  // When the same permanent ID appears via multiple entries, pick a representative (connected preferred).
  const groupedById = new Map<string, CoreMachine[]>();
  const mismatchedNames = new Set<string>();
  const mismatchEvents: MachineIdentityMismatchEvent[] = [];

  for (const machine of valid) {
    const boundId = host.nameBindings.get(machine.name);
    if (boundId !== undefined && boundId !== machine.id) {
      // Permanent identity verification failed: same-address/name Machine target returned a different permanent ID; refuse to bind old target to new core.
      mismatchedNames.add(machine.name);
      host.blockedNames.add(machine.name);
      const existing = host.trackedById.get(boundId);
      if (existing) {
        const firstMismatch = !existing.identityLocked || existing.actualId !== machine.id;
        existing.identityLocked = true;
        existing.state = "identity_mismatch";
        existing.rawState = "identity_mismatch";
        existing.freshness = "stale";
        existing.since = existing.since ?? now;
        existing.why =
          "Remote machine permanent identity changed; refused to bind the new core at the same address.";
        existing.expectedId = boundId;
        existing.actualId = machine.id;
        if (firstMismatch) {
          context.emitDiagnostic({
            kind: "unreachable",
            scope: "machine_target",
            stage: "identity",
            code: "identity_changed",
            outcome: "identity_changed",
            sockets: [host.path],
            generation: host.sessionGeneration,
          });
          mismatchEvents.push({
            path: host.path,
            sourceCoreId: host.coreId,
            machineName: machine.name,
            expectedId: boundId,
            actualId: machine.id,
            at: now,
          });
        }
      }
      continue;
    }

    const list = groupedById.get(machine.id) ?? [];
    list.push(machine);
    groupedById.set(machine.id, list);
  }

  const recoveredIds: string[] = [];
  const seenIds = new Set<string>();

  for (const [id, entries] of groupedById) {
    seenIds.add(id);
    // Coalesce multiple entries sharing the same permanent ID: prefer a connected entry while preserving declaration order.
    const chosen = entries.find((item) => item.state === "connected") ?? entries[0]!;
    for (const entry of entries) {
      host.nameBindings.set(entry.name, id);
      if (!mismatchedNames.has(entry.name)) {
        host.blockedNames.delete(entry.name);
      }
    }

    const normalized = normalizeMachineTargetState(chosen.state);
    const existing = host.trackedById.get(id);

    if (!existing) {
      const record: TrackedMachine = {
        id,
        name: chosen.name,
        state: normalized,
        rawState: chosen.state,
        freshness: normalized === "connected" ? "fresh" : "stale",
        since: normalized === "connected" ? null : (chosen.since_ms ?? now),
        why: chosen.why,
        host: chosen.host,
        version: chosen.version,
        generation: normalized === "connected" ? 1 : 0,
        lastSyncedAt: normalized === "connected" ? now : null,
        identityLocked: false,
        expectedId: undefined,
        actualId: undefined,
        lastMachine: chosen,
        entries: [...entries],
      };
      host.trackedById.set(id, record);
      continue;
    }

    // Keep the old target locked if its same-address entry just hit identity mismatch and no healthy entry exists; never recover it.
    if (existing.identityLocked && mismatchedNames.has(existing.name)) {
      continue;
    }

    const previousState = existing.state;
    const recovered = previousState !== "connected" && normalized === "connected";
    const dropped = previousState === "connected" && normalized !== "connected";

    existing.name = chosen.name;
    existing.state = normalized;
    existing.rawState = chosen.state;
    existing.host = chosen.host;
    existing.version = chosen.version;
    existing.lastMachine = chosen;
    existing.entries = [...entries];
    existing.identityLocked = false;
    existing.expectedId = undefined;
    existing.actualId = undefined;

    if (normalized === "connected") {
      existing.freshness = "fresh";
      existing.since = null;
      existing.why = null;
      existing.lastSyncedAt = now;
      if (recovered) {
        existing.generation += 1;
        recoveredIds.push(id);
        context.emitDiagnostic({
          kind: "connected",
          scope: "machine_target",
          stage: "connect",
          code: "ok",
          outcome: "recovered",
          sockets: [host.path],
          generation: host.sessionGeneration,
        });
      }
    } else {
      existing.freshness = "stale";
      existing.since = chosen.since_ms ?? existing.since ?? now;
      existing.why = chosen.why;
      if (dropped) {
        context.emitDiagnostic({
          kind: normalized === "reconnecting" ? "reconnecting" : "unreachable",
          scope: "machine_target",
          stage: "close",
          code: chosen.state,
          outcome: normalized === "reconnecting" ? "reconnecting" : "failed",
          sockets: [host.path],
          generation: host.sessionGeneration,
        });
      }
    }
  }

  // Prune Machine targets fully removed by the host unless locked for identity mismatch; locked targets stay visible with mismatch reason.
  for (const [id, record] of host.trackedById) {
    if (seenIds.has(id) || record.identityLocked) continue;
    host.trackedById.delete(id);
    for (const [name, boundId] of host.nameBindings) {
      if (boundId === id) {
        host.nameBindings.delete(name);
        host.blockedNames.delete(name);
      }
    }
  }

  context.pushToProjection(host, recoveredIds);

  for (const event of mismatchEvents) {
    context.identityMismatch(event);
  }

  // When a Machine target recovers and passes identity verification, ask EnvironmentProjection for a guarded
  // backfill to align latest Terminal snapshot unless triggered by `initial` or `missed` (which already include snapshots).
  if (recoveredIds.length > 0 && reason !== "initial" && reason !== "missed") {
    void context.syncHostTerminals(host.path).catch(() => undefined);
  }

  return statusesForHost(host);
}

import {
  coreDisplayName,
  normalizeMachineTargetState,
  type CoreMachine,
  type DirectoryFreshness,
  type EnvironmentDirectory,
  type LocalCoreStatus,
  type MachineTargetStatus,
  type ProjectedCoreDirectory,
  type ProjectedTerminal,
  type ProjectedTerminalProgram,
} from "../contract.ts";
import {
  projectTerminal,
  type CoreRawTerminal,
  type ProjectedLocalCore,
} from "./environment-projection-types.ts";

export interface DirectoryBuildHost {
  readonly cores: Map<string, ProjectedLocalCore>;
  readonly environmentId: string;
  readonly generation: number;
  readonly resolveProgram:
    | ((
        app: string | null | undefined,
        argv: readonly string[],
      ) => ProjectedTerminalProgram | undefined)
    | undefined;
  environmentName(): string;
  managerStatus(path: string): LocalCoreStatus | undefined;
}

export function buildProjectionDirectory(host: DirectoryBuildHost): {
  directory: EnvironmentDirectory;
  localCore: LocalCoreStatus;
  machines: MachineTargetStatus[];
} {
  const cores: ProjectedCoreDirectory[] = [];
  const seen = new Set<string>();
  const localStatuses: LocalCoreStatus[] = [];

  for (const core of host.cores.values()) {
    if (!core.ready || seen.has(core.coreId)) continue;
    seen.add(core.coreId);
    const status = host.managerStatus(core.path) ?? core.status;
    localStatuses.push(status);
    const localTerminals: ProjectedTerminal[] = [];
    for (const { raw } of core.terminals.values()) {
      if (raw.address.includes("/")) continue;
      localTerminals.push(projectTerminal(raw, raw.address, host.resolveProgram));
    }
    cores.push({
      coreId: core.coreId,
      name: coreDisplayName(core.path),
      freshness: status.freshness,
      terminals: localTerminals,
    });
  }

  type MachineCandidate = {
    order: number;
    sourceCoreId: string;
    machine: CoreMachine;
    status: MachineTargetStatus | undefined;
    terminals: ProjectedTerminal[];
    freshness: DirectoryFreshness;
  };
  const candidates: MachineCandidate[] = [];
  let order = 0;
  for (const core of host.cores.values()) {
    if (!core.ready) continue;
    const hostStatus = host.managerStatus(core.path) ?? core.status;
    for (const machine of core.machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      const prefix = `${machine.name}/`;
      const customStatus = core.machineStatuses.get(machine.id);
      const identityMismatch =
        customStatus?.state === "identity_mismatch" || core.blockedMachineNames.has(machine.name);
      const isConnected = !identityMismatch && machine.state === "connected";

      const machineTerminals: ProjectedTerminal[] = [];
      if (isConnected && !core.pendingMachineVerify) {
        const liveRaw: CoreRawTerminal[] = [];
        for (const { raw } of core.terminals.values()) {
          if (!raw.address.startsWith(prefix)) continue;
          liveRaw.push(raw);
          machineTerminals.push(
            projectTerminal(raw, raw.address.slice(prefix.length), host.resolveProgram),
          );
        }
        if (liveRaw.length > 0) {
          core.staleMachineTerminals.set(machine.id, liveRaw);
        }
      } else {
        // While disconnected, identity-mismatched, or awaiting permanent identity check after missed, retain the last valid snapshot without mixing unverified same-named terminals.
        const cached = core.staleMachineTerminals.get(machine.id) ?? [];
        for (const raw of cached) {
          const localAddr = raw.address.includes("/")
            ? raw.address.slice(raw.address.indexOf("/") + 1)
            : raw.address;
          machineTerminals.push(projectTerminal(raw, localAddr, host.resolveProgram));
        }
      }
      const effectiveFreshness: DirectoryFreshness =
        customStatus?.freshness ?? (isConnected ? hostStatus.freshness : "stale");
      candidates.push({
        order: order++,
        sourceCoreId: core.coreId,
        machine,
        status: customStatus,
        terminals: machineTerminals,
        freshness: effectiveFreshness,
      });
    }
  }

  const rank = (candidate: MachineCandidate) =>
    (candidate.status?.state === "identity_mismatch"
      ? 4
      : candidate.machine.state === "connected"
        ? 0
        : 2) + (candidate.terminals.length ? 0 : 1);
  const chosen = new Map<string, MachineCandidate>();
  for (const candidate of candidates) {
    const current = chosen.get(candidate.machine.id);
    if (!current || rank(candidate) < rank(current)) chosen.set(candidate.machine.id, candidate);
  }

  const machines: MachineTargetStatus[] = [];
  for (const candidate of [...chosen.values()].sort((a, b) => a.order - b.order)) {
    if (seen.has(candidate.machine.id)) continue;
    seen.add(candidate.machine.id);
    const normalizedState =
      candidate.status?.state ?? normalizeMachineTargetState(candidate.machine.state);
    const rawState = candidate.status?.rawState ?? candidate.machine.state;
    const reportedState =
      normalizedState === "identity_mismatch" ? "identity_mismatch" : candidate.machine.state;
    cores.push({
      coreId: candidate.machine.id,
      name: candidate.machine.name,
      freshness: candidate.freshness,
      machine: {
        id: candidate.machine.id,
        name: candidate.machine.name,
        state: reportedState,
        ...(rawState && { rawState }),
        since: candidate.status?.since ?? candidate.machine.since_ms,
        why: candidate.status?.why ?? candidate.machine.why,
        host: candidate.status?.host ?? candidate.machine.host,
        version: candidate.status?.version ?? candidate.machine.version,
        ...(candidate.status?.generation !== undefined && {
          generation: candidate.status.generation,
        }),
        ...(candidate.status?.lastSyncedAt !== undefined && {
          lastSyncedAt: candidate.status.lastSyncedAt,
        }),
        ...(candidate.status?.expectedId !== undefined && {
          expectedId: candidate.status.expectedId,
        }),
        ...(candidate.status?.actualId !== undefined && {
          actualId: candidate.status.actualId,
        }),
      },
      terminals: candidate.terminals,
    });
    machines.push(
      candidate.status ?? {
        id: candidate.machine.id,
        name: candidate.machine.name,
        sourceCoreId: candidate.sourceCoreId,
        state: normalizedState,
        rawState,
        freshness: candidate.freshness,
        since: candidate.machine.since_ms,
        why: candidate.machine.why,
        host: candidate.machine.host,
        version: candidate.machine.version,
      },
    );
  }

  const aggregated = aggregateLocalStatus(localStatuses, host.generation);
  return {
    localCore: aggregated,
    machines,
    directory: {
      environmentId: host.environmentId,
      name: host.environmentName(),
      freshness: aggregated.freshness,
      coreStatus: aggregated,
      cores,
    },
  };
}

function aggregateLocalStatus(
  statuses: readonly LocalCoreStatus[],
  generation: number,
): LocalCoreStatus {
  if (statuses.length === 0) {
    return {
      state: "connecting",
      generation,
      freshness: "syncing",
      lastSyncedAt: null,
    };
  }
  const unreachable = statuses.find((status) => status.state === "unreachable");
  const reconnecting = statuses.find((status) => status.state === "reconnecting");
  const stale = statuses.find((status) => status.freshness === "stale");
  const syncing = statuses.find((status) => status.freshness === "syncing");
  const primary = unreachable ?? reconnecting ?? stale ?? syncing ?? statuses[0]!;
  const freshness: DirectoryFreshness = stale ? "stale" : syncing ? "syncing" : "fresh";
  return {
    ...primary,
    freshness,
  };
}

import type { CoreMachine } from "@sigo/environment/contract";

import {
  targetKey,
  type FollowedCore,
  type PlacementWatcher,
  type SharedHostCore,
} from "./agent-projection-types.ts";
import type { CoreTerminal } from "./core-inbox.ts";

export interface RebuildHost {
  readonly hosts: Map<string, SharedHostCore>;
  readonly cores: Map<string, FollowedCore>;
  readonly placements: Map<string, PlacementWatcher>;
  ensurePlacementWatcher(
    key: string,
    coreId: string,
    signal: AbortSignal,
  ): ReadonlySet<string> | undefined;
}

export function rebuildSharedCores(host: RebuildHost, signal: AbortSignal): void {
  const nextCores = new Map<string, FollowedCore>();
  const activePlacementKeys = new Set<string>();
  const seenIds = new Set<string>();

  for (const shared of host.hosts.values()) {
    if (seenIds.has(shared.localCoreId)) continue;
    seenIds.add(shared.localCoreId);
    const localTerminals = new Map<string, CoreTerminal>();
    for (const [address, { terminal }] of shared.terminals) {
      if (address.includes("/")) continue;
      localTerminals.set(address, terminal);
    }
    const key = targetKey({ coreId: shared.localCoreId });
    activePlacementKeys.add(key);
    const placed = host.ensurePlacementWatcher(key, shared.localCoreId, signal);
    nextCores.set(key, {
      coreId: shared.localCoreId,
      ...(shared.localCoreName && { coreName: shared.localCoreName }),
      ...(placed && { placed }),
      terminals: localTerminals,
    });
  }

  type MachineCandidate = {
    order: number;
    sourceCoreId: string;
    machine: CoreMachine;
    terminals: Map<string, CoreTerminal>;
  };
  const candidates: MachineCandidate[] = [];
  let order = 0;
  for (const shared of host.hosts.values()) {
    for (const machine of shared.machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      const prefix = `${machine.name}/`;
      const terminals = new Map<string, CoreTerminal>();
      for (const [address, { terminal }] of shared.terminals) {
        if (!address.startsWith(prefix)) continue;
        const stripped = address.slice(prefix.length);
        terminals.set(stripped, { ...terminal, address: stripped });
      }
      candidates.push({ order: order++, sourceCoreId: shared.localCoreId, machine, terminals });
    }
  }
  const rank = (candidate: MachineCandidate) =>
    (candidate.machine.state === "connected" ? 0 : 2) + (candidate.terminals.size ? 0 : 1);
  const chosen = new Map<string, MachineCandidate>();
  for (const candidate of candidates) {
    const current = chosen.get(candidate.machine.id);
    if (!current || rank(candidate) < rank(current)) chosen.set(candidate.machine.id, candidate);
  }

  for (const candidate of [...chosen.values()].sort((a, b) => a.order - b.order)) {
    if (seenIds.has(candidate.machine.id)) continue;
    seenIds.add(candidate.machine.id);
    const key = targetKey({
      coreId: candidate.machine.id,
      machine: {
        sourceCoreId: candidate.sourceCoreId,
        name: candidate.machine.name,
        state: candidate.machine.state,
      },
    });
    activePlacementKeys.add(key);
    const placed = host.ensurePlacementWatcher(key, candidate.machine.id, signal);
    nextCores.set(key, {
      coreId: candidate.machine.id,
      ...(placed && { placed }),
      machine: {
        name: candidate.machine.name,
        host: candidate.machine.host,
        sourceCoreId: candidate.sourceCoreId,
      },
      terminals: candidate.terminals,
    });
  }

  for (const [key, watcher] of host.placements) {
    if (activePlacementKeys.has(key)) continue;
    watcher.controller.abort();
    host.placements.delete(key);
  }

  host.cores.clear();
  for (const [key, core] of nextCores) {
    host.cores.set(key, core);
  }
}

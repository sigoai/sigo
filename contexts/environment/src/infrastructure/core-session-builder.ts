import type { CoreRpcSession } from "@sigo/hc-rpc";
import type { z } from "zod";

import { coreMachineSchema, type LocalCoreStatus, type MachineTargetStatus } from "../contract.ts";
import { localSession } from "./core-local-session.ts";
import { machineSession } from "./core-machine-session.ts";
import {
  readCoreTargets,
  type AcquireStreamSession,
  type ReachableLocal,
} from "./core-session-transport.ts";
import type { CoreSession } from "./core-session-types.ts";

export function buildSessionsFromLocals(
  reachable: readonly ReachableLocal[],
  acquireStreamSession?: AcquireStreamSession,
): CoreSession[] {
  const sessions: CoreSession[] = [];
  const seen = new Set<string>();
  for (const { path, coreId, coreName, directory, rpcSession, status } of reachable) {
    if (seen.has(coreId)) continue;
    seen.add(coreId);
    const { terminals } = readCoreTargets(directory);
    const localDirectory = {
      ...(typeof directory === "object" && directory !== null ? directory : {}),
      terminals: terminals.filter(({ address }) => !address.includes("/")),
    };
    sessions.push(
      localSession(
        path,
        coreId,
        coreName,
        localDirectory,
        rpcSession,
        status,
        acquireStreamSession,
      ),
    );
  }
  type MachineCandidate = {
    order: number;
    path: string;
    localCoreId: string;
    rpcSession?: CoreRpcSession;
    status?: LocalCoreStatus;
    machineStatus?: MachineTargetStatus;
    machine: z.infer<typeof coreMachineSchema>;
    terminals: unknown[];
  };
  // Same remote discovered via multiple routes: deduplicate by permanent id; prefer connected entries with terminals
  // (which may not be first in the directory) so a disconnected entry cannot shadow a healthy target with the same id (SIGO-200 review L6).
  const candidates: MachineCandidate[] = [];
  let order = 0;
  for (const { path, coreId, directory, rpcSession, status, machineStatuses } of reachable) {
    const { terminals, machines } = readCoreTargets(directory);
    for (const machine of machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      const prefix = `${machine.name}/`;
      const machineTerminals = terminals.flatMap((terminal) => {
        if (!terminal.address.startsWith(prefix)) return [];
        return [{ ...terminal, address: terminal.address.slice(prefix.length) }];
      });
      const machineStatus = machineStatuses?.get(machine.id);
      candidates.push({
        order: order++,
        path,
        localCoreId: coreId,
        ...(rpcSession && { rpcSession }),
        ...(status && { status }),
        ...(machineStatus && { machineStatus }),
        machine,
        terminals: machineTerminals,
      });
    }
  }
  const rank = (candidate: MachineCandidate) =>
    (candidate.machineStatus?.state === "identity_mismatch"
      ? 4
      : candidate.machine.state === "connected"
        ? 0
        : 2) + (candidate.terminals.length ? 0 : 1);
  const chosen = new Map<string, MachineCandidate>();
  for (const candidate of candidates) {
    const current = chosen.get(candidate.machine.id);
    if (!current || rank(candidate) < rank(current)) chosen.set(candidate.machine.id, candidate);
  }
  for (const candidate of [...chosen.values()].sort((a, b) => a.order - b.order)) {
    if (seen.has(candidate.machine.id)) continue;
    seen.add(candidate.machine.id);
    sessions.push(
      machineSession(
        candidate.path,
        candidate.localCoreId,
        candidate.machine,
        candidate.terminals,
        candidate.rpcSession,
        candidate.status,
        candidate.machineStatus,
        acquireStreamSession,
      ),
    );
  }
  return sessions;
}

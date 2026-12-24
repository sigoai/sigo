import type {
  EnvironmentDirectory,
  EnvironmentProjectionState,
  LocalCoreStatus,
  MachineTargetStatus,
  ProjectedCoreDirectory,
  ProjectedMachine,
  ProjectedTerminal,
} from "../contract.ts";
import type { EnvironmentProjectionStoreState } from "./projection-store.ts";

export interface SpaceTabDescriptor {
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly panes: readonly string[];
}

export function terminalStoreKey(coreId: string, terminalId: string): string {
  return `${coreId}\0${terminalId}`;
}

function sameProgram(a: ProjectedTerminal["program"], b: ProjectedTerminal["program"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.key === b.key && a.name === b.name && a.agent === b.agent;
}

export function sameProjectedTerminal(a: ProjectedTerminal, b: ProjectedTerminal): boolean {
  return (
    a === b ||
    (a.terminalId === b.terminalId &&
      a.name === b.name &&
      a.title === b.title &&
      a.state === b.state &&
      (a.cwd ?? null) === (b.cwd ?? null) &&
      (a.exitCode ?? null) === (b.exitCode ?? null) &&
      (a.finishedAt ?? null) === (b.finishedAt ?? null) &&
      sameProgram(a.program, b.program) &&
      a.chatHook === b.chatHook &&
      a.scratch?.root === b.scratch?.root &&
      a.scratch?.foregroundBusy === b.scratch?.foregroundBusy)
  );
}

export function sameLocalCoreStatus(
  a: LocalCoreStatus | undefined,
  b: LocalCoreStatus | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.state === b.state &&
    a.generation === b.generation &&
    a.freshness === b.freshness &&
    a.lastSyncedAt === b.lastSyncedAt &&
    (a.lastErrorStage ?? null) === (b.lastErrorStage ?? null) &&
    (a.lastErrorCode ?? null) === (b.lastErrorCode ?? null) &&
    (a.attempt ?? 0) === (b.attempt ?? 0) &&
    (a.nextRetryAt ?? null) === (b.nextRetryAt ?? null) &&
    Boolean(a.suspended) === Boolean(b.suspended) &&
    (a.lastRecoveredAt ?? null) === (b.lastRecoveredAt ?? null)
  );
}

export function sameProjectedMachine(
  a: ProjectedMachine | MachineTargetStatus | undefined,
  b: ProjectedMachine | MachineTargetStatus | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.state === b.state &&
    (a.rawState ?? null) === (b.rawState ?? null) &&
    a.since === b.since &&
    a.why === b.why &&
    a.host === b.host &&
    a.version === b.version &&
    (a.generation ?? 0) === (b.generation ?? 0) &&
    (a.lastSyncedAt ?? null) === (b.lastSyncedAt ?? null) &&
    (a.expectedId ?? "") === (b.expectedId ?? "") &&
    (a.actualId ?? "") === (b.actualId ?? "")
  );
}

/** The same terminals in the same order, and the same ones of them in Scratch, which no list has. */
function sameListedTerminals(
  a: readonly ProjectedTerminal[],
  b: readonly ProjectedTerminal[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index]?.terminalId !== b[index]?.terminalId) return false;
    if (!a[index]?.scratch !== !b[index]?.scratch) return false;
  }
  return true;
}

function shareCoreDirectory(
  prevCore: ProjectedCoreDirectory | undefined,
  nextCore: ProjectedCoreDirectory,
  readTerminal: (key: string) => ProjectedTerminal | undefined,
): ProjectedCoreDirectory {
  if (prevCore === nextCore) return nextCore;
  let terminalsChanged = prevCore ? prevCore.terminals.length !== nextCore.terminals.length : true;
  const sharedTerminals: ProjectedTerminal[] = [];
  for (let index = 0; index < nextCore.terminals.length; index += 1) {
    const nextTerminal = nextCore.terminals[index]!;
    const existing = readTerminal(terminalStoreKey(nextCore.coreId, nextTerminal.terminalId));
    const chosen =
      existing && sameProjectedTerminal(existing, nextTerminal) ? existing : nextTerminal;
    sharedTerminals.push(chosen);
    if (!terminalsChanged && prevCore?.terminals[index] !== chosen) {
      terminalsChanged = true;
    }
  }
  if (
    prevCore &&
    !terminalsChanged &&
    prevCore.coreId === nextCore.coreId &&
    prevCore.name === nextCore.name &&
    prevCore.freshness === nextCore.freshness &&
    sameProjectedMachine(prevCore.machine, nextCore.machine)
  ) {
    return prevCore;
  }
  return {
    ...nextCore,
    ...(sameProjectedMachine(prevCore?.machine, nextCore.machine) &&
      prevCore?.machine && { machine: prevCore.machine }),
    terminals: terminalsChanged ? sharedTerminals : (prevCore?.terminals ?? sharedTerminals),
  };
}

/**
 * Applies field-level structural sharing across `ProjectedTerminal`, `ProjectedCoreDirectory`, and `EnvironmentDirectory`
 * so duplicate or partial `terminal_upsert` payloads keep identical object references for untouched terminals and cores.
 */
export function shareProjectionState(
  prev: EnvironmentProjectionState | undefined,
  next: EnvironmentProjectionState | undefined,
  readTerminal: (key: string) => ProjectedTerminal | undefined,
): EnvironmentProjectionState | undefined {
  if (!next || !prev || prev === next) return next;
  const prevCoresById = new Map(prev.directory.cores.map((core) => [core.coreId, core]));
  let coresChanged = prev.directory.cores.length !== next.directory.cores.length;
  const sharedCores: ProjectedCoreDirectory[] = [];
  for (let index = 0; index < next.directory.cores.length; index += 1) {
    const nextCore = next.directory.cores[index]!;
    const shared = shareCoreDirectory(prevCoresById.get(nextCore.coreId), nextCore, readTerminal);
    sharedCores.push(shared);
    if (!coresChanged && prev.directory.cores[index] !== shared) {
      coresChanged = true;
    }
  }
  const sharedLocalCore = sameLocalCoreStatus(prev.localCore, next.localCore)
    ? prev.localCore
    : next.localCore;
  const prevCoreStatus = prev.directory.coreStatus;
  const nextCoreStatus = next.directory.coreStatus;
  const sharedCoreStatus = sameLocalCoreStatus(prevCoreStatus, nextCoreStatus)
    ? prevCoreStatus
    : nextCoreStatus;

  let sharedDirectory: EnvironmentDirectory = next.directory;
  if (
    !coresChanged &&
    prev.directory.environmentId === next.directory.environmentId &&
    prev.directory.name === next.directory.name &&
    prev.directory.freshness === next.directory.freshness &&
    sharedCoreStatus === prevCoreStatus
  ) {
    sharedDirectory = prev.directory;
  } else {
    sharedDirectory = {
      ...next.directory,
      ...(sharedCoreStatus !== undefined && { coreStatus: sharedCoreStatus }),
      cores: coresChanged ? sharedCores : prev.directory.cores,
    };
  }

  if (
    sharedDirectory === prev.directory &&
    sharedLocalCore === prev.localCore &&
    next.machines === prev.machines &&
    next.revision === prev.revision &&
    next.generation === prev.generation
  ) {
    return prev;
  }

  return {
    ...next,
    localCore: sharedLocalCore,
    directory: sharedDirectory,
  };
}

function sameApproval(
  a: EnvironmentProjectionStoreState["approval"],
  b: EnvironmentProjectionStoreState["approval"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.environmentName === b.environmentName &&
    a.waiting.code === b.waiting.code &&
    a.waiting.expiresAt === b.waiting.expiresAt
  );
}

function sameMachineStatus(a: MachineTargetStatus, b: MachineTargetStatus | undefined): boolean {
  return (
    b !== undefined &&
    a.sourceCoreId === b.sourceCoreId &&
    a.freshness === b.freshness &&
    sameProjectedMachine(a, b)
  );
}

/**
 * Checks whether connection status, core list, machine online state, per-core terminal address sets, or
 * which of the terminals are Scratch changed.
 * Single-terminal field updates (`title`, `cwd`, `name`, `state`, `exitCode`) preserve topology equality.
 */
export function sameTopologyState(
  a: EnvironmentProjectionStoreState,
  b: EnvironmentProjectionStoreState,
): boolean {
  if (a === b) return true;
  if (
    a.status !== b.status ||
    a.transportScope !== b.transportScope ||
    a.coreUnavailable !== b.coreUnavailable ||
    !sameApproval(a.approval, b.approval) ||
    a.refusal !== b.refusal ||
    a.errorUpdatedAt !== b.errorUpdatedAt ||
    a.disconnectedAt !== b.disconnectedAt ||
    a.error !== b.error ||
    a.streamDisconnected !== b.streamDisconnected ||
    a.retryAttempt !== b.retryAttempt ||
    a.nextRetryAt !== b.nextRetryAt ||
    a.recoveries !== b.recoveries ||
    a.renewing !== b.renewing ||
    a.offlineSnapshotAt !== b.offlineSnapshotAt
  ) {
    return false;
  }
  const pa = a.projection;
  const pb = b.projection;
  if (pa === pb) return true;
  if (!pa || !pb) return false;
  if (!sameLocalCoreStatus(pa.localCore, pb.localCore)) return false;
  if (pa.machines !== pb.machines) {
    if (pa.machines.length !== pb.machines.length) return false;
    if (pa.machines.some((machine, index) => !sameMachineStatus(machine, pb.machines[index])))
      return false;
  }
  const da = pa.directory;
  const db = pb.directory;
  if (da === db) return true;
  if (
    da.environmentId !== db.environmentId ||
    da.name !== db.name ||
    da.freshness !== db.freshness ||
    !sameLocalCoreStatus(da.coreStatus, db.coreStatus) ||
    da.cores.length !== db.cores.length
  ) {
    return false;
  }
  for (let index = 0; index < da.cores.length; index += 1) {
    const ca = da.cores[index]!;
    const cb = db.cores[index]!;
    if (ca === cb) continue;
    if (
      ca.coreId !== cb.coreId ||
      ca.name !== cb.name ||
      ca.freshness !== cb.freshness ||
      !sameProjectedMachine(ca.machine, cb.machine) ||
      !sameListedTerminals(ca.terminals, cb.terminals)
    ) {
      return false;
    }
  }
  return true;
}

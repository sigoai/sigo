import type {
  EnvironmentDirectory,
  EnvironmentProjectionState,
  LocalCoreStatus,
  ProjectedCoreDirectory,
  ProjectedMachine,
  ProjectedTerminal,
} from "@sigo/environment/contract";
import { tabLabel } from "@sigo/terminals/contract";

import type { EnvironmentProjectionStoreState } from "./environment-projection.ts";

export interface SpaceTabDescriptor {
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly panes: readonly string[];
}

export function terminalStoreKey(coreId: string, address: string): string {
  return `${coreId}\0${address}`;
}

function sameProgram(a: ProjectedTerminal["program"], b: ProjectedTerminal["program"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.key === b.key && a.name === b.name && a.agent === b.agent;
}

export function sameProjectedTerminal(a: ProjectedTerminal, b: ProjectedTerminal): boolean {
  return (
    a === b ||
    (a.address === b.address &&
      a.name === b.name &&
      a.title === b.title &&
      a.state === b.state &&
      (a.cwd ?? null) === (b.cwd ?? null) &&
      (a.exitCode ?? null) === (b.exitCode ?? null) &&
      (a.finishedAt ?? null) === (b.finishedAt ?? null) &&
      sameProgram(a.program, b.program))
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
  a: ProjectedMachine | undefined,
  b: ProjectedMachine | undefined,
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

function sameTerminalAddressSet(
  a: readonly ProjectedTerminal[],
  b: readonly ProjectedTerminal[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index]?.address !== b[index]?.address) return false;
  }
  return true;
}

function shareCoreDirectory(
  prevCore: ProjectedCoreDirectory | undefined,
  nextCore: ProjectedCoreDirectory,
  prevMap: ReadonlyMap<string, ProjectedTerminal>,
): ProjectedCoreDirectory {
  if (prevCore === nextCore) return nextCore;
  let terminalsChanged = prevCore ? prevCore.terminals.length !== nextCore.terminals.length : true;
  const sharedTerminals: ProjectedTerminal[] = [];
  for (let index = 0; index < nextCore.terminals.length; index += 1) {
    const nextTerminal = nextCore.terminals[index]!;
    const existing = prevMap.get(terminalStoreKey(nextCore.coreId, nextTerminal.address));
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
  prevMap: ReadonlyMap<string, ProjectedTerminal>,
): EnvironmentProjectionState | undefined {
  if (!next || !prev || prev === next) return next;
  const prevCoresById = new Map(prev.directory.cores.map((core) => [core.coreId, core]));
  let coresChanged = prev.directory.cores.length !== next.directory.cores.length;
  const sharedCores: ProjectedCoreDirectory[] = [];
  for (let index = 0; index < next.directory.cores.length; index += 1) {
    const nextCore = next.directory.cores[index]!;
    const shared = shareCoreDirectory(prevCoresById.get(nextCore.coreId), nextCore, prevMap);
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

/**
 * Rebuilds the per-terminal map and returns only `(coreId, address)` keys whose `ProjectedTerminal` reference changed.
 */
export function diffTerminalMap(
  prevProjection: EnvironmentProjectionState | undefined,
  nextProjection: EnvironmentProjectionState | undefined,
  prevMap: Map<string, ProjectedTerminal>,
): {
  readonly terminals: Map<string, ProjectedTerminal>;
  readonly changedKeys: readonly string[];
} {
  if (prevProjection?.directory === nextProjection?.directory) {
    return { terminals: prevMap, changedKeys: [] };
  }
  if (!nextProjection) {
    if (prevMap.size === 0) return { terminals: prevMap, changedKeys: [] };
    return { terminals: new Map(), changedKeys: [...prevMap.keys()] };
  }
  const nextMap = new Map<string, ProjectedTerminal>();
  const changedKeys: string[] = [];
  for (const core of nextProjection.directory.cores) {
    for (const terminal of core.terminals) {
      const key = terminalStoreKey(core.coreId, terminal.address);
      nextMap.set(key, terminal);
      if (prevMap.get(key) !== terminal) {
        changedKeys.push(key);
      }
    }
  }
  for (const key of prevMap.keys()) {
    if (!nextMap.has(key)) {
      changedKeys.push(key);
    }
  }
  return { terminals: nextMap, changedKeys };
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

/**
 * Checks whether connection status, core list, machine online state, or per-core terminal address sets changed.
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
    a.renewing !== b.renewing
  ) {
    return false;
  }
  const pa = a.projection;
  const pb = b.projection;
  if (pa === pb) return true;
  if (!pa || !pb) return false;
  if (!sameLocalCoreStatus(pa.localCore, pb.localCore)) return false;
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
      !sameTerminalAddressSet(ca.terminals, cb.terminals)
    ) {
      return false;
    }
  }
  return true;
}

export const EMPTY_TAB_LABELS: readonly string[] = [];

const MAX_TAB_LABEL_SNAPSHOTS = 64;

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

export function computeSpaceTabLabels(
  terminalsByKey: ReadonlyMap<string, ProjectedTerminal> | undefined,
  coreId: string | undefined,
  tabs: readonly SpaceTabDescriptor[],
  zoomedTabId: string | undefined,
  previous?: readonly string[],
): readonly string[] {
  if (!coreId || tabs.length === 0) return EMPTY_TAB_LABELS;
  const labels = tabs.map((tab) => {
    const resolved: ProjectedTerminal[] = [];
    if (terminalsByKey) {
      for (const address of tab.panes) {
        const entry = terminalsByKey.get(terminalStoreKey(coreId, address));
        if (entry) resolved.push(entry);
      }
    }
    return tabLabel({ name: tab.name, panes: tab.panes }, resolved, tab.id === zoomedTabId);
  });
  if (previous !== undefined && sameStringArray(previous, labels)) {
    return previous;
  }
  return labels;
}

/**
 * Fine-grained per-terminal map, key-level subscription registry, and structurally-shared Tab label snapshot cache
 * attached to each `EnvironmentClient`'s projection store.
 */
export class TerminalProjectionSlice {
  terminals = new Map<string, ProjectedTerminal>();
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #tabLabelSnapshots = new Map<string, readonly string[]>();

  get hasSubscribers(): boolean {
    return this.#listeners.size > 0;
  }

  readTerminal(coreId: string, address: string): ProjectedTerminal | undefined {
    return this.terminals.get(terminalStoreKey(coreId, address));
  }

  readTabLabels(
    coreId: string | undefined,
    tabs: readonly SpaceTabDescriptor[],
    zoomedTabId: string | undefined,
  ): readonly string[] {
    if (!coreId || tabs.length === 0) return EMPTY_TAB_LABELS;
    const cacheKey = `${coreId}\0${zoomedTabId ?? ""}\0${tabs.map((tab) => tab.id).join("\x1f")}`;
    const previous = this.#tabLabelSnapshots.get(cacheKey);
    const next = computeSpaceTabLabels(this.terminals, coreId, tabs, zoomedTabId, previous);
    if (next !== previous) {
      if (this.#tabLabelSnapshots.size >= MAX_TAB_LABEL_SNAPSHOTS) {
        this.#tabLabelSnapshots.clear();
      }
      this.#tabLabelSnapshots.set(cacheKey, next);
    }
    return next;
  }

  subscribeKeys(
    keys: readonly string[],
    listener: () => void,
    onRetain: () => void,
    onRelease: () => void,
  ): () => void {
    if (keys.length === 0) return () => undefined;
    for (const key of keys) {
      let bucket = this.#listeners.get(key);
      if (!bucket) {
        bucket = new Set();
        this.#listeners.set(key, bucket);
      }
      bucket.add(listener);
    }
    onRetain();
    return () => {
      for (const key of keys) {
        const bucket = this.#listeners.get(key);
        if (!bucket) continue;
        bucket.delete(listener);
        if (bucket.size === 0) {
          this.#listeners.delete(key);
        }
      }
      onRelease();
    };
  }

  applyProjection(
    prevProjection: EnvironmentProjectionState | undefined,
    nextProjection: EnvironmentProjectionState | undefined,
  ): readonly string[] {
    const { terminals, changedKeys } = diffTerminalMap(
      prevProjection,
      nextProjection,
      this.terminals,
    );
    this.terminals = terminals;
    return changedKeys;
  }

  notifyChanged(changedKeys: readonly string[]): void {
    for (const key of changedKeys) {
      const bucket = this.#listeners.get(key);
      if (bucket) {
        for (const listener of bucket) listener();
      }
    }
  }

  reset(): void {
    this.terminals = new Map();
    this.#tabLabelSnapshots.clear();
  }
}

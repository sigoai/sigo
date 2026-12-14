import type { CoreRpcSession } from "@sigo/hc-rpc";

import type { DirectoryFreshness, LocalCoreStatus } from "../contract.ts";
import type {
  CachedDirectory,
  LocalCoreStatusChangedEvent,
  ManagedCoreEntry,
  ManagedDirectorySnapshot,
} from "./local-core-manager-types.ts";

interface ProjectionFreshnessOptions {
  syncedAt?: number;
  errorStage?: ManagedCoreEntry["lastErrorStage"];
  errorCode?: string | null;
}

/** Owns per-socket entry state, cached directories, and status listeners for local core sessions. */
export class LocalCoreEntryPool {
  readonly entries: Map<string, ManagedCoreEntry> = new Map();
  readonly #statusChangedListeners = new Set<(event: LocalCoreStatusChangedEvent) => void>();
  readonly #suspended: () => boolean;

  constructor(suspended: () => boolean) {
    this.#suspended = suspended;
  }

  onStatusChanged(listener: (event: LocalCoreStatusChangedEvent) => void): () => void {
    this.#statusChangedListeners.add(listener);
    return () => {
      this.#statusChangedListeners.delete(listener);
    };
  }

  ensureEntry(path: string): ManagedCoreEntry {
    let entry = this.entries.get(path);
    if (!entry) {
      entry = {
        path,
        session: undefined,
        connecting: undefined,
        reconnectTimer: undefined,
        generation: 0,
        expectedCoreId: undefined,
        identityLocked: false,
        hadConnected: false,
        state: "connecting",
        freshness: "syncing",
        attempt: 0,
        nextRetryAt: null,
        lastRecoveredAt: null,
        lastDirectoryAll: undefined,
        lastDirectoryLive: undefined,
        lastProjectedAt: null,
        lastErrorStage: null,
        lastErrorCode: null,
      };
      this.entries.set(path, entry);
    }
    return entry;
  }

  getOpenSession(path: string): CoreRpcSession | undefined {
    const entry = this.entries.get(path);
    return entry?.session && entry.session.state === "open" ? entry.session : undefined;
  }

  getOpenSessionByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): { path: string; session: CoreRpcSession; status: LocalCoreStatus } | undefined {
    const allowed = new Set(activePaths);
    for (const [path, entry] of this.entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open" || session.coreId !== coreId) continue;
      return { path, session, status: this.toStatus(entry) };
    }
    return undefined;
  }

  /** Sync directory freshness, last sync time, and non-fatal stream/backfill degradation state from shared event projection. */
  updateProjectionFreshness(
    path: string,
    freshness: DirectoryFreshness,
    options: ProjectionFreshnessOptions = {},
  ): LocalCoreStatus | undefined {
    const entry = this.entries.get(path);
    if (!entry) return undefined;
    entry.freshness = freshness;
    if (options.syncedAt !== undefined) {
      entry.lastProjectedAt = options.syncedAt;
    }
    if (options.errorStage !== undefined) {
      entry.lastErrorStage = options.errorStage;
    }
    if (options.errorCode !== undefined) {
      entry.lastErrorCode = options.errorCode;
    }
    const status = this.toStatus(entry);
    this.emitStatusChanged(entry, status);
    return status;
  }

  status(path: string): LocalCoreStatus | undefined {
    const entry = this.entries.get(path);
    return entry ? this.toStatus(entry) : undefined;
  }

  statuses(): ReadonlyMap<string, LocalCoreStatus> {
    const result = new Map<string, LocalCoreStatus>();
    for (const [path, entry] of this.entries) {
      result.set(path, this.toStatus(entry));
    }
    return result;
  }

  prune(activePaths: readonly string[]): CoreRpcSession[] {
    const keep = new Set(activePaths);
    const closed: CoreRpcSession[] = [];
    for (const [path, entry] of this.entries) {
      if (keep.has(path)) continue;
      if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = undefined;
      }
      const session = entry.session;
      entry.session = undefined;
      this.entries.delete(path);
      if (session) closed.push(session);
    }
    return closed;
  }

  getOpenByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): ManagedDirectorySnapshot | undefined {
    const allowed = new Set(activePaths);
    for (const [path, entry] of this.entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open" || session.coreId !== coreId) continue;
      const cached = this.cachedFor(entry, session.coreId, true);
      if (!cached) continue;
      return {
        path,
        session,
        coreId: session.coreId,
        coreName: session.coreName,
        directory: cached.directory,
        status: this.toStatus(entry),
      };
    }
    return undefined;
  }

  listOpenSnapshots(activePaths: readonly string[]): ManagedDirectorySnapshot[] {
    const allowed = new Set(activePaths);
    const snapshots: ManagedDirectorySnapshot[] = [];
    for (const [path, entry] of this.entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open") continue;
      const cached = this.cachedFor(entry, session.coreId, true);
      if (!cached) continue;
      snapshots.push({
        path,
        session,
        coreId: session.coreId,
        coreName: session.coreName,
        directory: cached.directory,
        status: this.toStatus(entry),
      });
    }
    return snapshots;
  }

  cachedFor(
    entry: ManagedCoreEntry,
    coreId: string,
    finished: boolean,
  ): CachedDirectory | undefined {
    const primary = finished ? entry.lastDirectoryAll : entry.lastDirectoryLive;
    if (primary && primary.coreId === coreId) return primary;
    const fallback = finished ? entry.lastDirectoryLive : entry.lastDirectoryAll;
    if (fallback && fallback.coreId === coreId) return fallback;
    return undefined;
  }

  toStatus(entry: ManagedCoreEntry): LocalCoreStatus {
    const latestSyncedAt = Math.max(
      entry.lastDirectoryAll?.syncedAt ?? -1,
      entry.lastDirectoryLive?.syncedAt ?? -1,
      entry.lastProjectedAt ?? -1,
    );
    return {
      state: entry.state,
      generation: entry.generation,
      freshness: entry.freshness,
      lastSyncedAt: latestSyncedAt >= 0 ? latestSyncedAt : null,
      lastErrorStage: entry.lastErrorStage,
      lastErrorCode: entry.lastErrorCode,
      attempt: entry.attempt,
      nextRetryAt: entry.nextRetryAt,
      suspended: this.#suspended(),
      lastRecoveredAt: entry.lastRecoveredAt,
    };
  }

  emitStatusChanged(entry: ManagedCoreEntry, precomputed?: LocalCoreStatus): void {
    if (this.#statusChangedListeners.size === 0) return;
    const status = precomputed ?? this.toStatus(entry);
    const event: LocalCoreStatusChangedEvent = {
      path: entry.path,
      coreId: entry.session?.coreId ?? entry.expectedCoreId,
      status,
    };
    for (const listener of this.#statusChangedListeners) {
      listener(event);
    }
  }
}

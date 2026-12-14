// Catalog refresh, live Workspace stream fan-out, and read catch-up for the Workspace replica.
import { WORKSPACES_PATH, workspaceListSchema, type Workspace } from "@sigo/workspaces/contract";

import type {
  LiveSession,
  LiveStream,
  ReplicaCredential,
  ReplicaScopeManager,
} from "./workspace-replica-scopes.ts";
import type { WorkspaceReplicaStore } from "./workspace-replica-store.ts";
import { workspaceScopeKey } from "./workspace-replica-store.ts";
import {
  pullWorkspaceReplica,
  syncWorkspaceReplica,
  type WorkspacePullOutcome,
} from "./workspace-replica-sync.ts";

export type CatalogRefreshOutcome =
  | { readonly status: "synced"; readonly workspaces: readonly Workspace[] }
  | { readonly status: "unauthorized" }
  | { readonly status: "offline" };

export interface ReplicaLiveOptions {
  readonly store: WorkspaceReplicaStore;
  readonly scopes: ReplicaScopeManager;
  readonly lifetime: AbortSignal;
  readonly refreshIntervalMs: number;
  readonly serviceDeadlineMs: number;
  readonly fetch: typeof globalThis.fetch;
  readonly syncWorkspace: typeof syncWorkspaceReplica;
  readonly pullWorkspace: typeof pullWorkspaceReplica;
}

export interface ReplicaLiveManager {
  readonly refreshCatalogOnce: (
    credential: ReplicaCredential,
    signal: AbortSignal,
  ) => Promise<CatalogRefreshOutcome>;
  readonly ensureLive: (credential: ReplicaCredential) => LiveSession | undefined;
  readonly ensureWorkspaceStream: (credential: ReplicaCredential, workspaceId: string) => void;
  readonly catchUpWorkspace: (
    credential: ReplicaCredential,
    workspaceId: string,
    signal: AbortSignal,
  ) => Promise<WorkspacePullOutcome>;
}

/** Per-Service catalog refresh, live stream, and catch-up state for the Workspace replica. */
export function createReplicaLiveManager(options: ReplicaLiveOptions): ReplicaLiveManager {
  const {
    store,
    scopes,
    lifetime,
    refreshIntervalMs,
    serviceDeadlineMs,
    fetch: fetchImpl,
    syncWorkspace,
    pullWorkspace,
  } = options;
  const { emitState, forget, generationOf, getOrCreateScope, linkMatches, scheduleIdle } = scopes;
  const inFlightCatalog = new Map<string, Promise<CatalogRefreshOutcome>>();
  const inFlightPull = new Map<string, Promise<WorkspacePullOutcome>>();

  async function refreshCatalogOnce(
    credential: ReplicaCredential,
    signal: AbortSignal,
  ): Promise<CatalogRefreshOutcome> {
    const key = workspaceScopeKey(credential);
    const existing = inFlightCatalog.get(key);
    if (existing) return existing;

    const generation = generationOf(key);
    const run = (async (): Promise<CatalogRefreshOutcome> => {
      if (lifetime.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
        return { status: "unauthorized" };
      }
      const liveBefore = scopes.active.get(key)?.live;
      const revision = liveBefore?.rosterRevision ?? 0;
      try {
        const response = await fetchImpl(new URL(WORKSPACES_PATH, credential.service), {
          headers: { Authorization: `Bearer ${credential.bearer}` },
          redirect: "error",
          signal: AbortSignal.any([lifetime, signal]),
        });
        if (lifetime.aborted || generation !== generationOf(key)) {
          return { status: "offline" };
        }
        if (response.status === 401) {
          forget(credential);
          return { status: "unauthorized" };
        }
        if (!response.ok) return { status: "offline" };
        const rows = workspaceListSchema.parse(await response.json());
        if (lifetime.aborted || generation !== generationOf(key)) {
          return { status: "offline" };
        }
        const liveAfter = scopes.active.get(key)?.live;
        if (liveBefore && liveAfter === liveBefore && revision !== liveAfter.rosterRevision) {
          return { status: "synced", workspaces: rows };
        }
        if (!store.saveCatalog(credential, rows)) return { status: "unauthorized" };
        if (liveAfter) {
          const retained = new Set(rows.map((row) => row.id));
          for (const [id, stream] of liveAfter.streams) {
            if (!retained.has(id)) {
              stream.controller.abort();
              liveAfter.streams.delete(id);
            }
          }
          liveAfter.catalogSynced = true;
          emitState();
        }
        return { status: "synced", workspaces: rows };
      } catch {
        // Retain the last validated catalog across temporary Service or network failures.
        return { status: "offline" };
      }
    })();

    inFlightCatalog.set(key, run);
    try {
      return await run;
    } finally {
      if (inFlightCatalog.get(key) === run) inFlightCatalog.delete(key);
    }
  }

  function ensureLive(credential: ReplicaCredential): LiveSession | undefined {
    if (lifetime.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
      return undefined;
    }
    const key = workspaceScopeKey(credential);
    const scope = getOrCreateScope(credential);
    if (scope.live && !scope.live.controller.signal.aborted) {
      scheduleIdle(key, scope);
      return scope.live;
    }

    const controller = new AbortController();
    const live: LiveSession = {
      controller,
      streams: new Map(),
      catalogSynced: false,
      rosterRevision: 0,
      refreshTimer: undefined,
      idleTimer: undefined,
    };
    scope.live = live;

    function scheduleRefresh() {
      if (scope.live !== live || live.controller.signal.aborted) return;
      live.refreshTimer = setTimeout(() => {
        if (scope.live !== live || live.controller.signal.aborted) return;
        const deadline = AbortSignal.any([
          live.controller.signal,
          AbortSignal.timeout(serviceDeadlineMs),
        ]);
        void refreshCatalogOnce(scope.credential, deadline).finally(() => {
          scheduleRefresh();
        });
      }, refreshIntervalMs);
      live.refreshTimer.unref();
    }

    scheduleRefresh();
    scheduleIdle(key, scope);
    emitState();
    return live;
  }

  function ensureWorkspaceStream(credential: ReplicaCredential, workspaceId: string) {
    const live = ensureLive(credential);
    if (!live || live.streams.has(workspaceId)) return;
    const streamController = new AbortController();
    const entry: LiveStream = { controller: streamController, caughtUp: false };
    live.streams.set(workspaceId, entry);
    emitState();
    void syncWorkspace({
      store,
      credential,
      workspaceId,
      signal: streamController.signal,
      onRosterChanged() {
        live.rosterRevision++;
      },
      onCaughtUp() {
        if (live.streams.get(workspaceId) === entry) entry.caughtUp = true;
      },
      onRevoked() {
        live.rosterRevision++;
        streamController.abort();
        if (live.streams.get(workspaceId) === entry) live.streams.delete(workspaceId);
        store.removeWorkspace(credential, workspaceId);
        emitState();
      },
    })
      .catch(() => {
        // Retry on the next consumer read or catalog refresh.
      })
      .finally(() => {
        if (live.streams.get(workspaceId) === entry) {
          live.streams.delete(workspaceId);
          emitState();
        }
      });
  }

  async function catchUpWorkspace(
    credential: ReplicaCredential,
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<WorkspacePullOutcome> {
    const key = workspaceScopeKey(credential);
    const pullKey = JSON.stringify([key, workspaceId]);
    const existing = inFlightPull.get(pullKey);
    if (existing) return existing;

    const generation = generationOf(key);
    const run = (async (): Promise<WorkspacePullOutcome> => {
      const outcome = await pullWorkspace({
        store,
        credential,
        workspaceId,
        signal: AbortSignal.any([lifetime, signal]),
        fetch: fetchImpl,
      });
      if (lifetime.aborted || generation !== generationOf(key)) {
        return { status: "offline" };
      }
      return outcome;
    })();

    inFlightPull.set(pullKey, run);
    try {
      return await run;
    } finally {
      if (inFlightPull.get(pullKey) === run) inFlightPull.delete(pullKey);
    }
  }

  return {
    refreshCatalogOnce: (credential, signal) => refreshCatalogOnce(credential, signal),
    ensureLive: (credential) => ensureLive(credential),
    ensureWorkspaceStream: (credential, workspaceId) =>
      ensureWorkspaceStream(credential, workspaceId),
    catchUpWorkspace: (credential, workspaceId, signal) =>
      catchUpWorkspace(credential, workspaceId, signal),
  };
}

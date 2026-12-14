import { loadAccountLink } from "@sigo/environment/server";

import { startWorkspaceOutbox } from "./workspace-replica-sender.ts";
import {
  workspaceScopeKey,
  type WorkspaceReplicaScope,
  type WorkspaceReplicaStore,
} from "./workspace-replica-store.ts";

/** Live counters reported to the Replica worker for scheduling decisions. */
export interface WorkspaceReplicaState {
  readonly activeScopes: number;
  readonly liveScopes: number;
  readonly liveStreams: number;
  readonly activeOutboxes: number;
}

export type ReplicaCredential = WorkspaceReplicaScope & { readonly bearer: string };

export type LiveStream = {
  readonly controller: AbortController;
  caughtUp: boolean;
};

export type LiveSession = {
  readonly controller: AbortController;
  readonly streams: Map<string, LiveStream>;
  catalogSynced: boolean;
  rosterRevision: number;
  refreshTimer: ReturnType<typeof setTimeout> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};

export type OutboxRunner = {
  readonly controller: AbortController;
  readonly sender: ReturnType<typeof startWorkspaceOutbox>;
};

export type ActiveScope = {
  credential: ReplicaCredential;
  inFlight: number;
  live: LiveSession | undefined;
  outbox: OutboxRunner | undefined;
};

interface CachedToken {
  readonly scopeKey: string;
  readonly accountId: string;
}

export interface ReplicaScopeManagerOptions {
  readonly stateDirectory: string;
  readonly store: WorkspaceReplicaStore;
  readonly lifetime: AbortSignal;
  readonly idleTimeoutMs: number;
  readonly startOutbox: typeof startWorkspaceOutbox;
  readonly fetch: typeof globalThis.fetch;
  readonly onStateChange?: (state: WorkspaceReplicaState) => void;
}

export interface ReplicaScopeManager {
  /** Active scopes keyed by Service origin plus account. */
  readonly active: Map<string, ActiveScope>;
  readonly snapshotState: () => WorkspaceReplicaState;
  readonly emitState: () => void;
  readonly generationOf: (key: string) => number;
  readonly linkMatches: (scope: WorkspaceReplicaScope) => boolean;
  readonly stopLive: (scope: ActiveScope) => void;
  readonly stopOutbox: (scope: ActiveScope) => void;
  readonly maybePruneScope: (key: string) => void;
  readonly forget: (scope: WorkspaceReplicaScope) => void;
  readonly getOrCreateScope: (credential: ReplicaCredential) => ActiveScope;
  readonly scheduleIdle: (key: string, scope: ActiveScope) => void;
  readonly ensureOutbox: (credential: ReplicaCredential) => OutboxRunner | undefined;
  readonly cachedToken: (tokenKey: string) => CachedToken | undefined;
  readonly rememberToken: (tokenKey: string, entry: CachedToken) => void;
  /** Abort every live session and outbox, returning the outbox completion promises to await. */
  readonly stopAll: () => readonly Promise<void>[];
}

/**
 * Per-Service scope bookkeeping for the Workspace replica: live sessions, idle timers, outbox runners,
 * scope generations, and cached personal-access-token scopes.
 */
export function createReplicaScopeManager(
  options: ReplicaScopeManagerOptions,
): ReplicaScopeManager {
  const { stateDirectory, store, lifetime } = options;
  const active = new Map<string, ActiveScope>();
  const tokens = new Map<string, CachedToken>();
  const generations = new Map<string, number>();

  function snapshotState(): WorkspaceReplicaState {
    let liveScopes = 0;
    let liveStreams = 0;
    let activeOutboxes = 0;
    for (const scope of active.values()) {
      if (scope.live) {
        liveScopes++;
        liveStreams += scope.live.streams.size;
      }
      if (scope.outbox) activeOutboxes++;
    }
    return { activeScopes: active.size, liveScopes, liveStreams, activeOutboxes };
  }

  function emitState(): void {
    options.onStateChange?.(snapshotState());
  }

  function generationOf(key: string): number {
    return generations.get(key) ?? 0;
  }

  function linkMatches(scope: WorkspaceReplicaScope): boolean {
    const link = loadAccountLink(stateDirectory);
    return (
      !link ||
      link.unlinkedAt !== undefined ||
      (link.service === scope.service && link.accountId === scope.accountId)
    );
  }

  function stopLive(scope: ActiveScope): void {
    const { live } = scope;
    if (!live) return;
    scope.live = undefined;
    clearTimeout(live.refreshTimer);
    clearTimeout(live.idleTimer);
    live.controller.abort();
    for (const stream of live.streams.values()) stream.controller.abort();
    live.streams.clear();
  }

  function stopOutbox(scope: ActiveScope): void {
    const { outbox } = scope;
    if (!outbox) return;
    scope.outbox = undefined;
    outbox.controller.abort();
  }

  function maybePruneScope(key: string): void {
    const scope = active.get(key);
    if (!scope || scope.inFlight > 0 || scope.live || scope.outbox) return;
    active.delete(key);
  }

  function forget(scope: WorkspaceReplicaScope): void {
    const key = workspaceScopeKey(scope);
    generations.set(key, generationOf(key) + 1);
    const existing = active.get(key);
    if (existing) {
      stopLive(existing);
      stopOutbox(existing);
      active.delete(key);
    }
    for (const [token, entry] of tokens) {
      if (entry.scopeKey === key) tokens.delete(token);
    }
    store.forget(scope);
    emitState();
  }

  function getOrCreateScope(credential: ReplicaCredential): ActiveScope {
    const key = workspaceScopeKey(credential);
    const existing = active.get(key);
    if (existing) {
      if (
        existing.credential.bearer !== credential.bearer ||
        existing.credential.receiptId !== credential.receiptId
      ) {
        stopLive(existing);
        stopOutbox(existing);
        existing.credential = credential;
        emitState();
      }
      return existing;
    }
    const created: ActiveScope = {
      credential,
      inFlight: 0,
      live: undefined,
      outbox: undefined,
    };
    active.set(key, created);
    return created;
  }

  function scheduleIdle(key: string, scope: ActiveScope): void {
    const { live } = scope;
    if (!live || live.controller.signal.aborted) return;
    clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      if (scope.live !== live || live.controller.signal.aborted) return;
      if (scope.inFlight > 0) {
        scheduleIdle(key, scope);
        return;
      }
      stopLive(scope);
      maybePruneScope(key);
      emitState();
    }, options.idleTimeoutMs);
    live.idleTimer.unref();
  }

  function ensureOutbox(credential: ReplicaCredential): OutboxRunner | undefined {
    if (lifetime.aborted || !linkMatches(credential) || store.receiptRevoked(credential)) {
      return undefined;
    }
    if (!store.nextMutation(credential)) return undefined;
    const key = workspaceScopeKey(credential);
    const scope = getOrCreateScope(credential);
    if (scope.outbox && !scope.outbox.controller.signal.aborted) {
      scope.outbox.sender.wake();
      return scope.outbox;
    }

    const controller = new AbortController();
    const sender = options.startOutbox({
      scope: credential,
      store,
      signal: controller.signal,
      canSend: () =>
        !lifetime.aborted && linkMatches(credential) && !store.receiptRevoked(credential),
      exitWhenEmpty: true,
      fetch: options.fetch,
    });
    const runner: OutboxRunner = { controller, sender };
    scope.outbox = runner;
    emitState();

    void sender.done
      .catch(() => {
        if (scope.outbox !== runner) return;
        controller.abort();
        console.error("The Workspace outbox stopped. A new command can retry queued writes.");
      })
      .finally(() => {
        if (scope.outbox !== runner) return;
        scope.outbox = undefined;
        if (
          !lifetime.aborted &&
          !controller.signal.aborted &&
          active.get(key) === scope &&
          linkMatches(scope.credential) &&
          !store.receiptRevoked(scope.credential) &&
          store.nextMutation(scope.credential)
        ) {
          ensureOutbox(scope.credential);
          return;
        }
        maybePruneScope(key);
        emitState();
      });

    return runner;
  }

  return {
    active,
    snapshotState: () => snapshotState(),
    emitState: () => emitState(),
    generationOf: (key) => generationOf(key),
    linkMatches: (scope) => linkMatches(scope),
    stopLive: (scope) => stopLive(scope),
    stopOutbox: (scope) => stopOutbox(scope),
    maybePruneScope: (key) => maybePruneScope(key),
    forget: (scope) => forget(scope),
    getOrCreateScope: (credential) => getOrCreateScope(credential),
    scheduleIdle: (key, scope) => scheduleIdle(key, scope),
    ensureOutbox: (credential) => ensureOutbox(credential),
    cachedToken: (tokenKey) => tokens.get(tokenKey),
    rememberToken: (tokenKey, entry) => {
      tokens.set(tokenKey, entry);
    },
    stopAll() {
      const scopes = [...active.values()];
      const outboxes = scopes.flatMap((scope) => (scope.outbox ? [scope.outbox.sender.done] : []));
      for (const scope of scopes) {
        stopLive(scope);
        stopOutbox(scope);
      }
      active.clear();
      return outboxes;
    },
  };
}

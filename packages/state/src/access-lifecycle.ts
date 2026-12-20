import {
  remoteAccessStorageKey,
  type AccessScopeCleanup,
  type AccessScopeCoordinator,
  type AccessScopeLease,
  type RemoteAccessScope,
} from "./access-scope.ts";

export type AccessFenceState = "closed" | "open";

export interface AccessFenceEntry {
  readonly scope: AccessScopeCleanup;
  readonly reason?: unknown;
}

/**
 * Durable record of closed access scopes. A shell adapts its storage (browser storage, SQLite)
 * to this port; the lifecycle owns the ordering rules around it.
 */
export interface AccessFenceStore {
  /** Durably records the scope as closed. Must not throw; persistence is best-effort. */
  markClosed(scope: AccessScopeCleanup, reason?: unknown): void;
  /**
   * Removes the closed record. A throw keeps the scope closed and rejects the authorization, so
   * the durable marker and the in-memory fence never disagree.
   */
  markOpen(scope: AccessScopeCleanup): void;
  /** Closed scopes whose cleanup may still be pending. */
  list(): AccessFenceEntry[];
  /**
   * Reports fence changes made outside this process (e.g. another browser tab). Must not fire for
   * this store's own `markClosed`/`markOpen` writes: the lifecycle calls them while it handles a
   * change, so echoing them back would re-enter it.
   */
  subscribe?(
    onExternalChange: (scope: AccessScopeCleanup, state: AccessFenceState) => void,
  ): () => void;
}

export type AccessLifecycleCoordinator = Pick<
  AccessScopeCoordinator,
  "clearService" | "clearEnvironment" | "authorizeService" | "authorizeEnvironment"
>;

export interface AccessLifecycle {
  /** Marks the Service closed, then erases its data. Never rejects. */
  closeService(origin: string): Promise<void>;
  /** Marks the Environment closed, then erases its data. No-op for an aborted lease. Never rejects. */
  closeEnvironment(lease: AccessScopeLease, reason?: unknown): Promise<void>;
  /** Replays a pending close, then commits the new owner before making the scope readable. */
  authorizeService(origin: string, commit?: () => void): Promise<void>;
  /** Replays a pending close, waits for its erasure, then clears the marker. */
  authorizeEnvironment(scope: RemoteAccessScope): Promise<void>;
  /**
   * Replays every listed close and follows external fence changes until the returned stop. Calling
   * it again before that stop returns the same stop without subscribing twice.
   */
  restore(): () => void;
}

function fenceKey(scope: AccessScopeCleanup): string {
  return scope.kind === "service"
    ? `service:${encodeURIComponent(scope.origin)}`
    : `environment:${remoteAccessStorageKey(scope)}`;
}

function sameScope(left: AccessScopeCleanup, right: AccessScopeCleanup): boolean {
  return fenceKey(left) === fenceKey(right);
}

const noop = (): void => undefined;

/** Thrown from the coordinator's open hook when a newer close superseded the authorization. */
const superseded = new Error("A newer close superseded this authorization.");

export function createAccessFenceLifecycle(
  coordinator: AccessLifecycleCoordinator,
  fences: AccessFenceStore,
): AccessLifecycle {
  // Sequence of the latest close per scope this lifecycle has not reopened. The counter is global and
  // never resets, so a pruned record cannot make an older authorization match a newer close.
  const closes = new Map<string, number>();
  let lastSequence = 0;
  let stopRestore: (() => void) | undefined;

  function listed(): AccessFenceEntry[] {
    try {
      return fences.list();
    } catch {
      // Unreadable durable storage leaves only the in-memory fences.
      return [];
    }
  }

  function pendingClose(scope: AccessScopeCleanup): AccessFenceEntry | undefined {
    return listed().find((entry) => sameScope(entry.scope, scope));
  }

  function noteClosed(scope: AccessScopeCleanup): void {
    lastSequence += 1;
    closes.set(fenceKey(scope), lastSequence);
  }

  function sequence(scope: AccessScopeCleanup): number {
    return closes.get(fenceKey(scope)) ?? 0;
  }

  function markClosed(scope: AccessScopeCleanup, reason: unknown): void {
    try {
      fences.markClosed(scope, reason);
    } catch {
      // The port must not throw; the in-memory fence still applies if it does.
    }
  }

  function clear(scope: AccessScopeCleanup, reason: unknown): Promise<void> {
    let cleanup: Promise<void>;
    try {
      cleanup =
        scope.kind === "service"
          ? coordinator.clearService(scope.origin)
          : coordinator.clearEnvironment(scope, reason);
    } catch {
      // A synchronous coordinator failure must not escape a close; the durable marker remains.
      return Promise.resolve();
    }
    return cleanup.catch(() => {
      // The closed scope stays unreadable and cleanup retries before authorization.
    });
  }

  function close(scope: AccessScopeCleanup, reason?: unknown): Promise<void> {
    noteClosed(scope);
    markClosed(scope, reason);
    return clear(scope, reason);
  }

  async function authorize(scope: AccessScopeCleanup, commit?: () => void): Promise<void> {
    const started = sequence(scope);
    const pending = pendingClose(scope);
    if (pending) void clear(pending.scope, pending.reason);
    let committed = false;
    const open = () => {
      // A close that landed while this authorization waited owns the marker now. Throwing keeps
      // the coordinator's closed entry, so the scope never becomes readable in memory.
      if (sequence(scope) !== started) throw superseded;
      fences.markOpen(scope);
      try {
        commit?.();
        committed = true;
      } catch (error) {
        if (started !== 0 || pending) markClosed(scope, pending?.reason);
        throw error;
      }
      closes.delete(fenceKey(scope));
    };
    try {
      await (scope.kind === "service"
        ? coordinator.authorizeService(scope.origin, open)
        : coordinator.authorizeEnvironment(scope, open));
      if (commit && !committed) throw superseded;
    } catch (error) {
      // The newer close won; the scope stays closed until an authorization started after it.
      if (error !== superseded || commit) throw error;
    }
  }

  function onExternalChange(scope: AccessScopeCleanup, state: AccessFenceState): void {
    if (state === "closed") {
      const reason = pendingClose(scope)?.reason;
      noteClosed(scope);
      void clear(scope, reason);
      return;
    }
    // Only a closure this lifecycle owns needs reopening; others would echo writes across tabs.
    if (!closes.has(fenceKey(scope))) return;
    authorize(scope).catch(() => {
      // The scope stays closed until a later authorization erases it.
    });
  }

  return {
    closeService: (origin) => close({ kind: "service", origin }),
    closeEnvironment(lease, reason) {
      try {
        if (lease.signal.aborted) return Promise.resolve();
        return close({ kind: "environment", ...lease.scope }, reason);
      } catch {
        // An unreadable lease must not escape a close.
        return Promise.resolve();
      }
    },
    authorizeService: (origin, commit) => authorize({ kind: "service", origin }, commit),
    authorizeEnvironment: (scope) => authorize({ kind: "environment", ...scope }),
    restore() {
      if (stopRestore) return stopRestore;
      for (const { scope, reason } of listed()) {
        noteClosed(scope);
        void clear(scope, reason);
      }
      let unsubscribe = noop;
      try {
        unsubscribe = fences.subscribe?.(onExternalChange) ?? unsubscribe;
      } catch {
        // Without external notifications, this process still applies its own closes.
      }
      const stop = () => {
        if (stopRestore !== stop) return;
        stopRestore = undefined;
        unsubscribe();
      };
      stopRestore = stop;
      return stop;
    },
  };
}

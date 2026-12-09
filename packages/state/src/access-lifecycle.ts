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
  /** Removes the closed record. Must not throw. */
  markOpen(scope: AccessScopeCleanup): void;
  /** Closed scopes whose cleanup may still be pending. */
  list(): AccessFenceEntry[];
  /** Reports fence changes made outside this process (e.g. another browser tab). */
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
  /** Replays a pending close, waits for its erasure, then clears the marker. */
  authorizeService(origin: string): Promise<void>;
  /** Replays a pending close, waits for its erasure, then clears the marker. */
  authorizeEnvironment(scope: RemoteAccessScope): Promise<void>;
  /** Replays every listed close and follows external fence changes until the returned stop. */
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

export function createAccessLifecycle(
  coordinator: AccessLifecycleCoordinator,
  fences: AccessFenceStore,
): AccessLifecycle {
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

  function markClosed(scope: AccessScopeCleanup, reason: unknown): void {
    try {
      fences.markClosed(scope, reason);
    } catch {
      // The port must not throw; the in-memory fence still applies if it does.
    }
  }

  function clear(scope: AccessScopeCleanup, reason: unknown): Promise<void> {
    const cleanup =
      scope.kind === "service"
        ? coordinator.clearService(scope.origin)
        : coordinator.clearEnvironment(scope, reason);
    return cleanup.catch(() => {
      // The closed scope stays unreadable and cleanup retries before authorization.
    });
  }

  function close(scope: AccessScopeCleanup, reason?: unknown): Promise<void> {
    markClosed(scope, reason);
    return clear(scope, reason);
  }

  async function authorize(scope: AccessScopeCleanup): Promise<void> {
    const pending = pendingClose(scope);
    if (pending) void clear(pending.scope, pending.reason);
    // The marker clears only if no newer close replaced the one this authorization erased.
    const open = () => {
      try {
        fences.markOpen(scope);
      } catch {
        // The port must not throw; a stale marker only replays an idempotent cleanup.
      }
    };
    await (scope.kind === "service"
      ? coordinator.authorizeService(scope.origin, open)
      : coordinator.authorizeEnvironment(scope, open));
  }

  function onExternalChange(scope: AccessScopeCleanup, state: AccessFenceState): void {
    if (state === "closed") {
      void clear(scope, pendingClose(scope)?.reason);
      return;
    }
    authorize(scope).catch(() => {
      // The scope stays closed until a later authorization erases it.
    });
  }

  return {
    closeService: (origin) => close({ kind: "service", origin }),
    closeEnvironment(lease, reason) {
      if (lease.signal.aborted) return Promise.resolve();
      return close({ kind: "environment", ...lease.scope }, reason);
    },
    authorizeService: (origin) => authorize({ kind: "service", origin }),
    authorizeEnvironment: (scope) => authorize({ kind: "environment", ...scope }),
    restore() {
      for (const { scope, reason } of listed()) void clear(scope, reason);
      return fences.subscribe?.(onExternalChange) ?? (() => undefined);
    },
  };
}

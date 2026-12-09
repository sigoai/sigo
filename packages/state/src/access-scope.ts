export interface RemoteAccessScope {
  readonly origin: string;
  readonly environmentId: string;
}

export type AccessScopeCleanup =
  | { readonly kind: "service"; readonly origin: string }
  | ({ readonly kind: "environment" } & RemoteAccessScope);

export function remoteAccessStorageKey({ origin, environmentId }: RemoteAccessScope): string {
  return `${encodeURIComponent(origin)}:${encodeURIComponent(environmentId)}`;
}

export function remoteAccessStoragePrefix(origin: string): string {
  return `${encodeURIComponent(origin)}:`;
}

export function readRemoteAccessStorageKey(key: string): RemoteAccessScope | undefined {
  const [origin, environmentId, extra] = key.split(":");
  if (!origin || environmentId === undefined || extra !== undefined) return undefined;
  try {
    return { origin: decodeURIComponent(origin), environmentId: decodeURIComponent(environmentId) };
  } catch {
    return undefined;
  }
}

const REMOTE_ENVIRONMENT = "remote:";

export function remoteEnvironmentKey(scope: RemoteAccessScope): string {
  return REMOTE_ENVIRONMENT + remoteAccessStorageKey(scope);
}

export function readRemoteEnvironmentKey(key: string): RemoteAccessScope | undefined {
  return key.startsWith(REMOTE_ENVIRONMENT)
    ? readRemoteAccessStorageKey(key.slice(REMOTE_ENVIRONMENT.length))
    : undefined;
}

export interface AccessScopeLease {
  readonly signal: AbortSignal;
  readonly scope: RemoteAccessScope;
}

interface ScopeGeneration {
  readonly lease: AccessScopeLease;
  readonly controller: AbortController;
  readonly writes: Set<Promise<unknown>>;
  readonly disposals: Set<() => void>;
}

interface ClosedScope {
  readonly scope: AccessScopeCleanup;
  readonly drained: Promise<unknown>;
  readonly reason: unknown;
  readonly environments: readonly RemoteAccessScope[];
  pending: Promise<void> | undefined;
  erased: boolean;
}

export type AccessScopeCoordinator = ReturnType<typeof createAccessScopeCoordinator>;

export function createAccessScopeCoordinator(
  erase: (scope: AccessScopeCleanup, environments: readonly RemoteAccessScope[]) => Promise<void>,
) {
  const generations = new Map<string, ScopeGeneration>();
  const closedServices = new Map<string, ClosedScope>();
  const closedEnvironments = new Map<string, ClosedScope>();
  const listeners = new Set<
    (
      scope: AccessScopeCleanup,
      environments: readonly RemoteAccessScope[],
      staleOnly: boolean,
    ) => void
  >();

  function closed(scope: RemoteAccessScope) {
    return (
      closedServices.has(scope.origin) || closedEnvironments.has(remoteAccessStorageKey(scope))
    );
  }

  function generation(scope: RemoteAccessScope): ScopeGeneration {
    const key = remoteAccessStorageKey(scope);
    const current = generations.get(key);
    if (current) return current;
    const controller = new AbortController();
    const retired = closedServices.get(scope.origin) ?? closedEnvironments.get(key);
    if (retired) controller.abort(retired.reason);
    const created: ScopeGeneration = {
      lease: { scope, signal: controller.signal },
      controller,
      writes: new Set(),
      disposals: new Set(),
    };
    if (!controller.signal.aborted) generations.set(key, created);
    return created;
  }

  function retry(entry: ClosedScope): Promise<void> {
    if (entry.erased) return Promise.resolve();
    entry.pending ??= entry.drained
      .then(() => erase(entry.scope, entry.environments))
      .then(
        () => {
          entry.erased = true;
        },
        (error: unknown) => {
          entry.pending = undefined;
          throw error;
        },
      );
    return entry.pending;
  }

  function clear(scope: AccessScopeCleanup, reason?: unknown): Promise<void> {
    const entries = scope.kind === "service" ? closedServices : closedEnvironments;
    const key = scope.kind === "service" ? scope.origin : remoteAccessStorageKey(scope);
    const existing = entries.get(key);
    if (existing) return retry(existing);

    const affected = takeGenerations(scope, () => true);
    // A narrower close may already have retired a generation that still has a native write in flight.
    const overlapping =
      scope.kind === "service"
        ? [...closedEnvironments.values()].filter((entry) => entry.scope.origin === scope.origin)
        : [closedServices.get(scope.origin)];
    const drained = Promise.allSettled([
      ...affected.flatMap((current) => [...current.writes]),
      ...overlapping.map((entry) => entry?.drained),
    ]);
    const environments = [
      ...affected.map(({ lease }) => lease.scope),
      ...overlapping.flatMap((entry) => entry?.environments ?? []),
    ];
    if (scope.kind === "environment") environments.push(scope);
    const entry: ClosedScope = {
      scope,
      drained,
      reason,
      environments,
      pending: undefined,
      erased: false,
    };
    entries.set(key, entry);
    const failures = notifyRetired(scope, affected, reason);
    return retry(entry).then(() => {
      if (failures.length) throw new AggregateError(failures, "Could not clear access scope.");
    });
  }

  function takeGenerations(
    scope: AccessScopeCleanup,
    matches: (lease: AccessScopeLease) => boolean,
  ) {
    const key = scope.kind === "service" ? scope.origin : remoteAccessStorageKey(scope);
    const affected: ScopeGeneration[] = [];
    for (const [id, current] of generations) {
      if (current.lease.scope.origin !== scope.origin) continue;
      if (scope.kind === "environment" && id !== key) continue;
      if (!matches(current.lease)) continue;
      generations.delete(id);
      affected.push(current);
    }
    return affected;
  }

  function notifyRetired(
    scope: AccessScopeCleanup,
    affected: readonly ScopeGeneration[],
    reason?: unknown,
    staleOnly = false,
  ): unknown[] {
    for (const { controller } of affected) controller.abort(reason);
    const failures: unknown[] = [];
    function notify(callback: () => void) {
      try {
        callback();
      } catch (error) {
        failures.push(error);
      }
    }
    for (const { disposals } of affected) {
      for (const dispose of disposals) notify(dispose);
      disposals.clear();
    }
    const environments = affected.map(({ lease }) => lease.scope);
    for (const listener of listeners) notify(() => listener(scope, environments, staleOnly));
    return failures;
  }

  return {
    isClosed(scope: RemoteAccessScope): boolean {
      return closed(scope);
    },
    lease: (scope: RemoteAccessScope): AccessScopeLease => generation(scope).lease,
    listen(
      listener: (
        scope: AccessScopeCleanup,
        environments: readonly RemoteAccessScope[],
        staleOnly: boolean,
      ) => void,
    ): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    track(lease: AccessScopeLease, dispose: () => void): () => void {
      if (lease.signal.aborted) {
        dispose();
        return () => undefined;
      }
      const { disposals } = generation(lease.scope);
      disposals.add(dispose);
      return () => disposals.delete(dispose);
    },
    async run<T>(lease: AccessScopeLease, work: () => Promise<T>): Promise<T | undefined> {
      if (lease.signal.aborted) return undefined;
      const { writes } = generation(lease.scope);
      const pending = Promise.resolve().then(() => (lease.signal.aborted ? undefined : work()));
      writes.add(pending);
      try {
        const value = await pending;
        return lease.signal.aborted ? undefined : value;
      } finally {
        writes.delete(pending);
      }
    },
    clearEnvironment(scope: RemoteAccessScope, reason?: unknown): Promise<void> {
      return clear({ kind: "environment", ...scope }, reason);
    },
    clearService(origin: string): Promise<void> {
      return clear({ kind: "service", origin });
    },
    retireStale(
      scope: AccessScopeCleanup,
      matches: (lease: AccessScopeLease) => boolean,
      changedService = false,
    ): void {
      const affected = takeGenerations(scope, matches);
      if (affected.length || changedService) notifyRetired(scope, affected, undefined, true);
    },
    async authorizeService(origin: string, beforeOpen?: () => void): Promise<void> {
      const entry = closedServices.get(origin);
      if (entry) await retry(entry);
      if (closedServices.get(origin) !== entry) return;
      beforeOpen?.();
      closedServices.delete(origin);
    },
    async authorizeEnvironment(scope: RemoteAccessScope, beforeOpen?: () => void): Promise<void> {
      const key = remoteAccessStorageKey(scope);
      const entry = closedEnvironments.get(key);
      if (entry) await retry(entry);
      if (closedEnvironments.get(key) !== entry) return;
      beforeOpen?.();
      closedEnvironments.delete(key);
    },
  };
}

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

interface ScopeLease {
  readonly signal: AbortSignal;
  readonly scope: RemoteAccessScope;
}

interface ScopeGeneration {
  readonly lease: ScopeLease;
  readonly controller: AbortController;
  readonly writes: Set<Promise<unknown>>;
  readonly disposals: Set<() => void>;
}

interface ClosedScope {
  readonly scope: AccessScopeCleanup;
  readonly drained: Promise<unknown>;
  readonly reason: unknown;
  pending: Promise<void> | undefined;
  erased: boolean;
}

export function createAccessScopeCoordinator(erase: (scope: AccessScopeCleanup) => Promise<void>) {
  const generations = new Map<string, ScopeGeneration>();
  const closedServices = new Map<string, ClosedScope>();
  const closedEnvironments = new Map<string, ClosedScope>();
  const listeners = new Set<
    (scope: AccessScopeCleanup, environments: readonly RemoteAccessScope[]) => void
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
      .then(() => erase(entry.scope))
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

    const affected: ScopeGeneration[] = [];
    for (const [id, current] of generations) {
      if (current.lease.scope.origin !== scope.origin) continue;
      if (scope.kind === "environment" && id !== key) continue;
      generations.delete(id);
      affected.push(current);
    }
    // A narrower close may already have retired a generation that still has a native write in flight.
    const overlapping =
      scope.kind === "service"
        ? [...closedEnvironments.values()].filter((entry) => entry.scope.origin === scope.origin)
        : [closedServices.get(scope.origin)];
    const drained = Promise.allSettled([
      ...affected.flatMap((current) => [...current.writes]),
      ...overlapping.map((entry) => entry?.drained),
    ]);
    const entry: ClosedScope = { scope, drained, reason, pending: undefined, erased: false };
    entries.set(key, entry);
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
    for (const listener of listeners) notify(() => listener(scope, environments));
    return retry(entry).then(() => {
      if (failures.length) throw new AggregateError(failures, "Could not clear access scope.");
    });
  }

  return {
    isClosed(scope: RemoteAccessScope): boolean {
      return closed(scope);
    },
    lease: (scope: RemoteAccessScope): ScopeLease => generation(scope).lease,
    listen(
      listener: (scope: AccessScopeCleanup, environments: readonly RemoteAccessScope[]) => void,
    ): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    track(lease: ScopeLease, dispose: () => void): () => void {
      if (lease.signal.aborted) {
        dispose();
        return () => undefined;
      }
      const { disposals } = generation(lease.scope);
      disposals.add(dispose);
      return () => disposals.delete(dispose);
    },
    async run<T>(lease: ScopeLease, work: () => Promise<T>): Promise<T | undefined> {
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
    async authorizeService(origin: string): Promise<void> {
      const entry = closedServices.get(origin);
      if (!entry) return;
      await retry(entry);
      if (closedServices.get(origin) === entry) closedServices.delete(origin);
    },
    async authorizeEnvironment(scope: RemoteAccessScope): Promise<void> {
      const key = remoteAccessStorageKey(scope);
      const entry = closedEnvironments.get(key);
      if (!entry) return;
      await retry(entry);
      if (closedEnvironments.get(key) === entry) closedEnvironments.delete(key);
    },
  };
}

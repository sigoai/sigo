import { notifyManager, type QueryClient, type QueryKey } from "@tanstack/react-query";

import {
  readRemoteEnvironmentKey,
  remoteEnvironmentKey,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "./access-scope.ts";

export const queryKeys: {
  service<T extends readonly unknown[]>(
    origin: string,
    ...parts: T
  ): readonly ["service", string, ...T];
  environment<T extends readonly unknown[]>(
    key: string,
    ...parts: T
  ): readonly ["environment", string, ...T];
  host<T extends readonly unknown[]>(...parts: T): readonly ["host", ...T];
} = {
  service: (origin, ...parts) => ["service", origin, ...parts],
  environment: (key, ...parts) => ["environment", key, ...parts],
  host: (...parts) => ["host", ...parts],
};

/**
 * A context's cleanup rules for query keys it owns. Generic scope matching lives here; contexts
 * declare their exceptions so this package never hard-codes another context's key shapes.
 */
export interface ScopeCleanupParticipant {
  /**
   * Extra keys outside the scope's namespace that this scope owns (e.g. cloud status for an
   * environment). Not consulted on `staleOnly` clears.
   */
  owns?(key: QueryKey, scope: AccessScopeCleanup): boolean;
  /** Keys to keep instead of removing; `onKept` replaces their data. */
  keep?(key: QueryKey, scope: AccessScopeCleanup, staleOnly: boolean): boolean;
  onKept?(client: QueryClient, scope: AccessScopeCleanup, staleOnly: boolean): void;
  /** Reset per-environment client state. */
  resetEnvironment?(client: QueryClient, environmentKey: string): void;
}

export function clearAccessQueries(
  client: QueryClient,
  scope: AccessScopeCleanup,
  affected: readonly RemoteAccessScope[],
  participants: readonly ScopeCleanupParticipant[],
  staleOnly = false,
): void {
  const environments = new Set(affected.map(remoteEnvironmentKey));
  if (!staleOnly && scope.kind === "environment") environments.add(remoteEnvironmentKey(scope));
  const inNamespace = (key: QueryKey) => {
    if (key[0] === "environment") {
      if (typeof key[1] !== "string") return false;
      if (staleOnly || scope.kind === "environment") return environments.has(key[1]);
      return readRemoteEnvironmentKey(key[1])?.origin === scope.origin;
    }
    if (key[0] !== "service" || key[1] !== scope.origin) return false;
    return scope.kind === "service";
  };
  const matches = (key: QueryKey) =>
    inNamespace(key) ||
    (!staleOnly && participants.some((participant) => participant.owns?.(key, scope) === true));
  const kept = (key: QueryKey) =>
    (staleOnly && key[0] === "service") ||
    participants.some((participant) => participant.keep?.(key, scope, staleOnly) === true);
  notifyManager.batch(() => {
    for (const key of environments)
      for (const participant of participants) participant.resetEnvironment?.(client, key);
    client.removeQueries({
      predicate: ({ queryKey }) => matches(queryKey) && !kept(queryKey),
    });
    const mutations = client.getMutationCache();
    for (const mutation of mutations.findAll({
      predicate: ({ options: mutationOptions }) =>
        mutationOptions.mutationKey !== undefined && matches(mutationOptions.mutationKey),
    }))
      mutations.remove(mutation);
    if (scope.kind === "service" && staleOnly) {
      const service = { queryKey: queryKeys.service(scope.origin) };
      void client.cancelQueries(service, { revert: false, silent: true });
      client.removeQueries({ ...service, type: "inactive" });
      // Keep mounted observers bound to their query while clearing old data and re-reading the new Account.
      void client.resetQueries(service);
    }
    for (const participant of participants) participant.onKept?.(client, scope, staleOnly);
  });
}

import { notifyManager, type QueryClient } from "@tanstack/react-query";

import type { AccessScopeCleanup, RemoteAccessScope } from "./access-scope.ts";

type ServiceScope = readonly ["service", string];
type EnvironmentScope = readonly ["environment", string];
type QueryScope = ServiceScope | EnvironmentScope | readonly ["host"];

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

export interface QueryScopeRegistry {
  register(scope: QueryScope, dispose: () => void): () => void;
  linkEnvironment(serviceOrigin: string, environmentKey: string): () => void;
  clear(scope: QueryScope): void;
}

export function createQueryScopeRegistry(client: QueryClient): QueryScopeRegistry {
  const registrations = new Map<string, Set<() => void>>();
  const environments = new Map<string, Map<string, number>>();
  return {
    register(scope, dispose) {
      const id = JSON.stringify(scope);
      let registered = registrations.get(id);
      if (!registered) {
        registered = new Set();
        registrations.set(id, registered);
      }
      const cleanup = () => dispose();
      registered.add(cleanup);
      return () => {
        registered.delete(cleanup);
        if (registered.size === 0 && registrations.get(id) === registered) registrations.delete(id);
      };
    },
    linkEnvironment(origin, key) {
      let linked = environments.get(origin);
      if (!linked) {
        linked = new Map();
        environments.set(origin, linked);
      }
      linked.set(key, (linked.get(key) ?? 0) + 1);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const count = linked.get(key) ?? 0;
        if (count > 1) linked.set(key, count - 1);
        else linked.delete(key);
        if (linked.size === 0 && environments.get(origin) === linked) environments.delete(origin);
      };
    },
    clear(scope) {
      const scopes: QueryScope[] = [scope];
      if (scope[0] === "service") {
        for (const key of environments.get(scope[1])?.keys() ?? []) {
          scopes.push(queryKeys.environment(key));
        }
        environments.delete(scope[1]);
      }
      const failures: unknown[] = [];
      notifyManager.batch(() => {
        for (const current of scopes) {
          const id = JSON.stringify(current);
          const disposals = registrations.get(id);
          registrations.delete(id);
          for (const dispose of disposals ?? []) {
            try {
              dispose();
            } catch (error) {
              failures.push(error);
            }
          }
          client.removeQueries({ queryKey: current });
          const mutations = client.getMutationCache();
          for (const mutation of mutations.findAll({ mutationKey: current })) {
            mutations.remove(mutation);
          }
        }
      });
      if (failures.length > 0) throw new AggregateError(failures, "Could not clear query scope.");
    },
  };
}

export function clearAccessQueries(
  client: QueryClient,
  scope: AccessScopeCleanup,
  affected: readonly RemoteAccessScope[],
  options: {
    readonly prefix: string;
    readonly separator: ":" | "|";
    resetEnvironment(key: string): void;
  },
): void {
  const { prefix, separator } = options;
  const environments = new Set(affected.map(({ environmentId }) => prefix + environmentId));
  if (scope.kind === "environment") environments.add(prefix + scope.environmentId);
  const matches = (key: readonly unknown[]) => {
    if (key[0] === "environment" && typeof key[1] === "string") {
      return scope.kind === "environment"
        ? environments.has(key[1])
        : key[1].slice(0, key[1].lastIndexOf(separator) + 1) === prefix;
    }
    if (key[0] !== "service" || key[1] !== scope.origin) return false;
    return (
      scope.kind === "service" ||
      (key[2] === "cloud" && key[3] === "status" && key[4] === scope.environmentId)
    );
  };
  notifyManager.batch(() => {
    for (const key of environments) options.resetEnvironment(key);
    client.removeQueries({
      predicate: ({ queryKey }) =>
        matches(queryKey) &&
        !(queryKey[0] === "service" && queryKey[2] === "accounts" && queryKey[3] === "session"),
    });
    const mutations = client.getMutationCache();
    for (const mutation of mutations.findAll({
      predicate: ({ options: mutationOptions }) =>
        mutationOptions.mutationKey !== undefined && matches(mutationOptions.mutationKey),
    }))
      mutations.remove(mutation);
    if (scope.kind === "service") {
      const sessionKey = queryKeys.service(scope.origin, "accounts", "session");
      void client.cancelQueries({ queryKey: sessionKey, exact: true });
      client.setQueryData(sessionKey, null);
    }
  });
}

import { notifyManager, type QueryClient } from "@tanstack/react-query";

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

export function clearAccessQueries(
  client: QueryClient,
  scope: AccessScopeCleanup,
  affected: readonly RemoteAccessScope[],
  resetEnvironment: (key: string) => void,
  staleOnly = false,
): void {
  const environments = new Set(affected.map(remoteEnvironmentKey));
  if (!staleOnly && scope.kind === "environment") environments.add(remoteEnvironmentKey(scope));
  const matches = (key: readonly unknown[]) => {
    if (key[0] === "environment") {
      if (typeof key[1] !== "string") return false;
      if (staleOnly || scope.kind === "environment") return environments.has(key[1]);
      return readRemoteEnvironmentKey(key[1])?.origin === scope.origin;
    }
    if (key[0] !== "service" || key[1] !== scope.origin) return false;
    if (staleOnly) return scope.kind === "service";
    return (
      scope.kind === "service" ||
      (key[2] === "cloud" && key[3] === "status" && key[4] === scope.environmentId)
    );
  };
  notifyManager.batch(() => {
    for (const key of environments) resetEnvironment(key);
    client.removeQueries({
      predicate: ({ queryKey }) =>
        matches(queryKey) &&
        !(
          queryKey[0] === "service" &&
          (staleOnly || (queryKey[2] === "accounts" && queryKey[3] === "session"))
        ),
    });
    const mutations = client.getMutationCache();
    for (const mutation of mutations.findAll({
      predicate: ({ options: mutationOptions }) =>
        mutationOptions.mutationKey !== undefined && matches(mutationOptions.mutationKey),
    }))
      mutations.remove(mutation);
    if (scope.kind === "service") {
      if (staleOnly) {
        const service = { queryKey: queryKeys.service(scope.origin) };
        void client.cancelQueries(service, { revert: false, silent: true });
        client.removeQueries({ ...service, type: "inactive" });
        // Keep mounted observers bound to their query while clearing old data and re-reading the new Account.
        void client.resetQueries(service);
      } else {
        const sessionKey = queryKeys.service(scope.origin, "accounts", "session");
        void client.cancelQueries({ queryKey: sessionKey, exact: true });
        client.setQueryData(sessionKey, null);
      }
    }
  });
}

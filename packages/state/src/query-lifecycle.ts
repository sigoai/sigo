import type { QueryClient } from "@tanstack/react-query";

import {
  createAccessLifecycle as createCoreAccessLifecycle,
  type AccessFenceStore,
  type AccessLifecycle,
  type AccessLifecycleCoordinator,
} from "./access-lifecycle.ts";
import type { AccessScopeCoordinator } from "./access-scope.ts";
import { clearAccessQueries, type ScopeCleanupParticipant } from "./query-scope.ts";

export interface QueryAccessLifecycle extends AccessLifecycle {
  /** Removes each closed scope's queries and mutations from `client` until the returned stop. */
  bindQueries(client: QueryClient, participants: readonly ScopeCleanupParticipant[]): () => void;
}

/** The access lifecycle with React Query cleanup, kept out of the React-free core entry. */
export function createAccessLifecycle(
  coordinator: AccessLifecycleCoordinator & Pick<AccessScopeCoordinator, "listen">,
  fences: AccessFenceStore,
): QueryAccessLifecycle {
  return {
    ...createCoreAccessLifecycle(coordinator, fences),
    bindQueries: (client, participants) =>
      coordinator.listen((scope, affected, staleOnly) => {
        clearAccessQueries(client, scope, affected, participants, staleOnly);
      }),
  };
}

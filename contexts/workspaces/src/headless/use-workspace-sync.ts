import { useLiveQuery } from "@tanstack/react-db";

import {
  getInternalTanStackCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncSession,
} from "../client/workspace-sync-client.ts";

// React headless bindings for the Workspace sync client (ADR-0059).
// Uses `@tanstack/react-db` internally so client shells never import TanStack DB directly.

export interface UseWorkspaceSyncCollectionResult<T extends Record<string, unknown>> {
  readonly items: readonly T[];
  readonly isReady: boolean;
}

/** Subscribes a React component to a Workspace sync collection via `@tanstack/react-db`. */
export function useWorkspaceSyncCollection<T extends Record<string, unknown>>(
  session: WorkspaceSyncSession,
  descriptor: WorkspaceSyncCollectionDescriptor<T>,
): UseWorkspaceSyncCollectionResult<T> {
  const collection = session.getCollection(descriptor);
  const internal = getInternalTanStackCollection(collection);
  const live = useLiveQuery({
    query: (q) => {
      if (!internal) return undefined;
      return q.from({ item: internal });
    },
  });
  const rawItems = Array.isArray(live.data) ? live.data : [];
  const items: T[] = [];
  for (const row of rawItems) {
    if (!row || typeof row !== "object") continue;
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (
        key === "$collectionId" ||
        key === "$hasPendingWrites" ||
        key === "$key" ||
        key === "$origin"
      ) {
        continue;
      }
      clean[key] = value;
    }
    const parsed = descriptor.schema.safeParse(clean);
    if (parsed.success) items.push(parsed.data);
  }
  return {
    items,
    isReady: live.isReady,
  };
}

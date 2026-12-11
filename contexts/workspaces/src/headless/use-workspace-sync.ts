import { useLiveQuery } from "@tanstack/react-db";
import { useEffect, useState } from "react";

import {
  getInternalTanStackCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncSession,
  type WorkspaceSyncStatus,
} from "../client/workspace-sync-client.ts";
import type { WorkspaceRole } from "../contract.ts";

// React headless bindings for the Workspace sync client (ADR-0059, SIGO-649, SIGO-650).
// Uses `@tanstack/react-db` internally so client shells never import TanStack DB directly.

export interface UseWorkspaceSyncCollectionResult<T extends Record<string, unknown>> {
  readonly items: readonly T[];
  readonly isReady: boolean;
}

export interface WorkspaceSyncStateSnapshot {
  readonly status: WorkspaceSyncStatus;
  readonly seq: number;
  readonly workspaceKey: string;
  readonly role: WorkspaceRole | null;
  readonly pendingCount: number;
  readonly isLeader: boolean;
}

function readSessionStateSnapshot(session: WorkspaceSyncSession): WorkspaceSyncStateSnapshot {
  return {
    status: session.getStatus(),
    seq: session.getSeq(),
    workspaceKey: session.getWorkspaceKey(),
    role: session.getRole(),
    pendingCount: session.getPendingCount(),
    isLeader: session.isLeader(),
  };
}

function snapshotsEqual(a: WorkspaceSyncStateSnapshot, b: WorkspaceSyncStateSnapshot): boolean {
  return (
    a.status === b.status &&
    a.seq === b.seq &&
    a.workspaceKey === b.workspaceKey &&
    a.role === b.role &&
    a.pendingCount === b.pendingCount &&
    a.isLeader === b.isLeader
  );
}

/** Subscribes a React component to a Workspace sync session's live status, cursor, role, and pending outbox count. */
export function useWorkspaceSyncState(session: WorkspaceSyncSession): WorkspaceSyncStateSnapshot {
  const [snapshot, setSnapshot] = useState<WorkspaceSyncStateSnapshot>(() =>
    readSessionStateSnapshot(session),
  );

  useEffect(() => {
    const sync = () => {
      const next = readSessionStateSnapshot(session);
      setSnapshot((prev) => (snapshotsEqual(prev, next) ? prev : next));
    };
    sync();
    return session.subscribe(sync);
  }, [session]);

  return snapshot;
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

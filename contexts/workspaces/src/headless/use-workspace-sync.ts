import { useStore } from "@sigo/state/react";
import { useEffect, useMemo, useState } from "react";

import {
  isWorkspaceSyncCollectionReady,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncSession,
  type WorkspaceSyncStatus,
} from "../client/workspace-sync-client.ts";
import type { WorkspaceRole } from "../contract.ts";

// React headless bindings for the Workspace sync client (ADR-0059, SIGO-649, SIGO-650).
// Exposes referentially stable, already-validated snapshots from the backing TanStack DB collection
// so React Compiler memoizes 10,000-Task filter/group/search derivations without redundant re-parsing.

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

/** Subscribes a React component to a Workspace sync collection with O(1) referentially stable snapshots. */
export function useWorkspaceSyncCollection<T extends Record<string, unknown>>(
  session: WorkspaceSyncSession,
  descriptor: WorkspaceSyncCollectionDescriptor<T>,
): UseWorkspaceSyncCollectionResult<T> {
  const { collection, store } = useMemo(() => {
    const nextCollection = session.getCollection(descriptor);
    return {
      collection: nextCollection,
      store: {
        subscribe: (listener: () => void) => nextCollection.subscribe(listener),
        getState: () => nextCollection.list(),
        getInitialState: () => nextCollection.list(),
      },
    };
  }, [session, descriptor]);
  const items = useStore(store, (state) => state);
  return {
    items,
    isReady: isWorkspaceSyncCollectionReady(collection),
  };
}

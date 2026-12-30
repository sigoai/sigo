import { hasLocalCollabDocument } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "@sigo/tasks/client";
import { resolveTaskStatus } from "@sigo/tasks/contract";
import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, type RefObject } from "react";

import { readPendingNewTaskCollabIds, removePendingNewTaskCollabId } from "./task-draft-storage.ts";
import {
  COLLAB_PREFETCH_BATCH_SIZE,
  COLLAB_PREFETCH_CONCURRENCY,
  COLLAB_PREFETCH_IDLE_DELAY_MS,
  COLLAB_PREFETCH_LARGE_WORKSPACE_DELAY_MS,
  COLLAB_PREFETCH_LARGE_WORKSPACE_THRESHOLD,
  scheduleIdleWork,
  selectOpenTaskRoomsForPrefetch,
  syncOneCollabRoom,
} from "./workspace-tasks-sync-helpers.ts";

interface UseWorkspaceCollabPrefetchOptions {
  readonly workspaceId: string | null;
  readonly service: URL | undefined;
  readonly session: WorkspaceSyncSession | null;
  readonly sessionOverride: WorkspaceSyncSession | undefined;
  readonly isOffline: boolean;
  readonly syncStatus: string;
  readonly sessionSeq: number;
  readonly collabSyncTrigger: number;
  readonly getAuthToken: () => Promise<string>;
  readonly pendingNewTaskCollabIdsRef: RefObject<Set<string>>;
  readonly activeCollabRoomsRef: RefObject<Set<string>>;
  readonly prefetchedCollabRoomsRef: RefObject<Set<string>>;
}

/** Push persisted offline New Task Yjs docs and idle-prefetch open Task rooms (ADR-0060). */
export function useWorkspaceCollabPrefetch({
  workspaceId,
  service,
  session,
  sessionOverride,
  isOffline,
  syncStatus,
  sessionSeq,
  collabSyncTrigger,
  getAuthToken,
  pendingNewTaskCollabIdsRef,
  activeCollabRoomsRef,
  prefetchedCollabRoomsRef,
}: UseWorkspaceCollabPrefetchOptions) {
  const getAuthTokenForEffect = useEffectEvent(() => getAuthToken());

  // Background push of persisted offline New Task Yjs docs + bounded idle batch prefetch of open Tasks (ADR-0060).
  useEffect(() => {
    if (
      !workspaceId ||
      !service ||
      !session ||
      sessionOverride ||
      isOffline ||
      syncStatus !== "synced"
    ) {
      return;
    }

    const controller = new AbortController();
    const activeWorkspaceId = workspaceId;
    const activeServiceOrigin = service.origin;
    let cancelIdlePrefetch: (() => void) | null = null;

    async function drainPendingNewTaskUploads(): Promise<void> {
      // 1. Always prioritize pushing locally-created New Task Yjs docs (persisted across reloads in localStorage),
      // even though they already exist in IndexedDB (`hasLocalCollabDocument === true`).
      // O(1) fast path when there are no pending uploads so 10k-Task initial/cached loads do zero work here.
      const persistedPendingIds = readPendingNewTaskCollabIds(
        activeServiceOrigin,
        activeWorkspaceId,
      );
      if (pendingNewTaskCollabIdsRef.current.size === 0 && persistedPendingIds.length === 0) {
        return;
      }

      const tasksCollection = session!.getCollection(tasksCollectionDescriptor);
      const combinedPendingIds = new Set<string>([
        ...pendingNewTaskCollabIdsRef.current,
        ...persistedPendingIds,
      ]);

      const pendingUploadRooms: { readonly taskId: string; readonly roomId: string }[] = [];
      for (const pendingTaskId of combinedPendingIds) {
        const task = tasksCollection.get(pendingTaskId);
        if (!task) {
          if (session!.getPendingCount() === 0) {
            // Task no longer exists after full sync (deleted/rejected before reload); drop stale queue entry.
            pendingNewTaskCollabIdsRef.current.delete(pendingTaskId);
            removePendingNewTaskCollabId(activeServiceOrigin, activeWorkspaceId, pendingTaskId);
          }
          continue;
        }
        if (task.deletedAt !== null || task.number === null) continue;
        const roomId = formatTaskDescriptionRoomId(pendingTaskId);
        if (activeCollabRoomsRef.current.has(roomId)) {
          // An open editor can still be offline or waiting for its first sync.
          // Keep even a restored upload pending so closing the editor retries it.
          pendingNewTaskCollabIdsRef.current.add(pendingTaskId);
          continue;
        }
        pendingUploadRooms.push({ taskId: pendingTaskId, roomId });
      }

      for (const item of pendingUploadRooms) {
        if (controller.signal.aborted) return;
        const ok = await syncOneCollabRoom({
          workspaceId: activeWorkspaceId,
          roomId: item.roomId,
          serviceOrigin: activeServiceOrigin,
          getToken: () => getAuthTokenForEffect(),
          signal: controller.signal,
        });
        if (ok && !controller.signal.aborted) {
          pendingNewTaskCollabIdsRef.current.delete(item.taskId);
          removePendingNewTaskCollabId(activeServiceOrigin, activeWorkspaceId, item.taskId);
          prefetchedCollabRoomsRef.current.add(item.roomId);
        }
      }
    }

    async function runIdleOpenTaskBatchPrefetch(): Promise<void> {
      if (controller.signal.aborted) return;
      const tasksCollection = session!.getCollection(tasksCollectionDescriptor);
      const statusesCollection = session!.getCollection(taskStatusesCollectionDescriptor);
      const statusById = new Map(statusesCollection.list().map((status) => [status.id, status]));

      const openTasks: TaskRow[] = [];
      for (const task of tasksCollection.list()) {
        if (task.deletedAt !== null || task.number === null) continue;
        const status = resolveTaskStatus(task.statusId, statusById);
        if (!status || (status.category !== "completed" && status.category !== "canceled")) {
          openTasks.push(task);
        }
      }
      if (openTasks.length === 0) return;

      const handled = new Set<string>([
        ...activeCollabRoomsRef.current,
        ...prefetchedCollabRoomsRef.current,
      ]);
      const roomsToPrefetch = selectOpenTaskRoomsForPrefetch(
        openTasks,
        handled,
        COLLAB_PREFETCH_BATCH_SIZE,
      );
      if (roomsToPrefetch.length === 0) return;

      let cursor = 0;
      async function worker(): Promise<void> {
        while (!controller.signal.aborted && cursor < roomsToPrefetch.length) {
          const roomId = roomsToPrefetch[cursor];
          cursor += 1;
          if (!roomId || activeCollabRoomsRef.current.has(roomId)) continue;
          const alreadyCached = await hasLocalCollabDocument(activeWorkspaceId, roomId);
          if (controller.signal.aborted) return;
          if (alreadyCached) {
            prefetchedCollabRoomsRef.current.add(roomId);
            continue;
          }
          const ok = await syncOneCollabRoom({
            workspaceId: activeWorkspaceId,
            roomId,
            serviceOrigin: activeServiceOrigin,
            getToken: () => getAuthTokenForEffect(),
            signal: controller.signal,
          });
          if (ok) {
            prefetchedCollabRoomsRef.current.add(roomId);
          }
        }
      }

      const workerCount = Math.min(COLLAB_PREFETCH_CONCURRENCY, roomsToPrefetch.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    const timer = setTimeout(() => {
      void drainPendingNewTaskUploads().then(() => {
        if (controller.signal.aborted) return;
        const taskCount = session.getCollection(tasksCollectionDescriptor).size;
        if (taskCount === 0) return;
        const idleDelay =
          taskCount >= COLLAB_PREFETCH_LARGE_WORKSPACE_THRESHOLD
            ? COLLAB_PREFETCH_LARGE_WORKSPACE_DELAY_MS
            : COLLAB_PREFETCH_IDLE_DELAY_MS;
        cancelIdlePrefetch = scheduleIdleWork(() => {
          void runIdleOpenTaskBatchPrefetch();
        }, idleDelay);
      });
    }, 150);

    return () => {
      clearTimeout(timer);
      cancelIdlePrefetch?.();
      controller.abort();
    };
  }, [
    sessionSeq,
    syncStatus,
    collabSyncTrigger,
    isOffline,
    service,
    session,
    sessionOverride,
    workspaceId,
    activeCollabRoomsRef,
    prefetchedCollabRoomsRef,
    pendingNewTaskCollabIdsRef,
  ]);
}

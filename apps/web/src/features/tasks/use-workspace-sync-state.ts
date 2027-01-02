import { bindCollabWorkspace, collabScopeKey } from "@sigo/collab/client";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { discussionOfLinkedTask } from "@sigo/tasks/client";
import {
  CREATE_TASK_MUTATION,
  CREATE_MANY_TASKS_MUTATION,
  createManyTasksResultSchema,
  type CreateTaskResult,
  RESTORE_TASK_MUTATION,
  UNDO_TASK_DISPOSITION_MUTATION,
  UNDO_TASK_BULK_MUTATION,
  UNDO_TASK_LABELS_MUTATION,
  createTaskResultSchema,
  taskParentRecoveryNotice,
  restoreTaskResultSchema,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncStoredRows } from "@sigo/workspaces/client";
import {
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
  type Workspace,
  type WorkspaceRole,
} from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
  type WorkspaceSyncProgress,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import {
  resetWorkspaceDocumentDownloads,
  ensureDocumentOfflineReasonsHydrated,
} from "../documents/document-offline-manager.ts";
import {
  resetWorkspaceDocumentSearch,
  ensureDocumentSearchIndexHydrated,
  syncWorkspaceDocumentSearchMetadata,
} from "../documents/document-search-registry.ts";
import { logSyncProtocolError } from "../environment/sync-protocol-log.ts";
import { canUseWebLease, getWebAccessLease, webAccess } from "../security/access-scopes.ts";
import { TASK_COMMENT_TEXT_MUTATIONS } from "./refused-task-comments.ts";
import { isShownInPlace } from "./rejection-shown-in-place.ts";
import { rememberSyncedWorkspaceId } from "./task-draft-storage.ts";
import { taskLabelReplayNotice } from "./task-label-replay-notice.ts";
import {
  isTaskStatusMoveMutationType,
  taskStatusMoveReplayNotice,
} from "./task-status-move-notice.ts";
import { observeRecovery } from "./workspace-recovery-floor.ts";
import { WORKSPACE_SYNC_COLLECTIONS } from "./workspace-sync-collections.ts";
import {
  TOAST_AUTO_DISMISS_MS,
  createSyncTokenProvider,
  clearRevokedWorkspaceData,
  formatMutationRejectionMessage,
  formatTaskMoveRejection,
  readSessionSyncFields,
  type ActiveSessionSnapshot,
  type TaskToastNotice,
} from "./workspace-tasks-sync-helpers.ts";

const RECOVERABLE_TEXT_MUTATIONS = new Set([
  ...TASK_COMMENT_TEXT_MUTATIONS,
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
]);

const NO_SESSION = {
  workspaceId: null,
  session: null,
  ...readSessionSyncFields(null),
  replicaPhase: "hydrating",
} as const;

interface UseWorkspaceSyncStateOptions {
  readonly workspace: Workspace | undefined;
  readonly sessionOverride: WorkspaceSyncSession | undefined;
  readonly serviceOrigin: string;
  readonly accountId: string | undefined;
  readonly desktopHost?: DesktopHost | undefined;
  readonly openTaskKey: string | undefined;
  readonly initialFirstLoad: boolean | undefined;
  readonly initialProgress: WorkspaceSyncProgress | null | undefined;
  readonly initialToast: TaskToastNotice | null | undefined;
  readonly onAccessRevoked: ((reason: string) => void) | undefined;
  readonly onRosterUpdated: (() => void) | undefined;
  readonly onRoleChanged: ((role: WorkspaceRole) => void) | undefined;
  readonly undoStackRef: RefObject<{ remove(mutationId: string): void; clear(): void }>;
}

export function useWorkspaceSyncState({
  workspace,
  sessionOverride,
  serviceOrigin,
  accountId,
  desktopHost,
  openTaskKey,
  initialFirstLoad,
  initialProgress,
  initialToast,
  onAccessRevoked,
  onRosterUpdated,
  onRoleChanged,
  undoStackRef,
}: UseWorkspaceSyncStateOptions) {
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef(1);

  const [store] = useState(() =>
    createStore<ActiveSessionSnapshot>(() => ({
      workspaceId: sessionOverride && workspace ? workspace.id : null,
      session: sessionOverride ?? null,
      ...readSessionSyncFields(sessionOverride ?? null),
      replicaPhase: initialFirstLoad ? "first-load" : sessionOverride ? "ready" : "hydrating",
      loadProgress: initialProgress ?? null,
      toastNotice: initialToast ?? null,
    })),
  );
  const activeState = useStore(store, (state) => state);

  function showToast(notice: Omit<TaskToastNotice, "id">): () => void {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    const id = toastIdRef.current;
    toastIdRef.current += 1;
    store.setState({ toastNotice: { ...notice, id } });
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      if (store.getState().toastNotice?.id === id) {
        store.setState({ toastNotice: null });
      }
    }, TOAST_AUTO_DISMISS_MS);
    return () => {
      if (store.getState().toastNotice?.id === id) dismissToast();
    };
  }

  function dismissToast(): void {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    store.setState({ toastNotice: null });
  }

  const handleRevoked = useEffectEvent((revokedWorkspaceId: string, reason: string) => {
    clearRevokedWorkspaceData(serviceOrigin, revokedWorkspaceId);
    onAccessRevoked?.(reason);
  });

  const handleRosterUpdated = useEffectEvent(() => onRosterUpdated?.());
  const handleRoleChanged = useEffectEvent((nextRole: WorkspaceRole) => {
    if (workspace?.role !== nextRole) onRoleChanged?.(nextRole);
  });

  const handleRejected = useEffectEvent((rejection: WorkspaceMutationRejection) => {
    undoStackRef.current.remove(rejection.mutationId);
    if (isShownInPlace(rejection)) return;
    const labelUndoConflict =
      rejection.type === UNDO_TASK_LABELS_MUTATION && rejection.code === "CONFLICT";
    const copy =
      labelUndoConflict ||
      rejection.type === UNDO_TASK_BULK_MUTATION ||
      (rejection.type === UNDO_TASK_DISPOSITION_MUTATION && rejection.code === "CONFLICT")
        ? { message: "Could not undo", detail: rejection.reason }
        : (formatTaskMoveRejection(rejection) ?? {
            message: formatMutationRejectionMessage(rejection),
          });
    showToast({ kind: labelUndoConflict ? "info" : "rejected", ...copy, undoable: false });
  });

  const handleAcknowledged = useEffectEvent((type: string, result: unknown) => {
    const statusNotice = isTaskStatusMoveMutationType(type)
      ? taskStatusMoveReplayNotice(type, result)
      : undefined;
    if (statusNotice) {
      showToast(statusNotice);
      return;
    }
    const skippedNotice = taskLabelReplayNotice(type, result);
    if (skippedNotice) {
      showToast(skippedNotice);
      return;
    }

    const recoveringBatch = type === CREATE_MANY_TASKS_MUTATION;
    const isRestore = type === RESTORE_TASK_MUTATION;
    let recovered: CreateTaskResult[];
    if (recoveringBatch) {
      const parsed = createManyTasksResultSchema.safeParse(result);
      if (!parsed.success) return;
      recovered = parsed.data.tasks.filter(({ recovery }) => recovery);
    } else {
      if (type !== CREATE_TASK_MUTATION && !isRestore) return;
      const parsed = (isRestore ? restoreTaskResultSchema : createTaskResultSchema).safeParse(
        result,
      );
      if (!parsed.success) return;
      recovered = [parsed.data];
    }
    const first = recovered[0];
    if (!first?.recovery || !first.task.identifier) return;
    const notice = taskParentRecoveryNotice(
      first.task.identifier,
      first.recovery,
      isRestore ? "restored" : "created",
    );
    const additional = recovered
      .slice(1)
      .flatMap(({ task, recovery }) =>
        recovery && task.identifier
          ? [taskParentRecoveryNotice(task.identifier, recovery, "created").message]
          : [],
      );
    showToast({
      kind: "info",
      ...notice,
      ...(additional.length > 0 && {
        detail: [notice.detail, ...additional].filter(Boolean).join(" "),
      }),
      ...(!isRestore && {
        recoveredTask: {
          identifier: first.task.identifier,
          parentIdentifier: first.recovery.parentIdentifier,
        },
      }),
      undoable: false,
    });
  });

  // The page may show a Task from the start, and then with what was said about it.
  const discussionOnFirstPage = useEffectEvent((stored: WorkspaceSyncStoredRows) =>
    openTaskKey === undefined ? undefined : discussionOfLinkedTask(stored, openTaskKey),
  );

  const workspaceId = workspace?.id ?? null;

  useEffect(() => {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    undoStackRef.current.clear();

    if (!workspaceId) {
      store.setState({
        ...NO_SESSION,
        loadProgress: null,
        toastNotice: null,
      });
      return;
    }

    if (sessionOverride) {
      store.setState({
        workspaceId,
        session: sessionOverride,
        ...readSessionSyncFields(sessionOverride),
        replicaPhase: initialFirstLoad ? "first-load" : "ready",
        loadProgress: initialProgress ?? null,
        toastNotice: initialToast ?? null,
      });
      const unsubSync = sessionOverride.subscribe(() =>
        store.setState(readSessionSyncFields(sessionOverride)),
      );
      const unsubRejected = sessionOverride.onMutationRejected((rejection) =>
        handleRejected(rejection),
      );
      const docsCollection = sessionOverride.getCollection(documentsCollectionDescriptor);
      syncWorkspaceDocumentSearchMetadata(workspaceId, docsCollection.list());
      const unsubDocs = docsCollection.subscribe(() => {
        syncWorkspaceDocumentSearchMetadata(workspaceId, docsCollection.list());
      });
      return () => {
        unsubSync();
        unsubRejected();
        unsubDocs();
      };
    }

    if (!serviceOrigin || !accountId) {
      store.setState({
        ...NO_SESSION,
        loadProgress: null,
        toastNotice: null,
      });
      return;
    }

    // The lease is tied to the Service access epoch, including logout in another tab.
    const lease = getWebAccessLease({ origin: serviceOrigin, environmentId: "" });
    if (!canUseWebLease(lease)) return;
    let cancelled = false;
    rememberSyncedWorkspaceId(serviceOrigin, workspaceId);
    const bindRooms = (recoveryGeneration: number) => {
      if (cancelled) return;
      const before = collabScopeKey(workspaceId);
      bindCollabWorkspace({ workspaceId, accountId, serviceOrigin, recoveryGeneration });
      if (before === collabScopeKey(workspaceId)) return;
      undoStackRef.current.clear();
      resetWorkspaceDocumentDownloads(workspaceId);
      resetWorkspaceDocumentSearch(workspaceId);
      void ensureDocumentSearchIndexHydrated(workspaceId);
      void ensureDocumentOfflineReasonsHydrated(workspaceId);
    };
    const nextSession = openWorkspaceSyncSession({
      onRecoveryStatus: (status) => {
        if (!cancelled) observeRecovery(serviceOrigin, workspaceId, status);
      },
      onRecoveryGenerationChanged: bindRooms,
      workspaceId,
      serviceOrigin,
      accountId,
      getToken: createSyncTokenProvider(new URL(serviceOrigin), desktopHost),
      collections: WORKSPACE_SYNC_COLLECTIONS,
      startAt: discussionOnFirstPage,
      archiveRejectedTypes: RECOVERABLE_TEXT_MUTATIONS,
      onRosterUpdated: () => {
        if (!cancelled) handleRosterUpdated();
      },
      onProgress: (progress) => {
        if (!cancelled) store.setState({ loadProgress: progress });
      },
      onMutationAcknowledged: (type, ack) => {
        if (!cancelled) handleAcknowledged(type, ack.result);
      },
      onProtocolError: (error) => logSyncProtocolError(`Workspace ${workspaceId}`, error),
      onAccessRevoked: (reason) => {
        if (!cancelled) handleRevoked(workspaceId, reason);
      },
    });

    const untrack = webAccess.track(lease, () => {
      cancelled = true;
      nextSession.close();
      store.setState({
        ...NO_SESSION,
      });
    });

    store.setState({
      workspaceId,
      session: nextSession,
      ...readSessionSyncFields(nextSession),
      replicaPhase: "hydrating",
      loadProgress: null,
      toastNotice: null,
    });

    let lastReportedRole: WorkspaceRole | null = null;
    const unsubSync = nextSession.subscribe(() => {
      if (cancelled) return;
      const fields = readSessionSyncFields(nextSession);
      store.setState(fields);
      if (fields.role !== null && fields.role !== lastReportedRole) {
        lastReportedRole = fields.role;
        handleRoleChanged(fields.role);
      }
    });
    const unsubRejected = nextSession.onMutationRejected((rejection) => {
      if (!cancelled) handleRejected(rejection);
    });
    const docsCollection = nextSession.getCollection(documentsCollectionDescriptor);
    const syncDocIndex = () => {
      if (!cancelled) syncWorkspaceDocumentSearchMetadata(workspaceId, docsCollection.list());
    };
    const unsubDocs = docsCollection.subscribe(syncDocIndex);

    void nextSession.localReady.then(() => {
      if (cancelled) return;
      bindRooms(nextSession.getRecoveryGeneration?.() ?? 1);
      void ensureDocumentSearchIndexHydrated(workspaceId).then(syncDocIndex);
      void ensureDocumentOfflineReasonsHydrated(workspaceId);
      syncDocIndex();
      // Cached open (seq > 0) or already synced paints immediately with zero skeleton (Decision 0124).
      if (nextSession.getSeq() > 0 || nextSession.getStatus() === "synced") {
        store.setState({ replicaPhase: "ready" });
      } else {
        store.setState({ replicaPhase: "first-load" });
      }
    });
    void nextSession.ready
      .then(() => {
        if (!cancelled) store.setState({ replicaPhase: "ready", loadProgress: null });
      })
      .catch(() => {
        if (!cancelled) store.setState({ replicaPhase: "ready" });
      });

    return () => {
      cancelled = true;
      untrack();
      unsubSync();
      unsubRejected();
      unsubDocs();
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      nextSession.close();
    };
  }, [
    accountId,
    desktopHost,
    initialFirstLoad,
    initialProgress,
    initialToast,
    serviceOrigin,
    sessionOverride,
    store,
    undoStackRef,
    workspaceId,
  ]);

  return { store, activeState, showToast, dismissToast };
}

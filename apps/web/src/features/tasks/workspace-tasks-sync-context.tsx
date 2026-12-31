import { collabScopeKey, persistLocalCollabMarkdown } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { canMutateTasks } from "@sigo/tasks/contract";
import { uuidv7, type WorkspaceRole } from "@sigo/workspaces/contract";
import { createContext, use, useEffect, useEffectEvent, useRef, useState } from "react";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import {
  clearActiveWorkspaceTasksBridge,
  setActiveWorkspaceTasksBridge,
} from "./active-workspace-tasks-bridge.ts";
import { useRefusedTaskComments } from "./refused-task-comments.ts";
import { useUnfinishedTaskComments } from "./send-task-comment.ts";
import { taskCommentDrafts } from "./task-comment-drafts.ts";
import { addPendingNewTaskCollabId, removePendingNewTaskCollabId } from "./task-draft-storage.ts";
import {
  createTaskUndoStack,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";
import { useCollabPrefetchScope } from "./use-collab-scope.ts";
import type { NewTaskSubmit } from "./use-task-submission.ts";

// The replica keeps Tasks plus the Projects and Document titles the Command palette finds (SIGO-739).

// Workspace-scoped sync session, offline status, per-window Task Undo stack, and non-blocking
// feedback toasts shared by the Workspace top bar, Task list (SIGO-653), Task detail (SIGO-654),
// and `Cmd+K` Task search (SIGO-655).

const WorkspaceTasksContext = createContext<WorkspaceTasksContextValue | null>(null);

export {
  COLLAB_PREFETCH_BATCH_SIZE,
  formatMutationRejectionMessage,
  selectOpenTaskRoomsForPrefetch,
} from "./workspace-tasks-sync-helpers.ts";
import {
  createSyncTokenProvider,
  updateCollabPendingCounts,
  type CollabPendingCountsState,
  type WorkspaceTasksContextValue,
  type WorkspaceTasksSyncProviderProps,
} from "./workspace-tasks-sync-helpers.ts";

export type {
  TaskToastNotice,
  WorkspaceTasksContextValue,
  WorkspaceTasksSyncProviderProps,
} from "./workspace-tasks-sync-helpers.ts";
import { useOutdatedChangeRecovery } from "./use-outdated-change-recovery.ts";
import { useTaskDescriptionConversions } from "./use-task-description-conversions.ts";
import { useWorkspaceCollabPrefetch } from "./use-workspace-collab-prefetch.ts";
import { useWorkspaceSyncState } from "./use-workspace-sync-state.ts";
import { useWorkspaceTaskActions } from "./use-workspace-task-actions.ts";
import { WorkspaceCommentFiles } from "./workspace-comment-files.tsx";

export function WorkspaceTasksSyncProvider(props: WorkspaceTasksSyncProviderProps) {
  const desktopHost = useDesktopHost();
  if (props.sessionOverride) {
    return (
      <ActiveWorkspaceTasksSyncProvider
        {...props}
        service={undefined}
        desktopHost={desktopHost}
        serviceOrigin="https://api.sigo.sh"
      />
    );
  }
  return <LiveWorkspaceTasksSyncProvider {...props} />;
}

function LiveWorkspaceTasksSyncProvider(props: WorkspaceTasksSyncProviderProps) {
  const { service } = useAccountScope();
  const desktopHost = useDesktopHost();
  const desktopSnapshot = useDesktopHostSnapshot(desktopHost);
  const browser = useBrowserAccountSession(desktopHost ? undefined : service).data;
  const accountId = desktopHost ? desktopSnapshot?.accountId : browser?.user.id;
  return (
    <ActiveWorkspaceTasksSyncProvider
      {...props}
      service={service}
      accountId={accountId}
      desktopHost={desktopHost}
      serviceOrigin={service?.origin ?? ""}
    />
  );
}

function ActiveWorkspaceTasksSyncProvider({
  workspace,
  members,
  currentAccountId: explicitAccountId,
  onAccessRevoked,
  onRosterUpdated,
  onRoleChanged,
  onManageLabels,
  viewLink,
  openTaskKey,
  sessionOverride,
  resolveTaskIdentifierOverride,
  taskCreationEnabled = true,
  initialFirstLoad,
  initialProgress,
  initialOffline,
  initialPendingCount,
  initialToast,
  service,
  desktopHost,
  serviceOrigin,
  accountId,
  children,
}: WorkspaceTasksSyncProviderProps & {
  readonly service: URL | undefined;
  readonly desktopHost: DesktopHost | undefined;
  readonly serviceOrigin: string;
  readonly accountId?: string | undefined;
}) {
  const [newTaskOpen, setNewTaskOpenState] = useState(false);
  const [newTaskInitialTitle, setNewTaskInitialTitle] = useState<string | undefined>(undefined);
  const [newTaskInitialProjectId, setNewTaskInitialProjectId] = useState<string | undefined>(
    undefined,
  );
  const [collabPendingState, setCollabPendingState] = useState<CollabPendingCountsState>({
    workspaceId: null,
    counts: {},
  });
  const [browserOnline, setBrowserOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );

  function setNewTaskOpen(open: boolean) {
    setNewTaskOpenState(open);
    if (!open) {
      setNewTaskInitialTitle(undefined);
      setNewTaskInitialProjectId(undefined);
    }
  }

  const undoStackRef = useRef(createTaskUndoStack());
  const [collabSyncTrigger, setCollabSyncTrigger] = useState(0);

  const workspaceId = workspace?.id ?? null;

  const { activeState, showToast, dismissToast } = useWorkspaceSyncState({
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
  });

  const session =
    workspaceId !== null && activeState.workspaceId === workspaceId ? activeState.session : null;

  useEffect(() => {
    if (typeof window === "undefined" || !session) return;
    const handleOnline = () => {
      setBrowserOnline(true);
      session.reconnect();
    };
    const handleOffline = () => {
      setBrowserOnline(false);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [session]);

  const role: WorkspaceRole = activeState.role ?? workspace?.role ?? "guest";
  const canUndo = workspace !== undefined && activeState.syncStatus !== "upgrade-required";
  const canMutate = canUndo && canMutateTasks(role);
  const workspaceKey = activeState.workspaceKey || workspace?.key || "";
  const activeCollabPending =
    collabPendingState.workspaceId === workspaceId
      ? Object.values(collabPendingState.counts).reduce((sum, count) => sum + count, 0)
      : 0;
  const pendingCount = initialPendingCount ?? activeState.pendingCount + activeCollabPending;
  // Before the stored changes are read, a count of none would be wrong.
  const reportedWorkspaceId =
    activeState.session && activeState.replicaPhase !== "hydrating"
      ? activeState.workspaceId
      : null;
  const syncStopped = activeState.syncStatus === "upgrade-required";
  useEffect(() => {
    if (reportedWorkspaceId === null) return;
    desktopHost?.update.reportUnsynced(reportedWorkspaceId, { changes: pendingCount, syncStopped });
  }, [desktopHost, pendingCount, reportedWorkspaceId, syncStopped]);
  const isOffline = initialOffline ?? (!browserOnline || activeState.syncStatus === "disconnected");
  const isDesktop = desktopHost !== undefined;
  const isHydrating =
    initialFirstLoad === undefined &&
    sessionOverride === undefined &&
    activeState.replicaPhase === "hydrating" &&
    activeState.syncStatus !== "synced";
  const isFirstLoad =
    initialFirstLoad ??
    (activeState.replicaPhase === "first-load" &&
      activeState.syncStatus !== "synced" &&
      browserOnline);

  const memberSelf = members.find((member) => member.you);
  // The account is known before the members are.
  const currentAccountId = explicitAccountId ?? memberSelf?.accountId ?? accountId ?? null;

  const {
    createTask,
    createTaskBatch,
    updateTask,
    deleteTask,
    restoreTask,
    resolveTaskIdentifier,
    showInfoToast,
    moveTask,
    changeTaskRelations,
    recordWorkspaceUndo,
    undoLast,
  } = useWorkspaceTaskActions({
    session,
    workspaceKey,
    canMutate,
    canUndo,
    currentAccountId,
    service,
    desktopHost,
    resolveTaskIdentifierOverride,
    undoStackRef,
    showToast,
    dismissToast,
  });

  const handleUndoShortcut = useEffectEvent(() => {
    undoLast();
  });

  // Per-window `Cmd+Z` / `Ctrl+Z` undoes the last Task change when focus is outside editable inputs / Yjs editors.
  useEffect(() => {
    if (!canUndo || !session || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTaskComposingKey(event) || event.defaultPrevented) return;
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      if (isEditableShortcutTarget(event.target)) return;
      if (undoStackRef.current.size() === 0) return;
      event.preventDefault();
      handleUndoShortcut();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canUndo, session]);

  const {
    collabScope,
    pendingNewTaskCollabIdsRef,
    activeCollabRoomsRef,
    prefetchedCollabRoomsRef,
    setCollabRoomActive,
  } = useCollabPrefetchScope(workspaceId, () => setCollabSyncTrigger((n) => n + 1));
  async function getAuthToken(): Promise<string> {
    if (!service) return "";
    return createSyncTokenProvider(service, desktopHost)();
  }

  const commentDrafts = taskCommentDrafts({
    serviceOrigin,
    workspaceId: workspaceId ?? "",
    accountId: currentAccountId ?? "",
  });
  useRefusedTaskComments(session, commentDrafts, showToast);
  useUnfinishedTaskComments(session, commentDrafts, currentAccountId);
  const outdatedChangeRecovery = useOutdatedChangeRecovery(session);
  const descriptionConversion = useTaskDescriptionConversions(
    workspaceId && service && session && currentAccountId && canMutate
      ? { workspaceId, serviceOrigin, session, accountId: currentAccountId, getToken: getAuthToken }
      : null,
    isOffline,
    recordWorkspaceUndo,
  );

  function setCollabPendingCount(roomId: string, count: number): void {
    setCollabPendingState((prev) => updateCollabPendingCounts(prev, workspaceId, roomId, count));
  }

  const createTaskFromDraft: NewTaskSubmit = ({ description, ...input }, signal) => {
    if (!description.trim()) {
      createTask(input);
      return;
    }
    if (!workspace) return Promise.resolve(false);
    // ADR-0060 sends the body through CollabRoom, separately from tasks.create.
    // Keep the form and its saved draft until the local body is durable.
    const taskId = uuidv7();
    const roomId = formatTaskDescriptionRoomId(taskId);
    return persistLocalCollabMarkdown(workspace.id, roomId, description).then((saved) => {
      if (!saved || signal?.aborted || collabScope !== collabScopeKey(workspace.id)) return false;
      const { confirmed } = createTask({ ...input, id: taskId });
      pendingNewTaskCollabIdsRef.current.add(taskId);
      if (serviceOrigin) {
        addPendingNewTaskCollabId(serviceOrigin, workspace.id, taskId);
      }
      setCollabSyncTrigger((n) => n + 1);
      void confirmed
        .then(() => {
          setCollabSyncTrigger((n) => n + 1);
        })
        .catch(() => {
          pendingNewTaskCollabIdsRef.current.delete(taskId);
          if (serviceOrigin) {
            removePendingNewTaskCollabId(serviceOrigin, workspace.id, taskId);
          }
        });
      return true;
    });
  };

  useWorkspaceCollabPrefetch({
    workspaceId,
    service,
    session,
    sessionOverride,
    isOffline,
    syncStatus: activeState.syncStatus,
    sessionSeq: activeState.sessionSeq,
    collabSyncTrigger,
    getAuthToken,
    pendingNewTaskCollabIdsRef,
    activeCollabRoomsRef,
    prefetchedCollabRoomsRef,
  });

  useEffect(() => {
    if (!workspace || !session) return;
    setActiveWorkspaceTasksBridge({
      workspace,
      session,
      canMutate: canMutate && taskCreationEnabled,
      openNewTask: (initialTitle) => {
        if (!canMutate || !taskCreationEnabled) return;
        setNewTaskInitialTitle(initialTitle);
        setNewTaskInitialProjectId(undefined);
        setNewTaskOpenState(true);
      },
    });
    return () => {
      clearActiveWorkspaceTasksBridge(session);
    };
  }, [workspace, session, canMutate, taskCreationEnabled]);

  const value: WorkspaceTasksContextValue | null =
    workspace && session
      ? {
          workspace,
          serviceOrigin,
          session,
          members,
          currentAccountId,
          commentDrafts,
          role,
          canMutate,
          syncStatus: activeState.syncStatus,
          sessionSeq: activeState.sessionSeq,
          workspaceKey,
          pendingCount,
          isOffline,
          isDesktop,
          isHydrating,
          isFirstLoad,
          loadProgress: activeState.loadProgress,
          toastNotice: activeState.toastNotice ?? outdatedChangeRecovery.notice,
          onManageLabels: canMutate ? onManageLabels : undefined,
          newTaskOpen,
          newTaskInitialTitle,
          newTaskInitialProjectId,
          viewLink,
          setNewTaskOpen,
          openNewTask: (initialTitle, initialProjectId) => {
            if (!canMutate) return;
            setNewTaskInitialTitle(initialTitle);
            setNewTaskInitialProjectId(initialProjectId);
            setNewTaskOpenState(true);
          },
          createTask,
          createTaskBatch,
          descriptionConversion,
          updateTask,
          deleteTask,
          restoreTask,
          resolveTaskIdentifier,
          undoLast,
          moveTask,
          changeTaskRelations,
          recordWorkspaceUndo,
          showInfoToast,
          dismissToast: activeState.toastNotice ? dismissToast : outdatedChangeRecovery.dismiss,
          getAuthToken,
          setCollabRoomActive,
          setCollabPendingCount,
          createTaskFromDraft,
        }
      : null;

  return (
    <WorkspaceTasksContext value={value}>
      <WorkspaceCommentFiles
        serviceOrigin={serviceOrigin}
        workspaceId={workspaceId ?? ""}
        getToken={getAuthToken}
        isOffline={isOffline}
      >
        {children}
      </WorkspaceCommentFiles>
    </WorkspaceTasksContext>
  );
}

export function useWorkspaceTasksSession(): WorkspaceTasksContextValue {
  const value = use(WorkspaceTasksContext);
  if (!value) {
    throw new Error("useWorkspaceTasksSession must be called inside WorkspaceTasksSyncProvider.");
  }
  return value;
}

export function useOptionalWorkspaceTasksSession(): WorkspaceTasksContextValue | null {
  return use(WorkspaceTasksContext);
}

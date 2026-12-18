import { persistLocalCollabMarkdown } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { canMutateTasks, type TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceRole } from "@sigo/workspaces/contract";
import { createContext, use, useEffect, useEffectEvent, useRef, useState } from "react";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import {
  clearActiveWorkspaceTasksBridge,
  setActiveWorkspaceTasksBridge,
} from "./active-workspace-tasks-bridge.ts";
import { addPendingNewTaskCollabId, removePendingNewTaskCollabId } from "./task-draft-storage.ts";
import {
  createTaskUndoStack,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";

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
import { useOfflineTaskEditRecovery } from "./use-offline-task-edit-recovery.ts";
import { useTaskDescriptionConversions } from "./use-task-description-conversions.ts";
import { useWorkspaceCollabPrefetch } from "./use-workspace-collab-prefetch.ts";
import { useWorkspaceSyncState } from "./use-workspace-sync-state.ts";
import { useWorkspaceTaskActions } from "./use-workspace-task-actions.ts";

export function WorkspaceTasksSyncProvider(props: WorkspaceTasksSyncProviderProps) {
  if (props.sessionOverride) {
    return (
      <ActiveWorkspaceTasksSyncProvider
        {...props}
        service={undefined}
        bridge={undefined}
        desktopHost={undefined}
        serviceOrigin="https://api.sigo.sh"
      />
    );
  }
  return <LiveWorkspaceTasksSyncProvider {...props} />;
}

function LiveWorkspaceTasksSyncProvider(props: WorkspaceTasksSyncProviderProps) {
  const { host, service } = useAccountScope();
  const bridge = useDesktopBridge();
  const desktopHost = useDesktopHost();
  const desktop = useDesktopAccount().data;
  const browser = useBrowserAccountSession(host ? undefined : service).data;
  const accountId = host
    ? desktop?.kind === "signed_in" && desktop.serviceOrigin === service?.origin
      ? desktop.account.id
      : undefined
    : browser?.user.id;
  return (
    <ActiveWorkspaceTasksSyncProvider
      {...props}
      service={service}
      accountId={accountId}
      bridge={bridge}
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
  onRoleChanged,
  onManageLabels,
  linkedLabelId,
  sessionOverride,
  resolveTaskIdentifierOverride,
  taskCreationEnabled = true,
  initialFirstLoad,
  initialProgress,
  initialOffline,
  initialPendingCount,
  initialToast,
  service,
  bridge,
  desktopHost,
  serviceOrigin,
  accountId,
  children,
}: WorkspaceTasksSyncProviderProps & {
  readonly service: URL | undefined;
  readonly bridge: DesktopWorkbench | undefined;
  readonly desktopHost: DesktopHost | undefined;
  readonly serviceOrigin: string;
  readonly accountId?: string | undefined;
}) {
  const [newTaskOpen, setNewTaskOpenState] = useState(false);
  const [newTaskInitialTitle, setNewTaskInitialTitle] = useState<string | undefined>(undefined);
  const [newTaskInitialProjectId, setNewTaskInitialProjectId] = useState<string | undefined>(
    undefined,
  );
  const [projectFilter, setProjectFilter] = useState<{ workspaceId: string; id: string } | null>(
    null,
  );
  const linkedWorkspaceId = linkedLabelId === undefined ? undefined : workspace?.id;
  const [previousLabelLink, setPreviousLabelLink] = useState({ linkedLabelId, linkedWorkspaceId });
  if (
    previousLabelLink.linkedLabelId !== linkedLabelId ||
    previousLabelLink.linkedWorkspaceId !== linkedWorkspaceId
  ) {
    setPreviousLabelLink({ linkedLabelId, linkedWorkspaceId });
    if (linkedWorkspaceId && projectFilter?.workspaceId === linkedWorkspaceId) {
      setProjectFilter(null);
    }
  }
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
  const activeCollabRoomsRef = useRef(new Set<string>());
  const prefetchedCollabRoomsRef = useRef(new Set<string>());
  const pendingNewTaskCollabIdsRef = useRef(new Set<string>());
  const [collabSyncTrigger, setCollabSyncTrigger] = useState(0);

  const workspaceId = workspace?.id ?? null;

  const { activeState, showToast, dismissToast } = useWorkspaceSyncState({
    workspace,
    sessionOverride,
    serviceOrigin,
    accountId,
    bridge,
    desktopHost,
    initialFirstLoad,
    initialProgress,
    initialToast,
    onAccessRevoked,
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
  const canMutate = workspace !== undefined && canMutateTasks(role);
  const workspaceKey = activeState.workspaceKey || workspace?.key || "";
  const activeCollabPending =
    collabPendingState.workspaceId === workspaceId
      ? Object.values(collabPendingState.counts).reduce((sum, count) => sum + count, 0)
      : 0;
  const pendingCount = initialPendingCount ?? activeState.pendingCount + activeCollabPending;
  const isOffline = initialOffline ?? (!browserOnline || activeState.syncStatus === "disconnected");
  const isDesktop = bridge !== undefined;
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
  const currentAccountId = explicitAccountId ?? memberSelf?.accountId ?? null;

  const {
    createTask,
    createTaskBatch,
    updateTask,
    deleteTask,
    restoreTask,
    resolveTaskIdentifier,
    showInfoToast,
    moveTask,
    recordWorkspaceUndo,
    undoLast,
  } = useWorkspaceTaskActions({
    session,
    workspaceKey,
    canMutate,
    currentAccountId,
    service,
    bridge,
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
    if (!canMutate || !session || typeof window === "undefined") return;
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
  }, [canMutate, session]);

  // Reset prefetch tracking when switching Workspaces.
  useEffect(() => {
    prefetchedCollabRoomsRef.current.clear();
    activeCollabRoomsRef.current.clear();
  }, [workspaceId]);

  async function getAuthToken(): Promise<string> {
    if (!service) return "";
    return createSyncTokenProvider(service, bridge, desktopHost)();
  }

  const offlineEditRecovery = useOfflineTaskEditRecovery(session);
  const descriptionConversion = useTaskDescriptionConversions(
    workspaceId && service && session && currentAccountId && canMutate
      ? { workspaceId, serviceOrigin, session, accountId: currentAccountId, getToken: getAuthToken }
      : null,
    isOffline,
    recordWorkspaceUndo,
  );

  function setCollabRoomActive(roomId: string, active: boolean): void {
    if (active) {
      activeCollabRoomsRef.current.add(roomId);
      prefetchedCollabRoomsRef.current.add(roomId);
    } else {
      activeCollabRoomsRef.current.delete(roomId);
    }
  }

  function setCollabPendingCount(roomId: string, count: number): void {
    setCollabPendingState((prev) => updateCollabPendingCounts(prev, workspaceId, roomId, count));
  }

  async function queueNewTaskCollabSync(
    taskId: string,
    descriptionMarkdown: string,
    confirmed: Promise<TaskRow>,
  ): Promise<void> {
    if (!workspace || descriptionMarkdown.trim().length === 0) return;
    const roomId = formatTaskDescriptionRoomId(taskId);
    const saved = await persistLocalCollabMarkdown(workspace.id, roomId, descriptionMarkdown);
    if (!saved) return;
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
  }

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
          toastNotice: activeState.toastNotice ?? offlineEditRecovery.notice,
          onManageLabels: canMutate ? onManageLabels : undefined,
          newTaskOpen,
          newTaskInitialTitle,
          newTaskInitialProjectId,
          taskProjectFilterId:
            projectFilter && projectFilter.workspaceId === workspace.id
              ? projectFilter.id
              : undefined,
          setTaskProjectFilterId: (id) =>
            setProjectFilter(id ? { workspaceId: workspace.id, id } : null),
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
          recordWorkspaceUndo,
          showInfoToast,
          dismissToast: activeState.toastNotice ? dismissToast : offlineEditRecovery.dismiss,
          getAuthToken,
          setCollabRoomActive,
          setCollabPendingCount,
          queueNewTaskCollabSync,
        }
      : null;

  return <WorkspaceTasksContext value={value}>{children}</WorkspaceTasksContext>;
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

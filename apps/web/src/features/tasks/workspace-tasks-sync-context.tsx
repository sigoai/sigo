import { persistLocalCollabMarkdown } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import {
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type UpdateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import { canMutateTasks, type ResolvedTask, type TaskRow } from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import type {
  WorkspaceSyncProgress,
  WorkspaceSyncSession,
  WorkspaceSyncStatus,
} from "@sigo/workspaces/headless";
import { createContext, use, useEffect, useEffectEvent, useRef, useState } from "react";

import { useAccountScope } from "../account/account-transport.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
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

export interface WorkspaceTasksContextValue {
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly session: WorkspaceSyncSession;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId: string | null;
  readonly role: WorkspaceRole;
  readonly canMutate: boolean;
  readonly syncStatus: WorkspaceSyncStatus;
  readonly sessionSeq: number;
  readonly workspaceKey: string;
  readonly pendingCount: number;
  readonly isOffline: boolean;
  readonly isHydrating: boolean;
  readonly isFirstLoad: boolean;
  readonly loadProgress: WorkspaceSyncProgress | null;
  readonly toastNotice: TaskToastNotice | null;
  readonly newTaskOpen: boolean;
  readonly newTaskInitialTitle: string | undefined;
  readonly newTaskInitialProjectId: string | undefined;
  readonly taskProjectFilterId: string | undefined;
  readonly setTaskProjectFilterId: (id: string | undefined) => void;
  readonly setNewTaskOpen: (open: boolean) => void;
  readonly openNewTask: (initialTitle?: string, initialProjectId?: string) => void;
  readonly createTask: (input: CreateTaskOptimisticallyInput) => CreateTaskOptimisticallyHandle;
  readonly updateTask: (
    task: TaskRow,
    patch: Omit<UpdateTaskOptimisticallyInput, "id">,
    toastMessage: string,
  ) => void;
  readonly deleteTask: (task: TaskRow) => void;
  readonly restoreTask: (taskId: string, optimisticTask?: TaskRow) => Promise<TaskRow | null>;
  readonly resolveTaskIdentifier: (
    identifier: string,
    workspaceId?: string,
  ) => Promise<ResolvedTask | null>;
  readonly undoLast: () => void;
  readonly recordWorkspaceUndo: (mutationId: string, label: string, undo: () => void) => void;
  readonly showInfoToast: (message: string) => void;
  readonly dismissToast: () => void;
  readonly getAuthToken: () => Promise<string>;
  readonly setCollabRoomActive: (roomId: string, active: boolean) => void;
  readonly queueNewTaskCollabSync: (
    taskId: string,
    descriptionMarkdown: string,
    confirmed: Promise<TaskRow>,
  ) => Promise<void>;
}

const WorkspaceTasksContext = createContext<WorkspaceTasksContextValue | null>(null);

export {
  COLLAB_PREFETCH_BATCH_SIZE,
  formatMutationRejectionMessage,
  selectOpenTaskRoomsForPrefetch,
} from "./workspace-tasks-sync-helpers.ts";
import {
  createSyncTokenProvider,
  type TaskToastNotice,
  type WorkspaceTasksSyncProviderProps,
} from "./workspace-tasks-sync-helpers.ts";

export type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";
export type { WorkspaceTasksSyncProviderProps } from "./workspace-tasks-sync-helpers.ts";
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
        serviceOrigin="https://api.sigo.sh"
      />
    );
  }
  return <LiveWorkspaceTasksSyncProvider {...props} />;
}

function LiveWorkspaceTasksSyncProvider(props: WorkspaceTasksSyncProviderProps) {
  const { service } = useAccountScope();
  const bridge = useDesktopBridge();
  return (
    <ActiveWorkspaceTasksSyncProvider
      {...props}
      service={service}
      bridge={bridge}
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
  serviceOrigin,
  children,
}: WorkspaceTasksSyncProviderProps & {
  readonly service: URL | undefined;
  readonly bridge: DesktopWorkbench | undefined;
  readonly serviceOrigin: string;
}) {
  const [newTaskOpen, setNewTaskOpenState] = useState(false);
  const [newTaskInitialTitle, setNewTaskInitialTitle] = useState<string | undefined>(undefined);
  const [newTaskInitialProjectId, setNewTaskInitialProjectId] = useState<string | undefined>(
    undefined,
  );
  const [projectFilter, setProjectFilter] = useState<{ workspaceId: string; id: string } | null>(
    null,
  );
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
    bridge,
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
  const pendingCount = initialPendingCount ?? activeState.pendingCount;
  const isOffline =
    initialOffline ??
    (!browserOnline ||
      activeState.syncStatus === "disconnected" ||
      (activeState.syncStatus !== "synced" && pendingCount > 0));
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
    updateTask,
    deleteTask,
    restoreTask,
    resolveTaskIdentifier,
    showInfoToast,
    recordWorkspaceUndo,
    undoLast,
  } = useWorkspaceTaskActions({
    session,
    workspaceKey,
    canMutate,
    currentAccountId,
    service,
    bridge,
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
    return createSyncTokenProvider(service, bridge)();
  }

  function setCollabRoomActive(roomId: string, active: boolean): void {
    if (active) {
      activeCollabRoomsRef.current.add(roomId);
      prefetchedCollabRoomsRef.current.add(roomId);
    } else {
      activeCollabRoomsRef.current.delete(roomId);
    }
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
          isHydrating,
          isFirstLoad,
          loadProgress: activeState.loadProgress,
          toastNotice: activeState.toastNotice,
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
          updateTask,
          deleteTask,
          restoreTask,
          resolveTaskIdentifier,
          undoLast,
          recordWorkspaceUndo,
          showInfoToast,
          dismissToast,
          getAuthToken,
          setCollabRoomActive,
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

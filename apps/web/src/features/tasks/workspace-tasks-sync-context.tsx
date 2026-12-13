import {
  clearWorkspaceCollabStorage,
  hasLocalCollabDocument,
  openCollabDocument,
  persistLocalCollabMarkdown,
} from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  deleteTaskOptimistically,
  parseDeletedTaskConflict,
  resolveTaskByIdentifier,
  restoreTaskOptimistically,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type UpdateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import { canMutateTasks, type ResolvedTask, type TaskRow } from "@sigo/tasks/contract";
import { WORKSPACE_CONTENT_SYNC_COLLECTIONS } from "@sigo/workspaces/client";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
  type WorkspaceSyncProgress,
  type WorkspaceSyncSession,
  type WorkspaceSyncStatus,
} from "@sigo/workspaces/headless";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useAccountScope } from "../account/account-transport.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  clearActiveWorkspaceTasksBridge,
  setActiveWorkspaceTasksBridge,
} from "./active-workspace-tasks-bridge.ts";
import {
  addPendingNewTaskCollabId,
  clearNewTaskDraft,
  clearPendingNewTaskCollabIds,
  readPendingNewTaskCollabIds,
  rememberSyncedWorkspaceId,
  removePendingNewTaskCollabId,
} from "./task-draft-storage.ts";
import {
  createTaskUndoStack,
  isEditableShortcutTarget,
  isTaskComposingKey,
  type TaskUndoEntry,
} from "./task-undo-stack.ts";

// The replica keeps Tasks plus the Projects and Document titles the Command palette finds (SIGO-739).

// Workspace-scoped sync session, offline status, per-window Task Undo stack, and non-blocking
// feedback toasts shared by the Workspace top bar, Task list (SIGO-653), Task detail (SIGO-654),
// and `Cmd+K` Task search (SIGO-655).

export interface TaskToastNotice {
  readonly id: number;
  readonly kind: "undo" | "rejected" | "info";
  readonly message: string;
  readonly undoable: boolean;
}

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
const workspaceSyncCollections = [...TASK_SYNC_COLLECTIONS, ...WORKSPACE_CONTENT_SYNC_COLLECTIONS];

const TOAST_AUTO_DISMISS_MS = 7_000;
export const COLLAB_PREFETCH_BATCH_SIZE = 20;
const COLLAB_PREFETCH_CONCURRENCY = 2;
const COLLAB_PREFETCH_TIMEOUT_MS = 5_000;
const COLLAB_PREFETCH_IDLE_DELAY_MS = 600;
const COLLAB_PREFETCH_LARGE_WORKSPACE_DELAY_MS = 2_500;
const COLLAB_PREFETCH_LARGE_WORKSPACE_THRESHOLD = 100;

/**
 * Selects up to `batchLimit` open Task rooms for idle background Yjs prefetching without ever
 * hard-disabling prefetch on Workspaces with >40 open Tasks or doing an O(n log n) full sort
 * on 10,000-Task Workspaces. Picks the most recently updated unhandled open Tasks in one O(n) pass.
 */
export function selectOpenTaskRoomsForPrefetch(
  openTasks: readonly Pick<TaskRow, "id" | "updatedAt">[],
  handledRooms: ReadonlySet<string>,
  batchLimit: number = COLLAB_PREFETCH_BATCH_SIZE,
): string[] {
  if (batchLimit <= 0 || openTasks.length === 0) return [];
  const top: Array<{ readonly roomId: string; readonly updatedAt: number }> = [];

  for (const task of openTasks) {
    const roomId = formatTaskDescriptionRoomId(task.id);
    if (handledRooms.has(roomId)) continue;

    if (top.length < batchLimit) {
      top.push({ roomId, updatedAt: task.updatedAt });
      // Keep `top` sorted descending by `updatedAt` (small bounded array, <= 20 elements).
      for (let i = top.length - 1; i > 0; i -= 1) {
        if (top[i]!.updatedAt > top[i - 1]!.updatedAt) {
          const tmp = top[i - 1]!;
          top[i - 1] = top[i]!;
          top[i] = tmp;
        } else {
          break;
        }
      }
      continue;
    }

    const lowest = top[top.length - 1]!;
    if (task.updatedAt <= lowest.updatedAt) continue;
    top[top.length - 1] = { roomId, updatedAt: task.updatedAt };
    for (let i = top.length - 1; i > 0; i -= 1) {
      if (top[i]!.updatedAt > top[i - 1]!.updatedAt) {
        const tmp = top[i - 1]!;
        top[i - 1] = top[i]!;
        top[i] = tmp;
      } else {
        break;
      }
    }
  }

  return top.map((entry) => entry.roomId);
}

function scheduleIdleWork(callback: () => void, delayMs: number): () => void {
  let idleHandle: number | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const ric =
    typeof window !== "undefined"
      ? (
          window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
            cancelIdleCallback?: (id: number) => void;
          }
        ).requestIdleCallback
      : undefined;
  const cic =
    typeof window !== "undefined"
      ? (
          window as unknown as {
            cancelIdleCallback?: (id: number) => void;
          }
        ).cancelIdleCallback
      : undefined;

  const timer = setTimeout(() => {
    if (typeof ric === "function") {
      idleHandle = ric(callback, { timeout: 1_500 });
    } else {
      idleTimer = setTimeout(callback, 0);
    }
  }, delayMs);

  return () => {
    clearTimeout(timer);
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (idleHandle !== null && typeof cic === "function") cic(idleHandle);
  };
}

async function syncOneCollabRoom(options: {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => Promise<string>;
  readonly signal: AbortSignal;
}): Promise<boolean> {
  if (options.signal.aborted) return false;
  const docSession = openCollabDocument({
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    serviceOrigin: options.serviceOrigin,
    getToken: options.getToken,
    online: true,
    reconnect: false,
  });

  try {
    await docSession.localReady;
    if (options.signal.aborted) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const syncedOrTimedOut = await Promise.race([
      docSession.synced.then(() => true).catch(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), COLLAB_PREFETCH_TIMEOUT_MS);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (!syncedOrTimedOut || options.signal.aborted) return false;
    await docSession.flushPersistence();
    // Yield briefly so our SyncStep2 update frame flushes cleanly to CollabRoom before socket close.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });
    return true;
  } finally {
    await docSession.destroy();
  }
}

/** Formats a server mutation rejection into clear, non-blocking toast copy (Decision 0124). */
export function formatMutationRejectionMessage(rejection: WorkspaceMutationRejection): string {
  const deletedConflict = parseDeletedTaskConflict(rejection);
  if (deletedConflict) {
    return `${deletedConflict.identifier} was deleted by ${deletedConflict.deletedByName}`;
  }
  if (rejection.type.startsWith("projects.")) {
    if (rejection.code === "GUEST_READ_ONLY")
      return "Guests can view Projects but cannot edit them.";
    if (rejection.code === "FORBIDDEN")
      return "You no longer have permission to edit Projects in this Workspace.";
    return rejection.reason || "Could not save that Project change.";
  }
  if (rejection.code === "GUEST_READ_ONLY") {
    return "Guests can view Tasks but cannot edit them.";
  }
  if (rejection.code === "FORBIDDEN") {
    return "You no longer have permission to edit Tasks in this Workspace.";
  }
  return rejection.reason || "Could not save that change.";
}

function formatTaskRef(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

function buildRevertPatch(
  task: TaskRow,
  patch: Omit<UpdateTaskOptimisticallyInput, "id">,
): UpdateTaskOptimisticallyInput {
  return {
    id: task.id,
    ...(patch.title !== undefined && { title: task.title }),
    ...(patch.statusId !== undefined && { statusId: task.statusId }),
    ...(patch.priority !== undefined && { priority: task.priority }),
    ...(patch.ownerId !== undefined && { ownerId: task.ownerId }),
    ...(patch.dueDate !== undefined && { dueDate: task.dueDate }),
    ...(patch.projectId !== undefined && { projectId: task.projectId }),
    ...(patch.parentTaskId !== undefined && { parentTaskId: task.parentTaskId }),
  };
}

function createSyncTokenProvider(
  service: URL,
  bridge: DesktopWorkbench | undefined,
): () => Promise<string> {
  return createAccountTokenProvider(service, bridge);
}

export interface WorkspaceTasksSyncProviderProps {
  readonly workspace: Workspace | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId?: string | null | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
  readonly onRoleChanged?: ((role: WorkspaceRole) => void) | undefined;
  /** Optional externally managed sync session (for tests and Gallery fixtures). */
  readonly sessionOverride?: WorkspaceSyncSession | undefined;
  /** Optional Task identifier resolver override for tests and Gallery fixtures. */
  readonly resolveTaskIdentifierOverride?:
    | ((identifier: string, workspaceId?: string) => Promise<ResolvedTask | null>)
    | undefined;
  readonly taskCreationEnabled?: boolean | undefined;
  readonly initialFirstLoad?: boolean | undefined;
  readonly initialProgress?: WorkspaceSyncProgress | null | undefined;
  readonly initialOffline?: boolean | undefined;
  readonly initialPendingCount?: number | undefined;
  readonly initialToast?: TaskToastNotice | null | undefined;
  readonly children: ReactNode;
}

interface ActiveSessionSnapshot {
  readonly workspaceId: string | null;
  readonly session: WorkspaceSyncSession | null;
  readonly syncStatus: WorkspaceSyncStatus;
  readonly sessionSeq: number;
  readonly pendingCount: number;
  readonly role: WorkspaceRole | null;
  readonly workspaceKey: string;
  readonly replicaPhase: "hydrating" | "first-load" | "ready";
  readonly loadProgress: WorkspaceSyncProgress | null;
  readonly toastNotice: TaskToastNotice | null;
}

function readSessionSyncFields(
  session: WorkspaceSyncSession | null,
): Pick<
  ActiveSessionSnapshot,
  "syncStatus" | "sessionSeq" | "pendingCount" | "role" | "workspaceKey"
> {
  if (!session) {
    return {
      syncStatus: "connecting",
      sessionSeq: 0,
      pendingCount: 0,
      role: null,
      workspaceKey: "",
    };
  }
  return {
    syncStatus: session.getStatus(),
    sessionSeq: session.getSeq(),
    pendingCount: session.getPendingCount(),
    role: session.getRole(),
    workspaceKey: session.getWorkspaceKey(),
  };
}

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

  const undoStackRef = useRef(createTaskUndoStack());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef(1);
  const activeCollabRoomsRef = useRef(new Set<string>());
  const prefetchedCollabRoomsRef = useRef(new Set<string>());
  const pendingNewTaskCollabIdsRef = useRef(new Set<string>());
  const [collabSyncTrigger, setCollabSyncTrigger] = useState(0);

  function showToast(notice: Omit<TaskToastNotice, "id">): void {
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
  }

  function dismissToast(): void {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    store.setState({ toastNotice: null });
  }

  const handleRevoked = useEffectEvent((revokedWorkspaceId: string, reason: string) => {
    clearNewTaskDraft(serviceOrigin, revokedWorkspaceId);
    clearPendingNewTaskCollabIds(serviceOrigin, revokedWorkspaceId);
    void clearWorkspaceCollabStorage(revokedWorkspaceId);
    onAccessRevoked?.(reason);
  });

  const handleRoleChanged = useEffectEvent((nextRole: WorkspaceRole) => {
    if (workspace?.role !== nextRole) {
      onRoleChanged?.(nextRole);
    }
  });

  const handleRejected = useEffectEvent((rejection: WorkspaceMutationRejection) => {
    undoStackRef.current.remove(rejection.mutationId);
    showToast({
      kind: "rejected",
      message: formatMutationRejectionMessage(rejection),
      undoable: false,
    });
  });

  const workspaceId = workspace?.id ?? null;

  useEffect(() => {
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    undoStackRef.current.clear();

    if (!workspaceId) {
      store.setState({
        workspaceId: null,
        session: null,
        ...readSessionSyncFields(null),
        replicaPhase: "hydrating",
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
      const unsubSync = sessionOverride.subscribe(() => {
        store.setState(readSessionSyncFields(sessionOverride));
      });
      const unsubRejected = sessionOverride.onMutationRejected((rejection) => {
        handleRejected(rejection);
      });
      return () => {
        unsubSync();
        unsubRejected();
      };
    }

    if (!serviceOrigin) {
      store.setState({
        workspaceId: null,
        session: null,
        ...readSessionSyncFields(null),
        replicaPhase: "hydrating",
        loadProgress: null,
        toastNotice: null,
      });
      return;
    }

    let cancelled = false;
    rememberSyncedWorkspaceId(serviceOrigin, workspaceId);
    const nextSession = openWorkspaceSyncSession({
      workspaceId,
      serviceOrigin,
      getToken: createSyncTokenProvider(new URL(serviceOrigin), bridge),
      collections: workspaceSyncCollections,
      onProgress: (progress) => {
        if (!cancelled) store.setState({ loadProgress: progress });
      },
      onAccessRevoked: (reason) => {
        if (!cancelled) handleRevoked(workspaceId, reason);
      },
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

    void nextSession.localReady.then(() => {
      if (cancelled) return;
      // Cached open (seq > 0) or already synced paints immediately with zero skeleton (Decision 0124).
      if (nextSession.getSeq() > 0 || nextSession.getStatus() === "synced") {
        store.setState({ replicaPhase: "ready" });
      } else {
        store.setState({ replicaPhase: "first-load" });
      }
    });
    void nextSession.ready
      .then(() => {
        if (cancelled) return;
        store.setState({ replicaPhase: "ready", loadProgress: null });
      })
      .catch(() => {
        if (cancelled) return;
        store.setState({ replicaPhase: "ready" });
      });

    return () => {
      cancelled = true;
      unsubSync();
      unsubRejected();
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      nextSession.close();
    };
  }, [
    bridge,
    initialFirstLoad,
    initialProgress,
    initialToast,
    serviceOrigin,
    sessionOverride,
    store,
    workspaceId,
  ]);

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

  function createTask(input: CreateTaskOptimisticallyInput): CreateTaskOptimisticallyHandle {
    if (!session) {
      throw new Error("Workspace sync session is not ready.");
    }
    const handle = createTaskOptimistically(session, {
      ...input,
      ...(currentAccountId !== null && { actorAccountId: currentAccountId }),
    });
    // Rejection is reported through `onMutationRejected` -> non-blocking toast; prevent unhandled promise rejection.
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function updateTask(
    task: TaskRow,
    patch: Omit<UpdateTaskOptimisticallyInput, "id">,
    toastMessage: string,
  ): void {
    if (!session) return;
    const revertPatch = buildRevertPatch(task, patch);
    const handle = updateTaskOptimistically(session, {
      id: task.id,
      ...patch,
    });
    void handle.confirmed.catch(() => undefined);
    const entry: TaskUndoEntry = {
      kind: "update",
      taskId: task.id,
      label: toastMessage,
      revertPatch,
    };
    undoStackRef.current.push(entry);
    showToast({
      kind: "undo",
      message: toastMessage,
      undoable: true,
    });
  }

  function deleteTask(task: TaskRow): void {
    if (!session) return;
    const ref = formatTaskRef(task, workspaceKey);
    const message = `${ref} deleted`;
    void deleteTaskOptimistically(session, { id: task.id }).catch(() => undefined);
    undoStackRef.current.push({
      kind: "delete",
      taskId: task.id,
      label: message,
      deletedTask: task,
    });
    showToast({
      kind: "undo",
      message,
      undoable: true,
    });
  }

  async function restoreTask(taskId: string, optimisticTask?: TaskRow): Promise<TaskRow | null> {
    if (!session) return null;
    try {
      return await restoreTaskOptimistically(session, {
        id: taskId,
        ...(optimisticTask !== undefined && { optimisticTask }),
      });
    } catch {
      return null;
    }
  }

  async function resolveTaskIdentifier(
    identifier: string,
    preferredWorkspaceId?: string,
  ): Promise<ResolvedTask | null> {
    if (resolveTaskIdentifierOverride) {
      return resolveTaskIdentifierOverride(identifier, preferredWorkspaceId);
    }
    if (!service) return null;
    return resolveTaskByIdentifier({
      serviceOrigin: service.origin,
      getToken: createSyncTokenProvider(service, bridge),
      identifier,
      ...(preferredWorkspaceId !== undefined && { workspaceId: preferredWorkspaceId }),
    });
  }

  function showInfoToast(message: string): void {
    showToast({
      kind: "info",
      message,
      undoable: false,
    });
  }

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

  function recordWorkspaceUndo(mutationId: string, label: string, undo: () => void): void {
    undoStackRef.current.push({ kind: "workspace", mutationId, label, undo });
    showToast({ kind: "undo", message: label, undoable: true });
  }

  function undoLast(): void {
    if (!canMutate || !session) return;
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    dismissToast();
    if (entry.kind === "workspace") {
      entry.undo();
      return;
    }
    if (entry.kind === "update") {
      void updateTaskOptimistically(session, entry.revertPatch).confirmed.catch(() => undefined);
      return;
    }
    void restoreTaskOptimistically(session, {
      id: entry.taskId,
      optimisticTask: entry.deletedTask,
    }).catch(() => undefined);
  }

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

  const getAuthTokenForEffect = useEffectEvent(() => getAuthToken());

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

  // Background push of persisted offline New Task Yjs docs + bounded idle batch prefetch of open Tasks (ADR-0060).
  useEffect(() => {
    if (
      !workspaceId ||
      !service ||
      !session ||
      sessionOverride ||
      isOffline ||
      activeState.syncStatus !== "synced"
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
          // Active editor is currently online & syncing this room directly.
          pendingNewTaskCollabIdsRef.current.delete(pendingTaskId);
          removePendingNewTaskCollabId(activeServiceOrigin, activeWorkspaceId, pendingTaskId);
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
        if (ok) {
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

      const closedStatusIds = new Set<string>();
      for (const status of statusesCollection.list()) {
        if (status.category === "completed" || status.category === "canceled") {
          closedStatusIds.add(status.id);
        }
      }

      const openTasks: TaskRow[] = [];
      for (const task of tasksCollection.list()) {
        if (task.deletedAt !== null || task.number === null) continue;
        if (!closedStatusIds.has(task.statusId)) {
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
    activeState.sessionSeq,
    activeState.syncStatus,
    collabSyncTrigger,
    isOffline,
    service,
    session,
    sessionOverride,
    workspaceId,
  ]);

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
            projectFilter?.workspaceId === workspace.id ? projectFilter.id : undefined,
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

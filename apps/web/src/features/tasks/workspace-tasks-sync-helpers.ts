import { clearWorkspaceCollabStorage, openCollabDocument } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { parseDocumentMoveCycleConflict } from "@sigo/documents/contract";
import {
  parseDeletedTaskConflict,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type CreateTasksOptimisticallyInput,
  type CreateTasksOptimisticallyHandle,
  type UpdateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import {
  MOVE_TASK_MUTATION,
  MOVE_TASK_BOARD_MUTATION,
  taskBoardMoveInputSchema,
  moveTaskInputSchema,
  type MoveTaskPositionInput,
  type ResolvedTask,
  type TaskRelation,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import type {
  WorkspaceMutationRejection,
  WorkspaceSyncProgress,
  WorkspaceSyncSession,
  WorkspaceSyncStatus,
} from "@sigo/workspaces/headless";
import type { ReactNode } from "react";

import { createAccountTokenProvider } from "../account/account-credential.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { eraseWorkspaceDocumentOfflineReasons } from "../documents/document-offline-manager.ts";
import { eraseWorkspaceDocumentSearchIndex } from "../documents/document-search-registry.ts";
import { clearExpandedDocumentIds } from "../documents/document-tree-storage.ts";
import { COMMENT_CHANGES } from "./refused-task-comments.ts";
import type { TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { clearWorkspaceTaskDrafts, clearPendingNewTaskCollabIds } from "./task-draft-storage.ts";

export const TOAST_AUTO_DISMISS_MS = 7_000;
export const COLLAB_PREFETCH_BATCH_SIZE = 20;
export const COLLAB_PREFETCH_CONCURRENCY = 2;
export const COLLAB_PREFETCH_TIMEOUT_MS = 5_000;
export const COLLAB_PREFETCH_IDLE_DELAY_MS = 600;
export const COLLAB_PREFETCH_LARGE_WORKSPACE_DELAY_MS = 2_500;
export const COLLAB_PREFETCH_LARGE_WORKSPACE_THRESHOLD = 100;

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

export function scheduleIdleWork(callback: () => void, delayMs: number): () => void {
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

export async function syncOneCollabRoom(options: {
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
    if (!(await docSession.flushPersistence())) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });
    return !options.signal.aborted;
  } finally {
    await docSession.destroy();
  }
}

export function formatTaskRef(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

export function buildRevertPatch(
  task: TaskRow,
  patch: Omit<UpdateTaskOptimisticallyInput, "id">,
): UpdateTaskOptimisticallyInput {
  return {
    id: task.id,
    ...(patch.title !== undefined && { title: task.title }),
    ...(patch.statusId !== undefined && { statusId: task.statusId }),
    ...(patch.priority !== undefined && { priority: task.priority }),
    ...(patch.assignee !== undefined && { assignee: task.assignee }),
    ...(patch.dueDate !== undefined && { dueDate: task.dueDate }),
    ...(patch.projectId !== undefined && { projectId: task.projectId }),
    ...((patch.projectId !== undefined || patch.outcomeId !== undefined) && {
      outcomeId: task.outcomeId,
    }),
  };
}

export function createSyncTokenProvider(
  service: URL,
  desktopHost?: DesktopHost,
): () => Promise<string> {
  return createAccountTokenProvider(service, desktopHost);
}

export interface TaskToastNotice {
  readonly id: number;
  readonly kind: "undo" | "rejected" | "info";
  readonly message: string;
  readonly detail?: string | undefined;
  readonly action?: { readonly label: string; readonly onSelect: () => void } | undefined;
  readonly recoveredTask?:
    | {
        readonly identifier: string;
        readonly parentIdentifier: string;
      }
    | undefined;
  /** The page of this Task already says it, so only the others show the notice. */
  readonly aboutTaskId?: string | undefined;
  readonly undoable: boolean;
}

export interface WorkspaceTasksContextValue {
  readonly descriptionConversion?:
    | import("./use-task-description-conversions.ts").TaskDescriptionConversions
    | undefined;
  readonly workspace: Workspace;
  readonly serviceOrigin: string;
  readonly session: WorkspaceSyncSession;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId: string | null;
  /** What this person is writing in the comment fields of this Workspace. */
  readonly commentDrafts: TaskCommentDraftStore;
  readonly role: WorkspaceRole;
  readonly canMutate: boolean;
  readonly syncStatus: WorkspaceSyncStatus;
  readonly sessionSeq: number;
  readonly workspaceKey: string;
  readonly pendingCount: number;
  readonly isOffline: boolean;
  readonly isDesktop: boolean;
  readonly isHydrating: boolean;
  readonly isFirstLoad: boolean;
  readonly loadProgress: WorkspaceSyncProgress | null;
  readonly toastNotice: TaskToastNotice | null;
  readonly onManageLabels?: (() => void) | undefined;
  readonly newTaskOpen: boolean;
  readonly newTaskInitialTitle: string | undefined;
  readonly newTaskInitialProjectId: string | undefined;
  readonly viewLink?: import("./use-task-view.ts").TaskViewLink | undefined;
  readonly setNewTaskOpen: (open: boolean) => void;
  readonly openNewTask: (initialTitle?: string, initialProjectId?: string) => void;
  readonly createTask: (input: CreateTaskOptimisticallyInput) => CreateTaskOptimisticallyHandle;
  readonly createTaskBatch: (
    input: CreateTasksOptimisticallyInput,
  ) => CreateTasksOptimisticallyHandle;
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
  readonly moveTask: (move: MoveTaskPositionInput) => void;
  readonly changeTaskRelations: (
    change: { readonly add?: readonly TaskRelation[]; readonly remove?: readonly TaskRelation[] },
    message: string,
  ) => void;
  readonly recordWorkspaceUndo: (
    mutationId: string,
    label: string,
    undo: () => void,
    detail?: string,
  ) => () => void;
  readonly showInfoToast: (message: string, detail?: string) => void;
  readonly dismissToast: () => void;
  readonly getAuthToken: () => Promise<string>;
  readonly setCollabRoomActive: (roomId: string, active: boolean) => void;
  readonly setCollabPendingCount: (roomId: string, count: number) => void;
  readonly createTaskFromDraft: import("./use-task-submission.ts").NewTaskSubmit;
}

export interface CollabPendingCountsState {
  readonly workspaceId: string | null;
  readonly counts: Readonly<Record<string, number>>;
}

export function updateCollabPendingCounts(
  prev: CollabPendingCountsState,
  workspaceId: string | null,
  roomId: string,
  count: number,
): CollabPendingCountsState {
  const normalized = Math.max(0, Math.floor(count));
  const currentCounts = prev.workspaceId === workspaceId ? prev.counts : {};
  const existing = currentCounts[roomId] ?? 0;
  if (existing === normalized && prev.workspaceId === workspaceId) return prev;
  const nextCounts = { ...currentCounts };
  if (normalized === 0) {
    delete nextCounts[roomId];
  } else {
    nextCounts[roomId] = normalized;
  }
  return { workspaceId, counts: nextCounts };
}

export interface WorkspaceTasksSyncProviderProps {
  /** The Task that the page shows, as the address names it. */
  readonly openTaskKey?: string | undefined;
  readonly viewLink?: import("./use-task-view.ts").TaskViewLink | undefined;
  readonly onManageLabels?: (() => void) | undefined;
  readonly workspace: Workspace | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId?: string | null | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
  readonly onRosterUpdated?: (() => void) | undefined;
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

export interface ActiveSessionSnapshot {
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

export function readSessionSyncFields(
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

/** Formats a server mutation rejection into clear, non-blocking toast copy (Decision 0124). */
export function formatMutationRejectionMessage(rejection: WorkspaceMutationRejection): string {
  const deletedConflict = parseDeletedTaskConflict(rejection);
  if (deletedConflict) {
    return `${deletedConflict.identifier} was deleted by ${deletedConflict.deletedByName}`;
  }
  if (rejection.type.startsWith("documents.")) {
    if (parseDocumentMoveCycleConflict(rejection.data)) {
      return "Could not move Document inside itself or one of its nested Documents. Position restored.";
    }
    if (rejection.code === "GUEST_READ_ONLY") {
      return "Guests can view Documents but cannot edit them.";
    }
    if (rejection.code === "FORBIDDEN") {
      return "You no longer have permission to edit Documents in this Workspace.";
    }
    return rejection.reason || "Could not save that Document change.";
  }
  if (rejection.type.startsWith("projects.")) {
    if (rejection.code === "GUEST_READ_ONLY")
      // oxlint-disable-next-line sigo/terminology -- existing Task Project rejection copy (Decision 0124)
      return "Guests can view Projects but cannot edit them.";
    if (
      rejection.code === "FORBIDDEN" &&
      (!rejection.reason || rejection.reason === rejection.code)
    )
      // oxlint-disable-next-line sigo/terminology -- existing Task Project rejection copy (Decision 0124)
      return "You no longer have permission to edit Projects in this Workspace.";
    return rejection.reason || "Could not save that Project change.";
  }
  if (rejection.type.startsWith("taskViews.")) {
    return rejection.code === "GUEST_READ_ONLY"
      ? "Guests can open Views but cannot change them."
      : rejection.reason || "Could not save that View.";
  }
  if (COMMENT_CHANGES.has(rejection.type))
    return rejection.reason || "Could not save that comment.";
  if (rejection.code === "GUEST_READ_ONLY") return "Guests can view Tasks but cannot edit them.";
  if (rejection.code === "FORBIDDEN") {
    return "You no longer have permission to edit Tasks in this Workspace.";
  }
  return rejection.reason || "Could not save that change.";
}

export function formatTaskMoveRejection(
  rejection: WorkspaceMutationRejection,
): Pick<TaskToastNotice, "message" | "detail"> | undefined {
  if (rejection.type !== MOVE_TASK_MUTATION && rejection.type !== MOVE_TASK_BOARD_MUTATION)
    return undefined;
  const move =
    rejection.type === MOVE_TASK_BOARD_MUTATION
      ? taskBoardMoveInputSchema.safeParse(rejection.payload)
      : moveTaskInputSchema.safeParse(rejection.payload);
  if (!move.success) return undefined;
  return {
    message: "undoOperationId" in move.data ? "Could not undo" : "Task moved back",
    detail: formatMutationRejectionMessage(rejection),
  };
}

export function clearRevokedWorkspaceData(serviceOrigin: string, workspaceId: string) {
  clearWorkspaceTaskDrafts(serviceOrigin, workspaceId);
  clearPendingNewTaskCollabIds(serviceOrigin, workspaceId);
  clearExpandedDocumentIds(serviceOrigin, workspaceId);
  void clearWorkspaceCollabStorage(workspaceId);
  void eraseWorkspaceDocumentSearchIndex(workspaceId);
  void eraseWorkspaceDocumentOfflineReasons(workspaceId);
}

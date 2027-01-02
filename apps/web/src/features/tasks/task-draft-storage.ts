import { collabScopeKey } from "@sigo/collab/client";
import { taskAssigneeSchema } from "@sigo/tasks/contract";
import {
  DEFAULT_TASK_STATUSES,
  findTaskStatusByRole,
  taskDueDateSchema,
  taskPrioritySchema,
} from "@sigo/tasks/contract";
import { workspaceSchema, type Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  clearAllTaskCommentDrafts,
  clearWorkspaceTaskCommentDrafts,
} from "./task-comment-drafts.ts";
import { clearDescriptionConversionIntents } from "./task-description-conversion-storage.ts";
import { recoveryPrefix } from "./workspace-recovery-floor.ts";

// Per-Workspace New Task draft & Workspace summary metadata persistence on this device (Decision 0124, SIGO-653, SIGO-656).
// Stored in browser `localStorage` under `sigo:new-task-draft:v1:*`, `sigo:workspace-sync-index:v1:*`, and
// `sigo:workspaces-cache:v2:*`; erased on sign-out, account switch, or member removal via `webAccess`.

export const NEW_TASK_DRAFT_STORAGE_PREFIX = "sigo:new-task-draft:v1:";
export const WORKSPACE_SYNC_REGISTRY_PREFIX = "sigo:workspace-sync-index:v1:";
const OLD_WORKSPACES_CACHE_PREFIX = "sigo:workspaces-cache:v1:";
export const WORKSPACES_CACHE_STORAGE_PREFIX = "sigo:workspaces-cache:v2:";
export const PENDING_NEW_TASK_COLLAB_STORAGE_PREFIX = "sigo:pending-new-task-collab:v1:";

const TASK_LABEL_RECENT_PREFIX = "sigo:task-label-recent:v1:";
const TASK_LABEL_RECENT_LIMIT = 5;
const labelIdsSchema = z.array(z.string().min(1).max(64));

const cachedWorkspaceListSchema = z.array(workspaceSchema);

export const newTaskDraftSchema = z.object({
  title: z.string(),
  description: z.string(),
  statusId: z.string().min(1),
  priority: taskPrioritySchema,
  assignee: taskAssigneeSchema,
  dueDate: taskDueDateSchema.nullable(),
  projectId: z.string().min(1).nullable().optional(),
  labelIds: labelIdsSchema.optional(),
  restoreLabelIds: labelIdsSchema.optional(),
});
export type NewTaskDraft = z.infer<typeof newTaskDraftSchema>;

const workspaceIdListSchema = z.array(z.string().min(1));

function defaultNewTaskStatusId(): string {
  return findTaskStatusByRole(DEFAULT_TASK_STATUSES, "new_task")?.id ?? "";
}

export function createBlankNewTaskDraft(
  defaultStatusId: string = defaultNewTaskStatusId(),
): NewTaskDraft {
  return {
    title: "",
    description: "",
    statusId: defaultStatusId,
    priority: "none",
    assignee: null,
    dueDate: null,
  };
}

export function newTaskDraftKey(
  serviceOrigin: string,
  workspaceId: string,
  parentId?: string,
): string {
  const key = `${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
  return parentId === undefined ? key : `${key}:${encodeURIComponent(parentId)}`;
}

export function hasNewTaskDraftContent(
  draft: NewTaskDraft,
  defaultStatusId: string = defaultNewTaskStatusId(),
  initialProjectId: string | null = null,
): boolean {
  return (
    draft.title.trim().length > 0 ||
    draft.description.trim().length > 0 ||
    draft.statusId !== defaultStatusId ||
    draft.priority !== "none" ||
    draft.assignee !== null ||
    draft.dueDate !== null ||
    Boolean(draft.labelIds?.length) ||
    (draft.projectId ?? null) !== initialProjectId
  );
}

export function readNewTaskDraft(
  serviceOrigin: string,
  workspaceId: string,
  parentId?: string,
): NewTaskDraft | null {
  try {
    const raw = localStorage.getItem(newTaskDraftKey(serviceOrigin, workspaceId, parentId));
    if (!raw) return null;
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = newTaskDraftSchema.safeParse(parsedJson);
    return parsed.success ? parsed.data : null;
  } catch {
    // Storage disabled or corrupt JSON: treat as no saved draft.
    return null;
  }
}

export function writeNewTaskDraft(
  serviceOrigin: string,
  workspaceId: string,
  draft: NewTaskDraft,
  parentId?: string,
): void {
  try {
    localStorage.setItem(
      newTaskDraftKey(serviceOrigin, workspaceId, parentId),
      JSON.stringify(draft),
    );
  } catch {
    // Quota exceeded or storage disabled: in-memory form still works.
  }
}

export function clearNewTaskDraft(
  serviceOrigin: string,
  workspaceId: string,
  parentId?: string,
): void {
  try {
    localStorage.removeItem(newTaskDraftKey(serviceOrigin, workspaceId, parentId));
  } catch {
    // Storage unavailable: no persisted draft to clear.
  }
}

export function clearWorkspaceTaskDrafts(serviceOrigin: string, workspaceId: string): void {
  clearTaskDraftsByPrefix(recoveryPrefix(serviceOrigin, workspaceId));
  clearDescriptionConversionIntents(serviceOrigin, workspaceId);
  clearWorkspaceTaskCommentDrafts(serviceOrigin, workspaceId);
  clearNewTaskDraft(serviceOrigin, workspaceId);
  clearTaskDraftsByPrefix(`${newTaskDraftKey(serviceOrigin, workspaceId)}:`);
  clearTaskDraftsByPrefix(taskLabelRecentPrefix(serviceOrigin, workspaceId));
}

export function clearAllTaskDrafts(serviceOrigin: string): void {
  clearTaskDraftsByPrefix(recoveryPrefix(serviceOrigin));
  clearDescriptionConversionIntents(serviceOrigin);
  clearAllTaskCommentDrafts(serviceOrigin);
  clearTaskDraftsByPrefix(`${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:`);
  clearTaskDraftsByPrefix(taskLabelRecentPrefix(serviceOrigin));
}

function clearTaskDraftsByPrefix(prefix: string): void {
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keysToRemove.push(key);
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: nothing persisted to erase.
  }
}

function syncRegistryKey(serviceOrigin: string): string {
  return `${WORKSPACE_SYNC_REGISTRY_PREFIX}${encodeURIComponent(serviceOrigin)}`;
}

/** Records a Workspace ID whose IndexedDB sync replica exists under `serviceOrigin`, for sign-out erasure. */
export function rememberSyncedWorkspaceId(serviceOrigin: string, workspaceId: string): void {
  try {
    const raw = localStorage.getItem(syncRegistryKey(serviceOrigin));
    const current = raw ? workspaceIdListSchema.safeParse(JSON.parse(raw)) : undefined;
    const ids = new Set(current?.success ? current.data : []);
    if (ids.has(workspaceId)) return;
    ids.add(workspaceId);
    localStorage.setItem(syncRegistryKey(serviceOrigin), JSON.stringify([...ids]));
  } catch {
    // Best-effort index; sign-out also scans `indexedDB.databases()` when supported.
  }
}

/** Lists and clears recorded synced Workspace IDs for `serviceOrigin`. */
export function takeSyncedWorkspaceIds(serviceOrigin: string): string[] {
  try {
    const key = syncRegistryKey(serviceOrigin);
    const raw = localStorage.getItem(key);
    localStorage.removeItem(key);
    if (!raw) return [];
    const parsed = workspaceIdListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    // Storage unavailable.
    return [];
  }
}

function workspacesCacheKey(serviceOrigin: string): string {
  return `${WORKSPACES_CACHE_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}`;
}

/** Reads cached non-secret Workspace summaries so cached reloads paint Tasks with zero skeleton. */
export function readCachedWorkspaces(serviceOrigin: string): readonly Workspace[] | undefined {
  try {
    const raw = localStorage.getItem(workspacesCacheKey(serviceOrigin));
    if (!raw) return undefined;
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = cachedWorkspaceListSchema.safeParse(parsedJson);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Storage unavailable or corrupt cache: fall back to live query.
    return undefined;
  }
}

/** Persists the current Workspace list summaries for instant cached opens & offline reload. */
export function writeCachedWorkspaces(
  serviceOrigin: string,
  workspaces: readonly Workspace[],
): void {
  try {
    localStorage.removeItem(OLD_WORKSPACES_CACHE_PREFIX + encodeURIComponent(serviceOrigin));
    localStorage.setItem(workspacesCacheKey(serviceOrigin), JSON.stringify(workspaces));
  } catch {
    // Quota exceeded or storage disabled: in-memory query still works.
  }
}

/** Removes one Workspace from the cached summaries when the member is removed or leaves. */
export function removeCachedWorkspace(serviceOrigin: string, workspaceId: string): void {
  const existing = readCachedWorkspaces(serviceOrigin);
  if (!existing) return;
  const remaining = existing.filter((workspace) => workspace.id !== workspaceId);
  if (remaining.length === existing.length) return;
  if (remaining.length === 0) {
    clearCachedWorkspaces(serviceOrigin);
    return;
  }
  writeCachedWorkspaces(serviceOrigin, remaining);
}

/** Clears cached Workspace summaries for `serviceOrigin` on sign-out or Service switch. */
export function clearCachedWorkspaces(serviceOrigin: string): void {
  try {
    localStorage.removeItem(OLD_WORKSPACES_CACHE_PREFIX + encodeURIComponent(serviceOrigin));
    localStorage.removeItem(workspacesCacheKey(serviceOrigin));
  } catch {
    // Storage unavailable.
  }
}

export function pendingNewTaskCollabKey(serviceOrigin: string, workspaceId: string): string {
  return `${PENDING_NEW_TASK_COLLAB_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(collabScopeKey(workspaceId))}`;
}

/** Reads Task IDs whose locally created New Task Yjs descriptions have not yet uploaded to `CollabRoom`. */
export function readPendingNewTaskCollabIds(serviceOrigin: string, workspaceId: string): string[] {
  try {
    const raw = localStorage.getItem(pendingNewTaskCollabKey(serviceOrigin, workspaceId));
    if (!raw) return [];
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = workspaceIdListSchema.safeParse(parsedJson);
    return parsed.success ? [...new Set(parsed.data)] : [];
  } catch {
    // Storage disabled or corrupt JSON: treat as empty queue.
    return [];
  }
}

/** Persists a newly created Task ID whose local Yjs description must be uploaded once online. */
export function addPendingNewTaskCollabId(
  serviceOrigin: string,
  workspaceId: string,
  taskId: string,
): void {
  try {
    const ids = new Set(readPendingNewTaskCollabIds(serviceOrigin, workspaceId));
    if (ids.has(taskId)) return;
    ids.add(taskId);
    localStorage.setItem(
      pendingNewTaskCollabKey(serviceOrigin, workspaceId),
      JSON.stringify([...ids]),
    );
  } catch {
    // Storage unavailable or quota exceeded; in-memory queue still runs for this session.
  }
}

/** Removes a Task ID from the persisted pending New Task Yjs upload queue once uploaded or rejected. */
export function removePendingNewTaskCollabId(
  serviceOrigin: string,
  workspaceId: string,
  taskId: string,
): void {
  try {
    const key = pendingNewTaskCollabKey(serviceOrigin, workspaceId);
    const remaining = readPendingNewTaskCollabIds(serviceOrigin, workspaceId).filter(
      (id) => id !== taskId,
    );
    if (remaining.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(remaining));
    }
  } catch {
    // Storage unavailable.
  }
}

/** Clears the persisted pending New Task Yjs upload queue for a single Workspace. */
export function clearPendingNewTaskCollabIds(serviceOrigin: string, workspaceId: string): void {
  try {
    const prefix = `${PENDING_NEW_TASK_COLLAB_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key === prefix || key?.startsWith(prefix + ":")) localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable.
  }
}

/** Clears all persisted pending New Task Yjs upload queues under `serviceOrigin` on sign-out/switch. */
export function clearAllPendingNewTaskCollabIds(serviceOrigin: string): void {
  const prefix = `${PENDING_NEW_TASK_COLLAB_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keysToRemove.push(key);
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable.
  }
}

function taskLabelRecentPrefix(serviceOrigin: string, workspaceId?: string): string {
  const origin = `${TASK_LABEL_RECENT_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
  return workspaceId === undefined ? origin : `${origin}${encodeURIComponent(workspaceId)}:`;
}

export function taskLabelRecentStore(
  serviceOrigin: string,
  workspaceId: string,
  accountId: string | null,
) {
  const key =
    taskLabelRecentPrefix(serviceOrigin, workspaceId) + encodeURIComponent(accountId ?? "");
  function read(): readonly string[] {
    if (!accountId) return [];
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? labelIdsSchema.safeParse(JSON.parse(raw)) : undefined;
      return parsed?.success ? parsed.data.slice(0, TASK_LABEL_RECENT_LIMIT) : [];
    } catch {
      return [];
    }
  }

  return {
    read,
    record: (ids: readonly string[]) => {
      if (!accountId || ids.length === 0) return;
      try {
        const recent = [...new Set([...ids, ...read()])].slice(0, TASK_LABEL_RECENT_LIMIT);
        localStorage.setItem(key, JSON.stringify(recent));
      } catch {
        // Recent labels are optional when local storage is unavailable.
      }
    },
  };
}

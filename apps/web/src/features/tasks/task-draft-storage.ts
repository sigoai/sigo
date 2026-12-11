import {
  DEFAULT_NEW_TASK_STATUS_ID,
  taskDueDateSchema,
  taskPrioritySchema,
} from "@sigo/tasks/contract";
import { z } from "zod";

// Per-Workspace New Task draft persistence on this device (Decision 0124, SIGO-653).
// Stored in browser `localStorage` under `sigo:new-task-draft:v1:<encoded serviceOrigin>:<encoded workspaceId>`
// and erased on sign-out, account switch, or member removal via `webAccess`.

export const NEW_TASK_DRAFT_STORAGE_PREFIX = "sigo:new-task-draft:v1:";
export const WORKSPACE_SYNC_REGISTRY_PREFIX = "sigo:workspace-sync-index:v1:";

export const newTaskDraftSchema = z.object({
  title: z.string(),
  description: z.string(),
  statusId: z.string().min(1),
  priority: taskPrioritySchema,
  ownerId: z.string().min(1).nullable(),
  dueDate: taskDueDateSchema.nullable(),
});
export type NewTaskDraft = z.infer<typeof newTaskDraftSchema>;

const workspaceIdListSchema = z.array(z.string().min(1));

export function createBlankNewTaskDraft(
  defaultStatusId: string = DEFAULT_NEW_TASK_STATUS_ID,
): NewTaskDraft {
  return {
    title: "",
    description: "",
    statusId: defaultStatusId,
    priority: "none",
    ownerId: null,
    dueDate: null,
  };
}

export function newTaskDraftKey(serviceOrigin: string, workspaceId: string): string {
  return `${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
}

export function hasNewTaskDraftContent(
  draft: NewTaskDraft,
  defaultStatusId: string = DEFAULT_NEW_TASK_STATUS_ID,
): boolean {
  return (
    draft.title.trim().length > 0 ||
    draft.description.trim().length > 0 ||
    draft.statusId !== defaultStatusId ||
    draft.priority !== "none" ||
    draft.ownerId !== null ||
    draft.dueDate !== null
  );
}

export function readNewTaskDraft(serviceOrigin: string, workspaceId: string): NewTaskDraft | null {
  try {
    const raw = localStorage.getItem(newTaskDraftKey(serviceOrigin, workspaceId));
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
): void {
  try {
    localStorage.setItem(newTaskDraftKey(serviceOrigin, workspaceId), JSON.stringify(draft));
  } catch {
    // Quota exceeded or storage disabled: in-memory form still works.
  }
}

export function clearNewTaskDraft(serviceOrigin: string, workspaceId: string): void {
  try {
    localStorage.removeItem(newTaskDraftKey(serviceOrigin, workspaceId));
  } catch {
    // Storage unavailable: no persisted draft to clear.
  }
}

export function clearAllNewTaskDrafts(serviceOrigin: string): void {
  const prefix = `${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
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

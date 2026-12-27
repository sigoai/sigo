import { createPersistedStore, type PersistedStore, type SyncKeyValueStorage } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// Comments that are being written on this device (decision 0215, ADR-0112). One value holds all drafts of one person in
// one Workspace, so a new comment, every reply and every edit keep their own text, a deleted Task finds what belonged to
// it, and leaving the Workspace removes one key. Other tabs and windows follow.

const TASK_COMMENT_DRAFTS_PREFIX = "sigo:task-comment-drafts:v1:";

/** The field a draft belongs to: a new comment on a Task, a reply to a thread, or the edit of a comment. */
export type TaskCommentDraftTarget = `${"task" | "thread" | "comment"}:${string}`;

const draftSchema = z.object({
  /** Null while nobody on this device knows the Task of a thread. */
  taskId: z.string().min(1).nullable(),
  text: z.string().min(1),
  /** Text that came back because it was not posted. It stands before what was typed since. */
  returned: z
    .object({
      /** The changes it came back from, so that two tabs, or a restart, give each back once. */
      mutationIds: z.array(z.string()),
      /** How much of the start of `text` it is, or 0 once it was edited. */
      length: z.number().int().nonnegative(),
      /** Why, for the person who wrote it. */
      problem: z.string(),
    })
    .optional(),
});
export type TaskCommentDraft = z.infer<typeof draftSchema>;

const draftsSchema = z.record(z.string(), draftSchema);
export type TaskCommentDrafts = Readonly<Record<string, TaskCommentDraft>>;

const NO_DRAFTS: TaskCommentDrafts = {};

export interface ReturnedTaskComment {
  readonly mutationId: string;
  readonly target: TaskCommentDraftTarget;
  readonly taskId: string | null;
  readonly text: string;
  readonly problem: string;
}

export interface TaskCommentDraftScope {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly accountId: string;
}

export interface TaskCommentDraftStore extends Pick<
  PersistedStore<TaskCommentDrafts>,
  "getState" | "getInitialState" | "subscribe"
> {
  /** Keeps what a field holds. Empty text removes the draft. */
  write(target: TaskCommentDraftTarget, taskId: string, text: string): void;
  /** Lets go of a draft, whatever field it had. */
  discard(target: string): void;
  /**
   * Puts a text that was not posted back in its field, before what was typed since and after what came
   * back earlier. True once this device keeps it, so the caller may let go of its own copy.
   */
  giveBack(comment: ReturnedTaskComment): boolean;
}

/** A full or blocked storage must not take the text out of the field: the draft then lives as long as the page. */
const draftStorage: SyncKeyValueStorage = {
  ...localPreferenceStorage,
  setItem(key, value) {
    try {
      localPreferenceStorage.setItem(key, value);
    } catch {
      // The store publishes the text all the same.
    }
  },
};

const stores = new Map<string, PersistedStore<TaskCommentDrafts>>();

function persistedDrafts(scope: TaskCommentDraftScope): {
  readonly name: string;
  readonly store: PersistedStore<TaskCommentDrafts>;
} {
  // Inline template so the storage inventory can read the documented `sigo:task-comment-drafts:v1:*` prefix.
  const name = `sigo:task-comment-drafts:v1:${encodeURIComponent(scope.serviceOrigin)}:${encodeURIComponent(scope.workspaceId)}:${encodeURIComponent(scope.accountId)}`;
  const existing = stores.get(name);
  if (existing) return { name, store: existing };
  const store = createPersistedStore<TaskCommentDrafts>({
    key: { name, medium: "localStorage", retention: "service" },
    schema: draftsSchema,
    storage: draftStorage,
    defaultValue: NO_DRAFTS,
  });
  stores.set(name, store);
  return { name, store };
}

/** Whether the device itself has the text, and not only this page. */
function isStored(name: string, target: TaskCommentDraftTarget, mutationId: string): boolean {
  try {
    const raw = localStorage.getItem(name);
    const stored = raw ? draftsSchema.safeParse(JSON.parse(raw)) : undefined;
    return stored?.data?.[target]?.returned?.mutationIds.includes(mutationId) ?? false;
  } catch {
    // Storage is blocked.
    return false;
  }
}

function withReturned(
  before: TaskCommentDraft | undefined,
  { mutationId, taskId, text, problem }: ReturnedTaskComment,
): TaskCommentDraft {
  const earlier = before?.text.slice(0, before.returned?.length ?? 0) ?? "";
  const typed = before?.text.slice(earlier.length).replace(/^\n+/, "") ?? "";
  const returned = earlier ? `${earlier}\n\n${text}` : text;
  return {
    taskId: before?.taskId ?? taskId,
    text: typed ? `${returned}\n\n${typed}` : returned,
    returned: {
      mutationIds: [...(before?.returned?.mutationIds ?? []), mutationId],
      length: returned.length,
      problem,
    },
  };
}

function withTyped(
  before: TaskCommentDraft | undefined,
  taskId: string,
  text: string,
): TaskCommentDraft {
  if (!before?.returned) return { taskId, text };
  const { returned } = before;
  const intact = text.startsWith(before.text.slice(0, returned.length));
  return { taskId, text, returned: { ...returned, length: intact ? returned.length : 0 } };
}

/** The drafts of one person in one Workspace. The same scope always gives the same drafts. */
export function taskCommentDrafts(scope: TaskCommentDraftScope): TaskCommentDraftStore {
  const { name, store } = persistedDrafts(scope);
  function discard(target: string): void {
    const { [target]: before, ...others } = store.getState();
    if (!before) return;
    if (Object.keys(others).length > 0) store.setState(others);
    else store.clear();
  }
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    write(target, taskId, text) {
      const { [target]: before, ...others } = store.getState();
      if ((before?.text ?? "") === text) return;
      if (text) store.setState({ ...others, [target]: withTyped(before, taskId, text) });
      else discard(target);
    },
    discard,
    giveBack(comment) {
      const { target, mutationId } = comment;
      const drafts = store.getState();
      const before = drafts[target];
      if (!before?.returned?.mutationIds.includes(mutationId))
        store.setState({ ...drafts, [target]: withReturned(before, comment) });
      return isStored(name, target, mutationId);
    },
  };
}

/** What one field holds, and nothing when it is empty. */
export function useTaskCommentDraft(
  drafts: TaskCommentDraftStore,
  target: TaskCommentDraftTarget,
): TaskCommentDraft | undefined {
  return useStore(drafts, (all) => all[target]);
}

function clearDrafts(prefix: string): void {
  // Text that storage refused is only in its store.
  const names = new Set(stores.keys());
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key) names.add(key);
    }
  } catch {
    // Storage that cannot be listed has nothing to clean up.
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    try {
      const store = stores.get(name);
      if (store) store.clear({ failClosed: true });
      else localStorage.removeItem(name);
    } catch {
      // Storage unavailable: nothing persisted to erase.
    }
  }
}

/** Removes every comment draft of a Workspace that this person left or lost. */
export function clearWorkspaceTaskCommentDrafts(serviceOrigin: string, workspaceId: string): void {
  clearDrafts(
    `${TASK_COMMENT_DRAFTS_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}:`,
  );
}

/** Removes every comment draft under `serviceOrigin` on sign-out or account switch. */
export function clearAllTaskCommentDrafts(serviceOrigin: string): void {
  clearDrafts(`${TASK_COMMENT_DRAFTS_PREFIX}${encodeURIComponent(serviceOrigin)}:`);
}

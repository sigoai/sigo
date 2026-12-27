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
});
export type TaskCommentDraft = z.infer<typeof draftSchema>;

const draftsSchema = z.record(z.string(), draftSchema);
export type TaskCommentDrafts = Readonly<Record<string, TaskCommentDraft>>;

const NO_DRAFTS: TaskCommentDrafts = {};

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

function persistedDrafts(scope: TaskCommentDraftScope): PersistedStore<TaskCommentDrafts> {
  // Inline template so the storage inventory can read the documented `sigo:task-comment-drafts:v1:*` prefix.
  const name = `sigo:task-comment-drafts:v1:${encodeURIComponent(scope.serviceOrigin)}:${encodeURIComponent(scope.workspaceId)}:${encodeURIComponent(scope.accountId)}`;
  const existing = stores.get(name);
  if (existing) return existing;
  const store = createPersistedStore<TaskCommentDrafts>({
    key: { name, medium: "localStorage", retention: "service" },
    schema: draftsSchema,
    storage: draftStorage,
    defaultValue: NO_DRAFTS,
  });
  stores.set(name, store);
  return store;
}

/** The drafts of one person in one Workspace. The same scope always gives the same drafts. */
export function taskCommentDrafts(scope: TaskCommentDraftScope): TaskCommentDraftStore {
  const store = persistedDrafts(scope);
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    write(target, taskId, text) {
      const { [target]: before, ...others } = store.getState();
      if ((before?.text ?? "") === text) return;
      if (text) store.setState({ ...others, [target]: { ...before, taskId, text } });
      else if (Object.keys(others).length > 0) store.setState(others);
      else store.clear();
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

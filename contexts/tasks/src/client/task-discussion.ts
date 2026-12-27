import type {
  WorkspaceSyncPartition,
  WorkspaceSyncSession,
  WorkspaceSyncStoredRows,
} from "@sigo/workspaces/client";

import { groupTaskCommentThreads, type TaskCommentThreadView } from "../contract/task-comments.ts";
import { TASKS_COLLECTION } from "../contract/tasks.ts";
import {
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "./task-collections.ts";

/** A thread as this device knows it. */
export interface TaskDiscussionThread extends TaskCommentThreadView {
  /** Comments that this device has not sent yet. */
  readonly unsentIds: readonly string[];
}

/** The threads of one Task, in the shape of a store. */
export interface TaskDiscussion {
  getState(): readonly TaskDiscussionThread[];
  getInitialState(): readonly TaskDiscussionThread[];
  subscribe(listener: () => void): () => void;
  /** Resolves once nothing that was said before is missing. Asks for it before other comments. */
  load(): Promise<void>;
}

const NOTHING_SAID: readonly TaskDiscussionThread[] = [];

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameThread(a: TaskDiscussionThread, b: TaskDiscussionThread): boolean {
  return (
    a.id === b.id &&
    a.resolution === b.resolution &&
    sameItems(a.comments, b.comments) &&
    sameItems(a.unsentIds, b.unsentIds)
  );
}

function partitionOfTask(taskId: string): WorkspaceSyncPartition {
  return {
    partition: taskId,
    collections: [taskCommentThreadsCollectionDescriptor, taskCommentsCollectionDescriptor],
  };
}

/**
 * The comments to have on this device before a session shows its first page, when that page is a Task.
 * `taskKey` is the identifier or the id of the Task, as an address holds it.
 */
export function discussionOfLinkedTask(
  stored: WorkspaceSyncStoredRows,
  taskKey: string,
): WorkspaceSyncPartition | undefined {
  const identifier = taskKey.toUpperCase();
  const task = stored[TASKS_COLLECTION]?.find(
    (row) => row["identifier"] === identifier || row["id"] === taskKey,
  );
  return typeof task?.["id"] === "string" ? partitionOfTask(task["id"]) : undefined;
}

/**
 * Picks the discussion of one Task out of the comments of the whole Workspace. One pass over the rows
 * is cheaper than an index of all Tasks that every change would have to rebuild, because only the open
 * Task asks. What did not change keeps its identity, so a page draws only what is new.
 */
export function createTaskDiscussion(
  session: WorkspaceSyncSession,
  taskId: string,
): TaskDiscussion {
  const threads = session.getCollection(taskCommentThreadsCollectionDescriptor);
  const comments = session.getCollection(taskCommentsCollectionDescriptor);
  let current = NOTHING_SAID;
  let stale = true;

  function read(): readonly TaskDiscussionThread[] {
    const ofTask = threads.list().filter((thread) => thread.taskId === taskId);
    if (ofTask.length === 0) return NOTHING_SAID;
    const threadIds = new Set(ofTask.map(({ id }) => id));
    const said = comments.list().filter(({ threadId }) => threadIds.has(threadId));
    const known = new Map(current.map((thread) => [thread.id, thread]));
    const next = groupTaskCommentThreads(ofTask, said).map((view) => {
      const { id, resolution } = view;
      const thread: TaskDiscussionThread = {
        id,
        taskId,
        resolution,
        comments: view.comments,
        unsentIds: view.comments.flatMap((said) =>
          comments.isConfirmed(said.id) ? [] : [said.id],
        ),
      };
      const before = known.get(id);
      return before && sameThread(before, thread) ? before : thread;
    });
    return sameItems(current, next) ? current : next;
  }

  let subscribers = 0;
  function getState() {
    // Without a subscription nothing says when the rows change.
    if (stale || subscribers === 0) {
      current = read();
      stale = false;
    }
    return current;
  }

  return {
    load: () => session.loadPartition(partitionOfTask(taskId)),
    getState,
    getInitialState: getState,
    subscribe(listener) {
      const changed = () => {
        stale = true;
        listener();
      };
      subscribers += 1;
      stale = true;
      const stops = [threads.subscribe(changed), comments.subscribe(changed)];
      return () => {
        subscribers -= 1;
        for (const stop of stops) stop();
      };
    },
  };
}

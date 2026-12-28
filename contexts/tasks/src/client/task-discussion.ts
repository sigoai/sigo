import type { WorkspaceSyncSession, WorkspaceSyncStoredRows } from "@sigo/workspaces/client";

import type { TaskCommentReaction } from "../contract/task-comment-reactions.ts";
import { groupTaskCommentThreads, type TaskCommentThreadView } from "../contract/task-comments.ts";
import { TASKS_COLLECTION } from "../contract/tasks.ts";
import {
  taskCommentReactionsCollectionDescriptor,
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "./task-collections.ts";

/** A thread as this device knows it. */
export interface TaskDiscussionThread extends TaskCommentThreadView {
  /** Comments that this device has not sent yet. */
  readonly unsentIds: readonly string[];
  /** To the comments that are not deleted, oldest first. */
  readonly reactions: readonly TaskCommentReaction[];
}

export interface TaskDiscussionState {
  readonly threads: readonly TaskDiscussionThread[];
  /** Nothing that was said before is missing. Until then, comments that come in are not new. */
  readonly known: boolean;
}

/** What was said about one Task, in the shape of a store. It is read and live while somebody subscribes. */
export interface TaskDiscussion {
  getState(): TaskDiscussionState;
  getInitialState(): TaskDiscussionState;
  subscribe(listener: () => void): () => void;
}

function compareReactions(a: TaskCommentReaction, b: TaskCommentReaction): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
}

const NOTHING_SAID: TaskDiscussionState = { threads: [], known: false };

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameThread(a: TaskDiscussionThread, b: TaskDiscussionThread): boolean {
  return (
    a.id === b.id &&
    a.resolution === b.resolution &&
    sameItems(a.comments, b.comments) &&
    sameItems(a.unsentIds, b.unsentIds) &&
    sameItems(a.reactions, b.reactions)
  );
}

/**
 * The partition to read before a session shows its first page, when that page is a Task. `taskKey` is the
 * identifier or the id of the Task, as an address holds it.
 */
export function discussionOfLinkedTask(
  stored: WorkspaceSyncStoredRows,
  taskKey: string,
): string | undefined {
  const identifier = taskKey.toUpperCase();
  const task = stored[TASKS_COLLECTION]?.find(
    (row) => row["identifier"] === identifier || row["id"] === taskKey,
  );
  return typeof task?.["id"] === "string" ? task["id"] : undefined;
}

/**
 * Joins the comments of one Task into its threads. What did not change keeps its identity, so a page
 * draws only what is new.
 */
export function createTaskDiscussion(
  session: WorkspaceSyncSession,
  taskId: string,
): TaskDiscussion {
  const partition = session.getPartition(taskId);
  const threads = partition.getCollection(taskCommentThreadsCollectionDescriptor);
  const comments = partition.getCollection(taskCommentsCollectionDescriptor);
  const reactions = partition.getCollection(taskCommentReactionsCollectionDescriptor);
  let current = NOTHING_SAID;
  let stale = true;

  function readThreads(): readonly TaskDiscussionThread[] {
    const before = new Map(current.threads.map((thread) => [thread.id, thread]));
    const byComment = new Map<string, TaskCommentReaction[]>();
    for (const reaction of reactions.list()) {
      const list = byComment.get(reaction.commentId);
      if (list) list.push(reaction);
      else byComment.set(reaction.commentId, [reaction]);
    }
    const next = groupTaskCommentThreads(threads.list(), comments.list()).map((view) => {
      const thread: TaskDiscussionThread = {
        id: view.id,
        taskId,
        resolution: view.resolution,
        comments: view.comments,
        unsentIds: view.comments.flatMap(({ id }) => (comments.isConfirmed(id) ? [] : [id])),
        reactions: view.comments
          .flatMap(({ id, body }) => (body === null ? [] : (byComment.get(id) ?? [])))
          .sort(compareReactions),
      };
      const known = before.get(view.id);
      return known && sameThread(known, thread) ? known : thread;
    });
    return sameItems(current.threads, next) ? current.threads : next;
  }

  function read(): TaskDiscussionState {
    const known = partition.isLoaded();
    // A page that was out of sight keeps what it showed until its comments are read again.
    const isAway = current.known && !known;
    const said = isAway ? current.threads : readThreads();
    if (said === current.threads && known === current.known) return current;
    return { threads: said, known };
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
    getState,
    getInitialState: getState,
    subscribe(listener) {
      const changed = () => {
        stale = true;
        listener();
      };
      subscribers += 1;
      stale = true;
      const close = partition.open(changed);
      return () => {
        subscribers -= 1;
        close();
      };
    },
  };
}

/** Does something once everything that was said about a Task is known, also when no page shows it. */
export function withTaskDiscussion(
  session: WorkspaceSyncSession,
  taskId: string,
  act: (discussion: TaskDiscussion) => void,
): void {
  const discussion = createTaskDiscussion(session, taskId);
  let close: (() => void) | undefined;
  const check = () => {
    if (!close || !discussion.getState().known) return;
    const done = close;
    close = undefined;
    act(discussion);
    done();
  };
  close = discussion.subscribe(check);
  check();
}

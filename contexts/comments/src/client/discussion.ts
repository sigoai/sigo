import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import type { CommentReaction } from "../contract/comment-reactions.ts";
import {
  groupCommentThreads,
  type CommentSubject,
  type CommentThreadView,
} from "../contract/comments.ts";
import {
  commentReactionsCollectionDescriptor,
  commentThreadsCollectionDescriptor,
  commentsCollectionDescriptor,
} from "./collections.ts";

/** A thread as this device knows it. */
export interface DiscussionThread extends CommentThreadView {
  /** Comments that this device has not sent yet. */
  readonly unsentIds: readonly string[];
  /** To the comments that are not deleted, oldest first. */
  readonly reactions: readonly CommentReaction[];
}

export interface DiscussionState {
  readonly threads: readonly DiscussionThread[];
  /** Nothing that was said before is missing. Until then, comments that come in are not new. */
  readonly known: boolean;
}

/** What was said about one subject, in the shape of a store. It is read and live while somebody subscribes. */
export interface Discussion {
  getState(): DiscussionState;
  getInitialState(): DiscussionState;
  subscribe(listener: () => void): () => void;
}

function compareReactions(a: CommentReaction, b: CommentReaction): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
}

const NOTHING_SAID: DiscussionState = { threads: [], known: false };

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameThread(a: DiscussionThread, b: DiscussionThread): boolean {
  return (
    a.id === b.id &&
    a.resolution === b.resolution &&
    sameItems(a.comments, b.comments) &&
    sameItems(a.unsentIds, b.unsentIds) &&
    sameItems(a.reactions, b.reactions)
  );
}

/**
 * Joins the comments of one subject into its threads. What did not change keeps its identity, so a page
 * draws only what is new.
 */
export function createDiscussion(
  session: WorkspaceSyncSession,
  subjectId: string,
  kind: CommentSubject["kind"] = "task",
): Discussion {
  const partition = session.getPartition(subjectId);
  const threads = partition.getCollection(commentThreadsCollectionDescriptor);
  const comments = partition.getCollection(commentsCollectionDescriptor);
  const reactions = partition.getCollection(commentReactionsCollectionDescriptor);
  let current = NOTHING_SAID;
  let stale = true;

  function readThreads(): readonly DiscussionThread[] {
    const before = new Map(current.threads.map((thread) => [thread.id, thread]));
    const byComment = new Map<string, CommentReaction[]>();
    for (const reaction of reactions.list()) {
      const list = byComment.get(reaction.commentId);
      if (list) list.push(reaction);
      else byComment.set(reaction.commentId, [reaction]);
    }
    const next = groupCommentThreads(
      threads.list().filter((thread) => thread.subject.kind === kind),
      comments.list(),
    ).map((view) => {
      const thread: DiscussionThread = {
        id: view.id,
        subject: view.subject,
        resolution: view.resolution,
        comments: view.comments,
        unsentIds: view.comments.flatMap(({ id }) => (comments.getConfirmed(id) ? [] : [id])),
        reactions: view.comments
          .flatMap(({ id, body }) => (body === null ? [] : (byComment.get(id) ?? [])))
          .sort(compareReactions),
      };
      const known = before.get(view.id);
      return known && sameThread(known, thread) ? known : thread;
    });
    return sameItems(current.threads, next) ? current.threads : next;
  }

  function read(): DiscussionState {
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

/** Does something once everything that was said about a subject is known, also when no page shows it. */
export function withDiscussion(
  session: WorkspaceSyncSession,
  subjectId: string,
  act: (discussion: Discussion) => void,
  kind: CommentSubject["kind"] = "task",
): void {
  const discussion = createDiscussion(session, subjectId, kind);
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

import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";
import { Fragment, useEffect, useRef, useState } from "react";

import { commentAuthor, type TaskActivityRoster } from "./task-activity-people.tsx";
import { useTaskCommentDraft, type TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { TaskCommentField } from "./task-comment-field.tsx";
import {
  RepliesBetween,
  ResolvedThreadLine,
  taskThreadLayout,
} from "./task-comment-thread-fold.tsx";
import { TaskCommentArticle } from "./task-comment.tsx";
import type { LineRange } from "./use-drawn-lines.ts";
import type { TaskCommentActionsFor } from "./use-task-comment-actions.ts";
import type { TaskCommentEditing } from "./use-task-comment-editing.ts";

const REPLY_LABEL = "Leave a reply\u2026";

/** What every thread of a Task needs to know about the person who reads it. */
export interface TaskCommentReader {
  readonly accountId: string | null;
  readonly roster: TaskActivityRoster;
  readonly isOffline: boolean;
  readonly canPost: boolean;
  /** What this person is writing. */
  readonly drafts: TaskCommentDraftStore;
  readonly now: number;
  readonly actionsFor: TaskCommentActionsFor;
  /** Adds this person's reaction to a comment, or takes it back. */
  readonly onReact: (comment: TaskComment, emoji: string, reacted: boolean) => void;
  readonly editing: TaskCommentEditing;
}

/** The comment that the page leads to. */
export interface PointedComment {
  readonly id: string;
  readonly lit: boolean;
  readonly whole: boolean;
}

/**
 * Whether a resolved thread is folded, and the line that takes the focus of a comment that it hides. It
 * unfolds for `soughtId`, a comment that the page leads to and that the fold would hide.
 */
function useThreadFold(
  { resolution }: TaskDiscussionThread,
  accountId: string | null,
  soughtId: string | undefined,
) {
  const line = useRef<HTMLButtonElement>(null);
  const settled = resolution && (resolution.conclusionId ?? "");
  const [fold, setFold] = useState({
    settled,
    unfolded: soughtId !== undefined,
    mine: false,
    soughtId,
  });
  if (fold.settled !== settled) {
    const mine = resolution?.resolvedBy === accountId;
    // What somebody else resolves stays open for a person who may be reading it.
    const unfolded = !mine && (fold.settled === null || fold.unfolded);
    setFold({ settled, unfolded, mine, soughtId });
  } else if (fold.soughtId !== soughtId) {
    setFold({ ...fold, unfolded: fold.unfolded || soughtId !== undefined, soughtId });
  }
  const { unfolded, mine } = fold;

  useEffect(() => {
    if (!mine || unfolded) return;
    // The menu that resolved it went away with its comment.
    const at = document.activeElement;
    if (at === document.body || at?.closest("[role=menu]")) line.current?.focus();
  }, [mine, unfolded]);

  return {
    line,
    unfolded,
    toggle: () => setFold({ settled, unfolded: !unfolded, mine: false, soughtId }),
  };
}

/** A first comment, its replies one step in, and the place for the next one. Resolved, it is folded. */
export function TaskCommentThread({
  thread,
  drawn,
  pointed,
  firstNewId,
  reader,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  /** The comments to draw while the page fills. All of them without it. */
  readonly drawn: LineRange | undefined;
  readonly pointed: PointedComment | undefined;
  /** `New` stands above this comment. */
  readonly firstNewId?: string | undefined;
  readonly reader: TaskCommentReader;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const { comments, resolution } = thread;
  const { conclusion, folded, hidden } = taskThreadLayout(
    thread,
    (id) => reader.editing.stateOf(id) !== undefined,
  );
  const sought = comments.find(({ id }) => id === pointed?.id);
  const { line, unfolded, toggle } = useThreadFold(
    thread,
    reader.accountId,
    sought && !folded.includes(sought) ? sought.id : undefined,
  );
  const nameOf = (person: Pick<TaskComment, "authorId" | "authorName">) =>
    commentAuthor(person, reader.roster, reader.accountId).name;
  const resolver =
    resolution &&
    nameOf({ authorId: resolution.resolvedBy, authorName: resolution.resolvedByName });
  const whole = resolution === null || unfolded || (conclusion !== undefined && hidden === 0);
  const shown = whole ? comments.slice(drawn?.from, drawn?.to) : folded;
  const first = shown.find(({ id }) => id === thread.id);
  const replies = shown.filter((comment) => comment !== first);

  function article(comment: TaskComment) {
    return (
      <Fragment key={comment.id}>
        {comment.id === firstNewId && comment.id !== thread.id && <NewLine />}
        <TaskCommentArticle
          comment={comment}
          author={commentAuthor(comment, reader.roster, reader.accountId)}
          isReply={comment.id !== thread.id}
          waits={reader.isOffline && thread.unsentIds.includes(comment.id)}
          now={reader.now}
          actions={reader.actionsFor(comment, thread)}
          reactions={thread.reactions.filter(({ commentId }) => commentId === comment.id)}
          myAccountId={reader.accountId}
          nameOf={({ accountId, accountName }) =>
            nameOf({ authorId: accountId, authorName: accountName })
          }
          onReact={
            reader.canPost ? (emoji, reacted) => reader.onReact(comment, emoji, reacted) : undefined
          }
          lit={pointed?.id === comment.id && pointed.lit}
          whole={pointed?.id === comment.id && pointed.whole}
          taskId={thread.taskId}
          drafts={reader.drafts}
          editing={reader.editing}
          canSave={reader.canPost}
          settledBy={comment === conclusion ? (resolver ?? undefined) : undefined}
        />
      </Fragment>
    );
  }

  return (
    <li data-slot="task-comment-thread" data-thread-id={thread.id} className="outline-none">
      {firstNewId === thread.id && <NewLine />}
      {resolver !== null && conclusion === undefined && comments[0] && (
        <ResolvedThreadLine
          ref={line}
          thread={thread}
          author={nameOf(comments[0])}
          resolver={resolver}
          unfolded={unfolded}
          onToggle={toggle}
        />
      )}
      {first && article(first)}
      {conclusion && hidden > 0 && (
        <RepliesBetween hidden={hidden} unfolded={unfolded} onToggle={toggle} />
      )}
      {replies.map(article)}
      <ReplyPlace thread={thread} reader={reader} offered={whole} onReply={onReply} />
    </li>
  );
}

/** Where reading stopped. Everything under it came since. */
function NewLine() {
  return (
    <div
      role="separator"
      aria-label="New since you were here"
      className="mt-2 mb-1 flex items-center gap-2.5 text-label leading-4 font-medium text-fg-muted"
    >
      New
      <span aria-hidden="true" className="h-px flex-1 bg-line" />
    </div>
  );
}

/** Where the next reply is written. A folded thread does not offer it, but never hides a text that is there. */
function ReplyPlace({
  thread,
  reader,
  offered,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  readonly reader: TaskCommentReader;
  readonly offered: boolean;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const target = `thread:${thread.id}` as const;
  const hasDraft = useTaskCommentDraft(reader.drafts, target) !== undefined;
  const [field, setField] = useState<"closed" | "asked" | "kept">("closed");
  // It then stays while it has the focus, also when the text is deleted or posted.
  if (hasDraft && field === "closed") setField("kept");

  if (field !== "closed")
    return (
      <div className="mt-2 mb-2.5 ml-7">
        <TaskCommentField
          drafts={reader.drafts}
          target={target}
          taskId={thread.taskId}
          label={REPLY_LABEL}
          submitLabel="Reply"
          canPost={reader.canPost}
          onPost={(markdown) => onReply(thread.id, markdown)}
          autoFocus={field === "asked"}
          onLeaveEmpty={() => setField("closed")}
        />
      </div>
    );
  if (!offered) return null;
  return (
    <button
      type="button"
      onClick={() => setField("asked")}
      className="mt-0.5 mb-1.5 ml-5 flex h-7 cursor-pointer items-center rounded-capsule border-0 bg-transparent px-2 text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      {REPLY_LABEL}
    </button>
  );
}

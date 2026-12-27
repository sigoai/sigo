import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";
import { useEffect, useRef, useState } from "react";

import { commentAuthor, type TaskActivityRoster } from "./task-activity-people.tsx";
import { TaskCommentField } from "./task-comment-field.tsx";
import {
  RepliesBetween,
  ResolvedThreadLine,
  taskThreadLayout,
} from "./task-comment-thread-fold.tsx";
import { TaskCommentArticle } from "./task-comment.tsx";
import type { TaskCommentActionsFor } from "./use-task-comment-actions.ts";

const REPLY_LABEL = "Leave a reply\u2026";

/** What every thread of a Task needs to know about the person who reads it. */
export interface TaskCommentReader {
  readonly accountId: string | null;
  readonly roster: TaskActivityRoster;
  readonly isOffline: boolean;
  readonly canPost: boolean;
  readonly now: number;
  readonly actionsFor: TaskCommentActionsFor;
}

/** Whether a resolved thread is folded, and the line that takes the focus of a comment that it hides. */
function useThreadFold(
  { resolution }: TaskDiscussionThread,
  accountId: string | null,
  replying: boolean,
) {
  const line = useRef<HTMLButtonElement>(null);
  const settled = resolution && (resolution.conclusionId ?? "");
  const [fold, setFold] = useState({ settled, unfolded: false, mine: false });
  if (fold.settled !== settled) {
    const mine = resolution?.resolvedBy === accountId;
    // What somebody else resolves stays open for a person who may be reading it, or writes in it.
    const unfolded = replying || (!mine && (fold.settled === null || fold.unfolded));
    setFold({ settled, unfolded, mine });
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
    toggle: () => setFold({ settled, unfolded: !unfolded, mine: false }),
  };
}

/** A first comment, its replies one step in, and the place for the next one. Resolved, it is folded. */
export function TaskCommentThread({
  thread,
  reader,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  readonly reader: TaskCommentReader;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const [replying, setReplying] = useState(false);
  const { line, unfolded, toggle } = useThreadFold(thread, reader.accountId, replying);
  const { comments, resolution } = thread;
  const { conclusion, folded, hidden } = taskThreadLayout(thread);
  const nameOf = (person: Pick<TaskComment, "authorId" | "authorName">) =>
    commentAuthor(person, reader.roster, reader.accountId).name;
  const resolver =
    resolution &&
    nameOf({ authorId: resolution.resolvedBy, authorName: resolution.resolvedByName });
  const whole = resolution === null || unfolded || (conclusion !== undefined && hidden === 0);
  const [first, ...replies] = whole ? comments : folded;

  function article(comment: TaskComment) {
    return (
      <TaskCommentArticle
        key={comment.id}
        comment={comment}
        author={commentAuthor(comment, reader.roster, reader.accountId)}
        isReply={comment.id !== thread.id}
        waits={reader.isOffline && thread.unsentIds.includes(comment.id)}
        now={reader.now}
        actions={reader.actionsFor(comment, thread)}
        settledBy={comment === conclusion ? (resolver ?? undefined) : undefined}
      />
    );
  }

  return (
    <li data-slot="task-comment-thread">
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
      {whole && (
        <ReplyPlace
          thread={thread}
          reader={reader}
          open={replying}
          onOpenChange={setReplying}
          onReply={onReply}
        />
      )}
    </li>
  );
}

function ReplyPlace({
  thread,
  reader,
  open,
  onOpenChange,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  readonly reader: TaskCommentReader;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  if (open)
    return (
      <div className="mt-2 mb-2.5 ml-7">
        <TaskCommentField
          label={REPLY_LABEL}
          submitLabel="Reply"
          canPost={reader.canPost}
          onPost={(markdown) => onReply(thread.id, markdown)}
          autoFocus
          onLeaveEmpty={() => onOpenChange(false)}
        />
      </div>
    );
  return (
    <button
      type="button"
      onClick={() => onOpenChange(true)}
      className="mt-0.5 mb-1.5 ml-5 flex h-7 cursor-pointer items-center rounded-capsule border-0 bg-transparent px-2 text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      {REPLY_LABEL}
    </button>
  );
}

import type { TaskDiscussionThread } from "@sigo/tasks/client";
import { useState } from "react";

import { commentAuthor, type TaskActivityRoster } from "./task-activity-people.tsx";
import { TaskCommentField } from "./task-comment-field.tsx";
import { TaskCommentArticle } from "./task-comment.tsx";
import type { LineRange } from "./use-drawn-lines.ts";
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

/** The comment that the page leads to. */
export interface PointedComment {
  readonly id: string;
  readonly lit: boolean;
  readonly whole: boolean;
}

/** A first comment, its replies one step in, and the place for the next one. */
export function TaskCommentThread({
  thread,
  drawn,
  pointed,
  reader,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  /** The comments to draw while the page fills. All of them without it. */
  readonly drawn: LineRange | undefined;
  readonly pointed: PointedComment | undefined;
  readonly reader: TaskCommentReader;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const [replying, setReplying] = useState(false);
  return (
    <li data-slot="task-comment-thread" data-thread-id={thread.id} className="outline-none">
      {thread.comments.slice(drawn?.from, drawn?.to).map((comment) => (
        <TaskCommentArticle
          key={comment.id}
          comment={comment}
          author={commentAuthor(comment, reader.roster, reader.accountId)}
          isReply={comment.id !== thread.id}
          waits={reader.isOffline && thread.unsentIds.includes(comment.id)}
          now={reader.now}
          actions={reader.actionsFor(comment, thread)}
          lit={pointed?.id === comment.id && pointed.lit}
          whole={pointed?.id === comment.id && pointed.whole}
        />
      ))}
      {replying ? (
        <div className="mt-2 mb-2.5 ml-7">
          <TaskCommentField
            label={REPLY_LABEL}
            submitLabel="Reply"
            canPost={reader.canPost}
            onPost={(markdown) => onReply(thread.id, markdown)}
            autoFocus
            onLeaveEmpty={() => setReplying(false)}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setReplying(true)}
          className="mt-0.5 mb-1.5 ml-5 flex h-7 cursor-pointer items-center rounded-capsule border-0 bg-transparent px-2 text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {REPLY_LABEL}
        </button>
      )}
    </li>
  );
}

import type { TaskDiscussionThread } from "@sigo/tasks/client";
import { useState } from "react";

import { commentAuthor, type TaskActivityRoster } from "./task-activity-people.tsx";
import { useTaskCommentDraft, type TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { TaskCommentField } from "./task-comment-field.tsx";
import { TaskCommentArticle } from "./task-comment.tsx";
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
  readonly editing: TaskCommentEditing;
}

/** A first comment, its replies one step in, and the place for the next one. */
export function TaskCommentThread({
  thread,
  reader,
  onReply,
}: {
  readonly thread: TaskDiscussionThread;
  readonly reader: TaskCommentReader;
  readonly onReply: (threadId: string, markdown: string) => void;
}) {
  const target = `thread:${thread.id}` as const;
  const hasDraft = useTaskCommentDraft(reader.drafts, target) !== undefined;
  const [field, setField] = useState<"closed" | "asked" | "kept">("closed");
  // It then stays while it has the focus, also when the text is deleted or posted.
  if (hasDraft && field === "closed") setField("kept");
  return (
    <li data-slot="task-comment-thread">
      {thread.comments.map((comment) => (
        <TaskCommentArticle
          key={comment.id}
          comment={comment}
          author={commentAuthor(comment, reader.roster, reader.accountId)}
          isReply={comment.id !== thread.id}
          waits={reader.isOffline && thread.unsentIds.includes(comment.id)}
          now={reader.now}
          actions={reader.actionsFor(comment, thread)}
          taskId={thread.taskId}
          drafts={reader.drafts}
          editing={reader.editing}
          canSave={reader.canPost}
        />
      ))}
      {field !== "closed" ? (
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
      ) : (
        <button
          type="button"
          onClick={() => setField("asked")}
          className="mt-0.5 mb-1.5 ml-5 flex h-7 cursor-pointer items-center rounded-capsule border-0 bg-transparent px-2 text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {REPLY_LABEL}
        </button>
      )}
    </li>
  );
}

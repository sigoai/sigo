import type { TaskComment } from "@sigo/tasks/contract";
import { Check } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import { PersonMark } from "./task-activity-people.tsx";
import { TaskCommentMenu, type TaskCommentActions } from "./task-comment-menu.tsx";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

/** One comment of a Task, or the place of a deleted one that has replies (TaskActivity board). */
export function TaskCommentArticle({
  comment,
  author,
  isReply,
  waits,
  now,
  actions,
  lit,
  whole,
  settledBy,
}: {
  readonly comment: TaskComment;
  readonly author: { readonly name: string; readonly former: boolean };
  readonly isReply: boolean;
  /** It is on this device only, until the Service can be reached. */
  readonly waits: boolean;
  readonly now: number;
  readonly actions: TaskCommentActions;
  /** The page has just led here. */
  readonly lit: boolean;
  /** A link leads here, so the text is not cut. */
  readonly whole: boolean;
  /** It is the conclusion of its thread, which this person resolved. */
  readonly settledBy?: string | undefined;
}) {
  const { body, via, createdAt } = comment;
  const time = (
    <time
      dateTime={new Date(createdAt).toISOString()}
      className="flex-none text-label text-fg-subtle tabular-nums"
    >
      {waits ? "Sends when you are online" : formatTaskUpdatedTime(createdAt, now)}
    </time>
  );

  if (body === null)
    return (
      <div
        data-slot="task-comment-deleted"
        data-comment-id={comment.id}
        data-lit={lit || undefined}
        className="mt-2 flex items-center gap-2.5 rounded-row py-1.5 text-body leading-5 text-fg-subtle outline-none"
      >
        <span
          aria-hidden="true"
          className="size-4.5 flex-none rounded-capsule ring-1 ring-line-control ring-inset"
        />
        <span className="flex-1">Comment deleted</span>
        {time}
      </div>
    );

  return (
    <article
      data-slot="task-comment"
      data-comment-id={comment.id}
      data-lit={lit || undefined}
      aria-label={`Comment by ${author.name}`}
      className={cn(
        "group/comment relative -mr-2.5 flex items-start gap-2.5 rounded-row px-2.5 py-1.5 outline-none hover:bg-fill-selected has-[[data-slot=task-comment-more]:focus-visible]:bg-fill-selected has-[[data-slot=task-comment-more][data-state=open]]:bg-fill-selected",
        isReply ? "ml-4.5" : "mt-2 -ml-2.5",
      )}
    >
      <PersonMark name={author.name} />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center gap-2 text-body leading-5">
          <span className="min-w-0 truncate font-medium text-fg">{author.name}</span>
          {via && (
            <span
              title={`Written by ${via} for ${author.name}`}
              className="min-w-0 truncate text-fg-subtle"
            >
              via {via}
            </span>
          )}
          {author.former && <span className="flex-none text-fg-subtle">Former member</span>}
          {settledBy !== undefined && (
            <span
              title={`Resolved by ${settledBy}`}
              className="flex flex-none items-center gap-1.25 text-label text-fg-muted"
            >
              <Check aria-hidden="true" className="size-3" strokeWidth={2.7} />
              Conclusion
            </span>
          )}
          <span className="flex-1" />
          <TaskCommentMenu author={author.name} actions={actions} />
          {time}
        </div>
        <CommentBody markdown={body} whole={whole} />
      </div>
    </article>
  );
}

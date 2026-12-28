import type { TaskComment, TaskCommentReaction } from "@sigo/tasks/contract";
import { Check } from "lucide-react";
import { useRef } from "react";
import { flushSync } from "react-dom";

import { cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import { PersonMark } from "./task-activity-people.tsx";
import type { TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { TaskCommentEditField } from "./task-comment-edit-field.tsx";
import { TaskCommentMenu, type TaskCommentActions } from "./task-comment-menu.tsx";
import { ReactToTaskComment, TaskCommentReactions } from "./task-comment-reactions.tsx";
import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";
import type { TaskCommentEditing } from "./use-task-comment-editing.ts";

const MORE = "[data-slot=task-comment-more]";
const AGO = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/** `5 minutes ago`, for a time that is said on hover. */
function formatAgo(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return AGO.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return AGO.format(-hours, "hour");
  const days = Math.floor(hours / 24);
  return days < 30 ? AGO.format(-days, "day") : `on ${formatTaskDetailDate(time)}`;
}

/** One comment of a Task, or the place of a deleted one that has replies (TaskActivity board). */
export function TaskCommentArticle({
  comment,
  author,
  isReply,
  waits,
  now,
  actions,
  reactions,
  myAccountId,
  nameOf,
  onReact,
  lit,
  whole,
  taskId,
  drafts,
  editing,
  canSave,
  settledBy,
}: {
  readonly comment: TaskComment;
  readonly author: { readonly name: string; readonly former: boolean };
  readonly isReply: boolean;
  /** It is on this device only, until the Service can be reached. */
  readonly waits: boolean;
  readonly now: number;
  readonly actions: TaskCommentActions;
  /** To this comment, oldest first. */
  readonly reactions: readonly TaskCommentReaction[];
  readonly myAccountId: string | null;
  readonly nameOf: (reaction: TaskCommentReaction) => string;
  /** Adds the reader's reaction or takes it back. Without it the reader cannot react. */
  readonly onReact: ((emoji: string, reacted: boolean) => void) | undefined;
  /** The page has just led here. */
  readonly lit: boolean;
  /** A link leads here, so the text is not cut. */
  readonly whole: boolean;
  readonly taskId: string;
  readonly drafts: TaskCommentDraftStore;
  readonly editing: TaskCommentEditing;
  readonly canSave: boolean;
  /** It is the conclusion of its thread, which this person resolved. */
  readonly settledBy?: string | undefined;
}) {
  const article = useRef<HTMLElement>(null);
  const { body, via, createdAt, editedAt } = comment;
  const edit = editing.stateOf(comment.id);
  const mine = new Set(
    reactions.filter(({ accountId }) => accountId === myAccountId).map(({ emoji }) => emoji),
  );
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

  function closeEdit(done: boolean) {
    if (!done) {
      editing.close(comment.id);
      return;
    }
    // The menu that opened the edit has to be there again to take the focus back.
    flushSync(() => editing.close(comment.id));
    article.current?.querySelector<HTMLElement>(MORE)?.focus();
  }

  return (
    <article
      ref={article}
      data-slot="task-comment"
      data-comment-id={comment.id}
      data-lit={lit || undefined}
      aria-label={`Comment by ${author.name}`}
      className={cn(
        "group/comment relative -mr-2.5 flex items-start gap-2.5 rounded-row px-2.5 py-1.5 outline-none",
        !edit &&
          "hover:bg-fill-selected has-[[data-comment-tool]:focus-visible]:bg-fill-selected has-[[data-comment-tool][data-state=open]]:bg-fill-selected",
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
          {!edit && (
            <span className="flex flex-none gap-0.5">
              {onReact && <ReactToTaskComment author={author.name} mine={mine} onReact={onReact} />}
              <TaskCommentMenu author={author.name} actions={actions} />
            </span>
          )}
          {editedAt !== null && (
            <span
              title={`Edited ${formatAgo(editedAt, now)}`}
              className="flex-none text-label text-fg-subtle"
            >
              Edited
            </span>
          )}
          {time}
        </div>
        {edit ? (
          <TaskCommentEditField
            comment={comment}
            taskId={taskId}
            drafts={drafts}
            canSave={canSave}
            autoFocus={edit === "asked"}
            onSave={(markdown) => editing.save(comment, markdown)}
            onClose={closeEdit}
          />
        ) : (
          <CommentBody markdown={body} whole={whole} />
        )}
        <TaskCommentReactions
          reactions={reactions}
          myAccountId={myAccountId}
          nameOf={nameOf}
          onReact={onReact}
        />
      </div>
    </article>
  );
}

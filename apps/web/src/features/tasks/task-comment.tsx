import type { DiscussionThread } from "@sigo/comments/client";
import type { CommentRow } from "@sigo/comments/contract";
import { Check } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import { ReactToComment, CommentReactions } from "../comments/comment-reactions.tsx";
import { commentAuthor, PersonMark } from "./task-activity-people.tsx";
import { TaskCommentEditField } from "./task-comment-edit-field.tsx";
import { TaskCommentMenu } from "./task-comment-menu.tsx";
import type { PointedComment, TaskCommentReader } from "./task-comment-thread.tsx";
import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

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
  thread,
  reader,
  pointed,
  settledBy,
  resolve,
}: {
  readonly comment: CommentRow;
  readonly thread: DiscussionThread;
  readonly reader: TaskCommentReader;
  /** The page leads to this comment. */
  readonly pointed: PointedComment | undefined;
  /** It is the conclusion of its thread, which this person resolved. */
  readonly resolve?: ReactNode;
  readonly settledBy?: string | undefined;
}) {
  const { roster, accountId, now, editing, drafts } = reader;
  const author = commentAuthor(comment, roster, accountId);
  const compact = thread.subject.kind === "document";
  const isReply = comment.id !== thread.id;
  // It is on this device only, until the Service can be reached.
  const waits = reader.isOffline && thread.unsentIds.includes(comment.id);
  const reactions = thread.reactions.filter(({ commentId }) => commentId === comment.id);
  const lit = pointed?.lit;
  // Without it the reader cannot react.
  const onReact = reader.canPost
    ? (emoji: string, reacted: boolean) => reader.onReact(comment, emoji, reacted)
    : undefined;
  const article = useRef<HTMLElement>(null);
  const { body, via, createdAt, editedAt } = comment;
  const edit = editing.stateOf(comment.id);
  const mine = new Set(
    reactions.filter((reaction) => reaction.accountId === accountId).map(({ emoji }) => emoji),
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
        {resolve}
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
        compact ? "-ml-2.5" : isReply ? "ml-4.5" : "mt-2 -ml-2.5",
      )}
    >
      <PersonMark name={author.name} />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "flex items-center gap-2 text-body leading-5",
            compact ? "flex-wrap gap-x-1 gap-y-0.5" : "h-5",
          )}
        >
          <span className={cn("min-w-0 truncate font-medium text-fg", compact && "max-w-full")}>
            {author.name}
          </span>
          {compact && !waits && time}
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
            <span
              className={cn(
                "flex flex-none gap-0.5",
                compact &&
                  "absolute -top-1 right-10 rounded-row bg-surface-popover opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:static pointer-coarse:opacity-100",
              )}
            >
              {onReact && <ReactToComment author={author.name} mine={mine} onReact={onReact} />}
              <TaskCommentMenu author={author.name} actions={reader.actionsFor(comment, thread)} />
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
          {resolve}
          {(!compact || waits) && time}
        </div>
        {edit ? (
          <TaskCommentEditField
            comment={comment}
            taskId={thread.subject.id}
            drafts={drafts}
            canSave={reader.canPost}
            autoFocus={edit === "asked"}
            onSave={(markdown) => editing.save(comment, markdown)}
            onClose={closeEdit}
          />
        ) : (
          <CommentBody markdown={body} whole={pointed?.whole ?? false} />
        )}
        <CommentReactions
          reactions={reactions}
          myAccountId={accountId}
          nameOf={(by) =>
            commentAuthor({ authorId: by.accountId, authorName: by.accountName }, roster, accountId)
              .name
          }
          onReact={onReact}
        />
      </div>
    </article>
  );
}

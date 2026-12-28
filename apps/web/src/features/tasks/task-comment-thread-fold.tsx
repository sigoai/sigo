import { markdownExcerpt } from "@sigo/collab/schema";
import type { TaskDiscussionThread } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import type { Ref } from "react";

// A resolved thread takes little room and still says what it was about (TaskActivity board, `resolved` and
// `conclusion`).

export interface TaskThreadLayout {
  /** The comment that settled the thread, when it is still there. */
  readonly conclusion: TaskComment | undefined;
  /** What a folded thread shows. */
  readonly folded: readonly TaskComment[];
  /** How many comments the fold hides. Without any there is nothing to unfold. */
  readonly hidden: number;
}

/** What is left of a resolved thread when it is folded. It never hides an edit that is open. */
export function taskThreadLayout(
  { id, comments, resolution }: TaskDiscussionThread,
  isEdited: (commentId: string) => boolean,
): TaskThreadLayout {
  const conclusion = comments.find(
    (comment) => comment.id === resolution?.conclusionId && comment.body !== null,
  );
  const folded = comments.filter(
    (comment) =>
      (conclusion !== undefined && (comment.id === id || comment === conclusion)) ||
      (comment.body !== null && isEdited(comment.id)),
  );
  const hidden = comments.filter(
    (comment) => comment.body !== null && !folded.includes(comment),
  ).length;
  return { conclusion, folded, hidden };
}

const replies = (count: number, more = "") =>
  `${count}${more} ${count === 1 ? "reply" : "replies"}`;

/** The line of a resolved thread. It folds and unfolds the whole thread. */
export function ResolvedThreadLine({
  ref,
  thread,
  author,
  resolver,
  unfolded,
  onToggle,
}: {
  readonly ref: Ref<HTMLButtonElement>;
  readonly thread: TaskDiscussionThread;
  /** Who wrote the first comment. */
  readonly author: string;
  readonly resolver: string;
  readonly unfolded: boolean;
  readonly onToggle: () => void;
}) {
  const body = thread.comments[0]?.body ?? null;
  const count = thread.comments.slice(1).filter((comment) => comment.body !== null).length;
  const Chevron = unfolded ? ChevronUp : ChevronDown;
  return (
    <button
      ref={ref}
      type="button"
      data-slot="task-comment-resolved"
      aria-expanded={unfolded}
      title={unfolded ? undefined : `Resolved by ${resolver}`}
      onClick={onToggle}
      className="-mx-2.5 my-1 flex h-8.5 w-[calc(100%+1.25rem)] cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <span aria-hidden="true" className="grid size-4.5 flex-none place-items-center">
        <Check className="size-3.5" strokeWidth={2.5} />
      </span>
      {unfolded ? (
        <span className="min-w-0 flex-1 truncate">Resolved by {resolver}</span>
      ) : (
        <>
          {body !== null && (
            <span className="max-w-1/3 flex-none truncate text-fg-muted">{author}</span>
          )}
          <span className="min-w-0 flex-1 truncate">
            {body === null ? "Comment deleted" : markdownExcerpt(body)}
          </span>
          <span className="flex-none text-label">
            {count === 0 ? "Resolved" : `Resolved, ${replies(count)}`}
          </span>
        </>
      )}
      <Chevron aria-hidden="true" className="size-2.5 flex-none" strokeWidth={2.7} />
    </button>
  );
}

/** Stands between the first comment and the conclusion for the replies that led to it. */
export function RepliesBetween({
  hidden,
  unfolded,
  onToggle,
}: {
  readonly hidden: number;
  readonly unfolded: boolean;
  readonly onToggle: () => void;
}) {
  const Chevron = unfolded ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-slot="task-comment-between"
      aria-expanded={unfolded}
      onClick={onToggle}
      className="my-0.5 ml-5 flex h-7 cursor-pointer items-center gap-2 rounded-capsule border-0 bg-transparent px-2 text-label text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      {unfolded ? `Hide ${replies(hidden)}` : replies(hidden, " more")}
      <Chevron aria-hidden="true" className="size-2.5" strokeWidth={2.7} />
    </button>
  );
}

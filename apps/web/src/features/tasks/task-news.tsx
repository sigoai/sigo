import type { SubjectUpdate, UpdateNews } from "@sigo/comments/contract";
import type { TextRange } from "@sigo/tasks/contract";

import { cn } from "../../ui/index.ts";
import { FoundText } from "./task-find-mark.tsx";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

// What a row of `Updates` says (DeskTaskList board, `updates`).

export interface TaskRowNews {
  readonly text: string;
  readonly at: number;
  readonly needsYou: boolean;
}

/** What is new on a Task, in one line. */
export function taskNewsText(
  news: UpdateNews,
  names: ReadonlyMap<string, string>,
  statusName: string | undefined,
): string {
  const name = names.get(news.actorId) ?? news.actorName ?? "Former member";
  const who = news.via === null ? name : `${name} via ${news.via}`;
  switch (news.kind) {
    case "comment":
      return news.excerpt ? `${who}: ${news.excerpt}` : `${who} commented`;
    case "status":
      return statusName ? `${who} moved it to ${statusName}` : `${who} changed the status`;
    case "review":
      return `${news.via ?? name} delivered a result for your review`;
    case "owner":
      return `${who} gave it to you`;
  }
}

/** What a Task in a list shows of its update. A review that waits is something to do, not something to read. */
export function taskRowSigns(update: SubjectUpdate | undefined): {
  readonly hasNews: boolean;
  readonly needsReview: boolean;
} {
  return {
    hasNews: update !== undefined && update.news.kind !== "review",
    needsReview: update?.waiting?.reason === "review",
  };
}

/** Red says that somebody waits, here as everywhere. What is only new has no mark. */
export function NeedsYouDot({ label = "Needs you" }: { readonly label?: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="size-1.75 flex-none rounded-capsule bg-status-attention"
    />
  );
}

export const REVIEW_WAITS = "Waits for your review";

/** The title of a Task in a list. Bold is all that says that something is new (decision 0009). */
export function TaskRowTitle({
  title,
  ranges,
  hasNews,
  needsReview = false,
  news,
}: {
  readonly title: string;
  /** What `Find in view` matched in it. */
  readonly ranges?: readonly TextRange[] | undefined;
  readonly hasNews: boolean;
  readonly needsReview?: boolean;
  readonly news: TaskRowNews | undefined;
}) {
  return (
    <>
      <span className={cn("min-w-0 truncate", hasNews && "font-semibold")}>
        <FoundText text={title} ranges={ranges} />
      </span>
      {needsReview && !news && <NeedsYouDot label={REVIEW_WAITS} />}
      {news && (
        <span className="ml-0.5 min-w-0 flex-1 truncate text-body text-fg-muted">{news.text}</span>
      )}
    </>
  );
}

export function TaskNewsTime({ news, now }: { readonly news: TaskRowNews; readonly now: number }) {
  return (
    <time
      dateTime={new Date(news.at).toISOString()}
      className="w-10 flex-none text-right text-label text-fg-muted tabular-nums"
    >
      {formatTaskUpdatedTime(news.at, now)}
    </time>
  );
}

/** Ends a row with the time of its last change when that is asked for, or in `Updates` with who waits for the person. */
export function TaskRowEnd({
  updatedAt,
  news,
  now,
}: {
  readonly updatedAt: number | undefined;
  readonly news: TaskRowNews | undefined;
  readonly now: number;
}) {
  if (!news)
    return updatedAt === undefined ? null : (
      <span className="w-8.5 flex-none text-right text-label text-fg-muted tabular-nums">
        {formatTaskUpdatedTime(updatedAt, now)}
      </span>
    );
  return (
    <span className="grid size-3 flex-none place-items-center">
      {news.needsYou && <NeedsYouDot />}
    </span>
  );
}

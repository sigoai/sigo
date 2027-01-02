import type { SubTaskProgress, TaskMatch, TaskRow } from "@sigo/tasks/contract";
import { ChevronRight } from "lucide-react";

import { FoundText } from "./task-find-mark.tsx";
import { TaskRowTitle, type TaskRowNews } from "./task-news.tsx";
import { TaskParentTitle } from "./task-parent-title.tsx";

/** Where a row stands among the Sub-tasks of a list. */
export interface TaskRowHierarchy {
  readonly depth: number;
  readonly parent?: Pick<TaskRow, "title" | "identifier"> | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle: () => void;
  readonly progress: SubTaskProgress | undefined;
}

/** The words of a row: its title after that of its parent, and below it the part of the description that was found. */
export function TaskRowText({
  title,
  parent,
  match,
  hasNews,
  needsReview,
  news,
}: {
  readonly title: string;
  readonly parent?: Pick<TaskRow, "title" | "identifier"> | undefined;
  readonly match?: TaskMatch | null | undefined;
  readonly hasNews: boolean;
  readonly needsReview: boolean;
  readonly news?: TaskRowNews | undefined;
}) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        {parent && (
          <>
            <TaskParentTitle
              parent={parent}
              className="max-w-[45%] min-w-7 shrink-[100000] text-body"
            />
            <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />{" "}
          </>
        )}
        <TaskRowTitle
          title={title}
          ranges={match?.title}
          hasNews={hasNews}
          needsReview={needsReview}
          news={news}
        />
      </span>
      {match?.description && (
        <span className="truncate text-label leading-4.5 text-fg-muted">
          <FoundText text={match.description.snippet} ranges={match.description.ranges} />
        </span>
      )}
    </>
  );
}

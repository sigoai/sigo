import type { FoundTasks } from "./use-task-find-query.ts";

/** The element id of the List or the Kanban that holds the results. */
export const FIND_RESULTS_ID = "task-find-results";

export interface TaskFindLineProps {
  /** Absent while there is nothing to look for. */
  readonly found: FoundTasks | undefined;
  readonly onShowDescriptions: () => void;
  readonly onShowAllTasks: () => void;
  readonly onSearchAll?: (() => void) | undefined;
}

/** Says what else there is, and is there only when it has something to say (Design Decision 0279). */
export function TaskFindLine({
  found,
  onShowDescriptions,
  onShowAllTasks,
  onSearchAll,
}: TaskFindLineProps) {
  if (!found) return null;
  const { ids, moreInDescriptions, moreInAllTasks, text } = found;
  const nothing = ids.size === 0 && moreInAllTasks === 0;
  if (!nothing && moreInDescriptions === 0 && moreInAllTasks === 0) return null;
  return (
    <div className="flex min-h-9 flex-none flex-wrap items-center gap-1 pr-3 pb-2 pl-4.5 text-label text-fg-muted">
      {nothing && (
        <span className="mr-2 min-w-0 pl-2 wrap-anywhere">
          No Tasks match &ldquo;{text.trim()}&rdquo;
        </span>
      )}
      {moreInDescriptions > 0 && (
        <LineButton onClick={onShowDescriptions}>
          {`${String(moreInDescriptions)} more in descriptions`}
        </LineButton>
      )}
      {moreInAllTasks > 0 && (
        <LineButton onClick={onShowAllTasks}>
          {`${String(moreInAllTasks)} more in All tasks`}
        </LineButton>
      )}
      {nothing && onSearchAll && (
        <LineButton onClick={onSearchAll}>Search all Workspaces</LineButton>
      )}
    </div>
  );
}

function LineButton({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-7 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-label font-medium whitespace-nowrap text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      {children}
    </button>
  );
}

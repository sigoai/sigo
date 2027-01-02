import {
  buildTaskListRows,
  queryTasks,
  type QueryTasksOptions,
  type TaskCategoryGroup,
  type TaskMatch,
  type TaskRow,
  type TaskViewDefinition,
} from "@sigo/tasks/contract";
import { useEffect, useMemo } from "react";

import { prepareTasksInSlices } from "./task-find-preparation.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskFind } from "./use-task-find.ts";

const NOTHING_FOLDED: ReadonlySet<string> = new Set();

/** What `Find in view` finds. Its groups hold only that, in the order of the View. */
export interface FoundTasks {
  readonly text: string;
  readonly groups: readonly TaskCategoryGroup[];
  readonly ids: ReadonlySet<string>;
  /** Those that only their description holds. */
  readonly inDescription: ReadonlySet<string>;
  readonly viewCount: number;
  /** Tasks with the text in their description that are not shown. */
  readonly moreInDescriptions: number;
  /** Tasks that the filters of the View leave out. */
  readonly moreInAllTasks: number;
  readonly matchOf: (task: TaskRow) => TaskMatch | null;
}

function taskIds(groups: readonly TaskCategoryGroup[]): Set<string> {
  return new Set(groups.flatMap(({ tasks }) => tasks.map(({ id }) => id)));
}

/**
 * Runs the query of the View once more with the text. The View without the text stays as it is, so its groups, columns
 * and folds are there again when the text is gone.
 */
export function useTaskFindQuery(
  find: TaskFind,
  {
    tasks,
    statuses,
    ordering,
    currentAccountId,
    filters,
    labelIndex,
    now,
    labels,
    subTasks,
    flat,
  }: Pick<
    QueryTasksOptions,
    "tasks" | "statuses" | "ordering" | "currentAccountId" | "filters" | "labelIndex" | "now"
  > & {
    readonly labels: WorkspaceTaskLabels["byId"];
    readonly subTasks: TaskViewDefinition["subTasks"];
    /** A Kanban shows no Sub-tasks below their parent. */
    readonly flat: boolean;
  },
): FoundTasks | undefined {
  const { open, active, text, descriptions } = find;
  useEffect(() => (open ? prepareTasksInSlices(tasks) : undefined), [open, tasks]);
  // Each letter searches up to 10,000 Tasks. Nothing else that renders the list may do so again.
  const query = useMemo(() => {
    if (!active) return undefined;
    const run = (includeDescriptions: boolean) =>
      queryTasks({
        tasks,
        statuses,
        ordering,
        currentAccountId,
        filters,
        labelIndex,
        countLabelOptions: false,
        now,
        list: subTasks === "hidden" ? { subTasks } : undefined,
        search: { text, labels, includeDescriptions },
      });
    return { run, first: run(false) };
  }, [
    active,
    text,
    tasks,
    statuses,
    ordering,
    currentAccountId,
    filters,
    labelIndex,
    now,
    subTasks,
    labels,
  ]);
  return useMemo(() => {
    if (!query) return undefined;
    const { first } = query;
    const firstIds = taskIds(first.groups);
    const withDescriptions = first.descriptionCount > 0 && (descriptions || first.totalCount === 0);
    const { groups } = withDescriptions ? query.run(true) : first;
    const ids = withDescriptions ? taskIds(groups) : firstIds;
    return {
      text,
      groups: groups.map((group) =>
        Object.assign({}, group, {
          listRows: buildTaskListRows(group.tasks, {
            subTasks: flat && subTasks === "nested" ? "flat" : subTasks,
            collapsedTaskIds: NOTHING_FOLDED,
          }),
        }),
      ),
      ids,
      inDescription: new Set([...ids].filter((id) => !firstIds.has(id))),
      viewCount: first.viewCount,
      moreInDescriptions: withDescriptions ? 0 : first.descriptionCount,
      moreInAllTasks: first.outsideViewCount,
      matchOf: first.matchOf,
    };
  }, [query, descriptions, text, flat, subTasks]);
}

/** Whether `text` is the number of this Task, as `45` or `PAY-45`. */
export function isTaskNumber(text: string, { number, identifier }: TaskRow): boolean {
  const query = text.trim().normalize("NFKC").toLowerCase();
  return (
    (number !== null && query === String(number)) ||
    (identifier !== null && query === identifier.toLowerCase())
  );
}

import type { SubjectUpdate } from "@sigo/comments/contract";
import {
  compareTasksByOrdering,
  buildTaskListRows,
  type TaskListPresentationOptions,
  type TaskOrdering,
  type TaskCategoryGroup,
  type TaskListPresentationRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { TaskLabelSection } from "./task-label-grouping.ts";
import type { UpdateRow } from "./use-task-update-list.ts";

export type VirtualListItem = TaskListItem | Extract<UpdateRow, { kind: "document" }>;
type TaskListItem =
  | {
      readonly kind: "open-header";
      readonly group: TaskCategoryGroup;
      /** Set while `Find in view` shows a part of the group: how many Tasks the View has there. */
      readonly viewCount?: number | undefined;
    }
  | {
      readonly kind: "closed-header";
      readonly group: TaskCategoryGroup;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "project-header";
      readonly project: WorkspaceProject | undefined;
      readonly count: number;
      readonly viewCount?: number | undefined;
      readonly taskIds: readonly string[];
    }
  | {
      readonly kind: "property-header";
      readonly column: TaskBoardColumn;
      readonly taskIds: readonly string[];
    }
  | {
      readonly kind: "label-header";
      readonly section: TaskLabelSection;
      readonly taskIds: readonly string[];
    }
  | {
      readonly kind: "updates-header";
      readonly name: string;
      readonly count: number;
    }
  | ({
      readonly kind: "task";
      /** Set in `Updates`: the row says what is new. */
      readonly update?: SubjectUpdate;
      readonly section?: TaskLabelSection;
      readonly occurrence?: string;
      /** Found only by its description, a part of which has a line below the title. */
      readonly inDescription?: boolean;
    } & TaskListPresentationRow);

export function flattenLabelSections(sections: readonly TaskLabelSection[]): VirtualListItem[] {
  const items: VirtualListItem[] = [];
  for (const section of sections) {
    items.push({ kind: "label-header", section, taskIds: section.tasks.map(({ id }) => id) });
    const labelId = section.label?.id ?? "";
    const prefix = `${labelId.length}:${labelId}`;
    for (const task of section.tasks) {
      items.push({ kind: "task", task, depth: 0, section, occurrence: prefix + task.id });
    }
  }
  return items;
}

export function taskOccurrence(item: Extract<VirtualListItem, { kind: "task" }>): string {
  return item.occurrence ?? item.task.id;
}

export function flattenPropertyColumns(
  columns: readonly TaskBoardColumn[],
  ordering: TaskOrdering,
  presentation: TaskListPresentationOptions,
): VirtualListItem[] {
  return columns.flatMap((column): VirtualListItem[] => {
    const rows = buildTaskListRows(
      column.tasks.toSorted((a, b) => compareTasksByOrdering(a, b, ordering)),
      presentation,
    );
    return [
      { kind: "property-header", column, taskIds: column.tasks.map(({ id }) => id) },
      ...rows.map((row) => Object.assign(row, { kind: "task" as const })),
    ];
  });
}

export function virtualItemKey(item: VirtualListItem, index: number): string {
  if (item.kind === "document") return item.update.id;
  if (item.kind === "task") return "task-" + taskOccurrence(item);
  if (item.kind === "label-header") return "label-" + (item.section.label?.id ?? "");
  if (item.kind === "property-header") return "property-" + item.column.id;
  if (item.kind === "updates-header") return "updates-" + item.name;
  if (item.kind === "open-header" || item.kind === "closed-header")
    return item.kind + "-" + item.group.statusId;
  return item.kind + "-" + String(index);
}

export function flattenGroups(
  groups: readonly TaskCategoryGroup[],
  expandedClosed: ReadonlySet<string>,
): TaskListItem[] {
  const items: TaskListItem[] = [];
  for (const group of groups) {
    const expanded = !group.isClosed || expandedClosed.has(group.statusId);
    if (group.isClosed) items.push({ kind: "closed-header", group, expanded });
    else items.push({ kind: "open-header", group });
    if (!expanded) continue;
    for (const row of group.listRows ?? []) items.push({ kind: "task", ...row });
  }
  return items;
}

export function flattenProjects(
  groups: readonly TaskCategoryGroup[],
  projects: ReadonlyMap<string, WorkspaceProject>,
  expandedClosed?: ReadonlySet<string>,
  ordering: TaskOrdering = "priority",
): VirtualListItem[] {
  const grouped = new Map<string | null, { ids: string[]; rows: TaskListPresentationRow[] }>();
  function projectBucket(task: TaskRow) {
    const id = task.projectId !== null && projects.has(task.projectId) ? task.projectId : null;
    const existing = grouped.get(id);
    if (existing) return existing;
    const bucket = { ids: [], rows: [] as TaskListPresentationRow[] };
    grouped.set(id, bucket);
    return bucket;
  }
  for (const group of groups) {
    if (group.isClosed && expandedClosed) continue;
    for (const task of group.tasks) projectBucket(task).ids.push(task.id);
    for (const row of group.listRows ?? []) projectBucket(row.task).rows.push(row);
  }
  const items: VirtualListItem[] = [];
  for (const [id, project] of [...projects, [null, undefined]] as const) {
    const bucket = grouped.get(id);
    if (!bucket) continue;
    items.push({ kind: "project-header", project, count: bucket.ids.length, taskIds: bucket.ids });
    const roots: TaskListPresentationRow[][] = [];
    for (const row of bucket.rows) {
      if (row.depth === 0 || roots.length === 0) roots.push([row]);
      else roots.at(-1)?.push(row);
    }
    roots.sort((a, b) => compareTasksByOrdering(a[0]!.task, b[0]!.task, ordering));
    for (const row of roots.flat()) items.push({ kind: "task", ...row });
  }
  if (expandedClosed) {
    items.push(
      ...flattenGroups(
        groups.filter((group) => group.isClosed),
        expandedClosed,
      ),
    );
  }
  return items;
}

/**
 * What a row gives up as the list gets narrower, so that its title stays readable (DeskTaskList, `width`): first its
 * second label, then its labels, its count of sub-tasks and its Project, and last its due date. In rem, so larger
 * text does it sooner.
 */
export const LIST_ROW_ROOM = {
  secondLabel: "@max-[60rem]/task-list:hidden",
  oneLabelOnly: "@min-[60rem]/task-list:hidden @max-[48rem]/task-list:hidden",
  labels: "@max-[48rem]/task-list:hidden",
  subTasks: "@max-[44rem]/task-list:hidden",
  project: "@max-[42rem]/task-list:hidden",
  // Not `hidden`: the picker that `Shift D` opens stands at this place.
  dueDate:
    "@max-[30rem]/task-list:invisible @max-[30rem]/task-list:w-0 @max-[30rem]/task-list:overflow-hidden @max-[30rem]/task-list:px-0",
} as const;

/** Row heights in rem: 36px, 54px with a line of the description, and 42px and 38px for the headers. */
const TASK_ROW_REM = 2.25;
const DESCRIPTION_ROW_REM = 3.375;
const HEADER_REM = 2.625;
const CLOSED_HEADER_REM = 2.375;

export function taskRowHeight(rem: number): number {
  return TASK_ROW_REM * rem;
}

export function itemRowHeight(item: VirtualListItem | undefined, rem: number): number {
  if (!item) return taskRowHeight(rem);
  if (
    item.kind === "open-header" ||
    item.kind === "project-header" ||
    item.kind === "label-header" ||
    item.kind === "property-header" ||
    item.kind === "updates-header"
  )
    return HEADER_REM * rem;
  if (item.kind === "closed-header") return CLOSED_HEADER_REM * rem;
  if (item.kind === "task" && item.inDescription) return DESCRIPTION_ROW_REM * rem;
  return taskRowHeight(rem);
}

export function buildFallbackVirtualRows(
  items: readonly VirtualListItem[],
  limit: number,
  rem: number,
) {
  const rows: { readonly key: string; readonly index: number; readonly start: number }[] = [];
  let offset = 0;
  const count = Math.min(items.length, limit);
  for (let index = 0; index < count; index += 1) {
    const item = items[index];
    if (item) rows.push({ key: virtualItemKey(item, index), index, start: offset });
    offset += itemRowHeight(items[index], rem);
  }
  return { rows, totalHeight: offset };
}

export function formatTaskRefForToast(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

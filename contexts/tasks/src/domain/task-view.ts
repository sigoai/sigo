import { z } from "zod";

import type { TaskBoardDimension, TaskBoardGrouping } from "../contract/task-board-move.ts";
import { TASK_ASSIGNEE_ME, taskAssigneeSchema } from "./assignee.ts";
import { taskPrioritySchema } from "./priority.ts";
import type { TaskListFilters } from "./query.ts";
import { taskStatusCategorySchema } from "./statuses.ts";
import type { TaskLabelFilterOption } from "./task-label-filter.ts";
import type { SubTaskDisplayMode } from "./task-list-rows.ts";
import type { TaskOrdering } from "./task-ordering.ts";

// A Task view (Design Decision 0216): which Tasks are shown and how they are laid out. Built-in Views,
// saved Views and a person's own unsaved changes are all one `TaskViewDefinition`.

export type TaskViewLayout = "list" | "kanban";

export interface TaskViewDefinition {
  readonly filters: TaskListFilters;
  readonly layout: TaskViewLayout;
  readonly grouping: TaskBoardGrouping;
  readonly swimlanes: TaskBoardDimension | null;
  readonly ordering: TaskOrdering;
  readonly subTasks: SubTaskDisplayMode;
  readonly showCompleted: boolean;
  readonly showEmptyColumns: boolean;
}

const id = z.string().min(1).max(64);
const ids = z.array(id).max(200).optional();
const dimension = z.enum(["status", "priority", "assignee", "project", "label"]);
const labelOptions = z.array(z.union([id, z.null(), z.object({ groupId: id })])).max(551);

// zod drops a field that is missing here without a word, so the type asks for every filter.
const filterFields = {
  statusIds: ids,
  categories: z.array(taskStatusCategorySchema).max(5).optional(),
  priorities: z.array(taskPrioritySchema).max(5).optional(),
  assignees: z
    .array(z.union([taskAssigneeSchema, z.literal(TASK_ASSIGNEE_ME)]))
    .max(200)
    .optional(),
  projectIds: ids,
  dueDate: z.enum(["overdue", "due_soon", "has_due_date", "no_due_date"]).optional(),
  labels: z.object({ any: labelOptions, all: labelOptions, none: labelOptions }).optional(),
  hasSubTasks: z.literal(true).optional(),
} satisfies Record<keyof TaskListFilters, z.ZodType>;

export const taskViewDefinitionSchema: z.ZodType<TaskViewDefinition> = z.object({
  filters: z.object(filterFields),
  layout: z.enum(["list", "kanban"]),
  grouping: z.union([dimension, z.templateLiteral(["label-group:", id])]),
  swimlanes: dimension.nullable(),
  ordering: z.enum(["manual", "priority", "dueDate", "updated", "created"]),
  subTasks: z.enum(["nested", "flat", "hidden"]),
  showCompleted: z.boolean(),
  showEmptyColumns: z.boolean(),
});

export const DEFAULT_TASK_VIEW_DEFINITION: TaskViewDefinition = {
  filters: {},
  layout: "list",
  grouping: "status",
  swimlanes: null,
  ordering: "priority",
  subTasks: "nested",
  showCompleted: false,
  showEmptyColumns: true,
};

export interface BuiltInTaskView {
  readonly id: "all" | "mine" | "active" | "backlog" | "updates";
  readonly name: string;
  readonly definition: TaskViewDefinition;
}

function builtIn(
  viewId: BuiltInTaskView["id"],
  name: string,
  filters: TaskListFilters,
): BuiltInTaskView {
  return { id: viewId, name, definition: { ...DEFAULT_TASK_VIEW_DEFINITION, filters } };
}

export const ALL_TASKS_VIEW: BuiltInTaskView = builtIn("all", "All tasks", {});

/** What is new on the Tasks that a person follows. It is read from their updates and has nothing to arrange. */
export const UPDATES_TASK_VIEW: BuiltInTaskView = builtIn("updates", "Updates", {});

/** Views every Workspace has. They are never renamed, changed or deleted. */
export const BUILT_IN_TASK_VIEWS: readonly BuiltInTaskView[] = [
  ALL_TASKS_VIEW,
  builtIn("mine", "My tasks", { assignees: [TASK_ASSIGNEE_ME] }),
  builtIn("active", "Active", { categories: ["unstarted", "started"] }),
  builtIn("backlog", "Backlog", { categories: ["backlog"] }),
  UPDATES_TASK_VIEW,
];

function sorted(values: readonly unknown[] | undefined): readonly string[] | undefined {
  return values?.length ? values.map((value) => JSON.stringify(value)).toSorted() : undefined;
}

function labelKey(options: readonly TaskLabelFilterOption[] | undefined) {
  return sorted(
    options?.map((option) => (option && typeof option === "object" ? [option.groupId] : option)),
  );
}

/** True when both show the same Tasks in the same way, whatever order the filters were picked in. */
export function sameTaskViewDefinition(
  left: TaskViewDefinition,
  right: TaskViewDefinition,
): boolean {
  return definitionKey(left) === definitionKey(right);
}

/** Each filter in a form that ignores the order of its values; `undefined` when it filters nothing. */
function filterKeys(filters: TaskListFilters): Record<keyof TaskListFilters, unknown> {
  const labels = [filters.labels?.any, filters.labels?.all, filters.labels?.none].map(labelKey);
  return {
    statusIds: sorted(filters.statusIds),
    categories: sorted(filters.categories),
    priorities: sorted(filters.priorities),
    assignees: sorted(filters.assignees),
    projectIds: sorted(filters.projectIds),
    dueDate: filters.dueDate,
    labels: labels.some(Boolean) ? labels : undefined,
    hasSubTasks: filters.hasSubTasks,
  };
}

export function hasActiveTaskFilters(filters: TaskListFilters): boolean {
  return Object.values(filterKeys(filters)).some((key) => key !== undefined);
}

function definitionKey(view: TaskViewDefinition): string {
  const key: Record<keyof TaskViewDefinition, unknown> = {
    filters: filterKeys(view.filters),
    layout: view.layout,
    grouping: view.grouping,
    swimlanes: view.swimlanes,
    ordering: view.ordering,
    subTasks: view.subTasks,
    showCompleted: view.showCompleted,
    showEmptyColumns: view.showEmptyColumns,
  };
  return JSON.stringify(key);
}

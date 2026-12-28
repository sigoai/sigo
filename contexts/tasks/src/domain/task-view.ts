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

export const taskViewDefinitionSchema: z.ZodType<TaskViewDefinition> = z.object({
  filters: z.object({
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
  }),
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

function definitionKey({ filters, ...view }: TaskViewDefinition): string {
  return JSON.stringify([
    sorted(filters.statusIds),
    sorted(filters.categories),
    sorted(filters.priorities),
    sorted(filters.assignees),
    sorted(filters.projectIds),
    filters.dueDate,
    labelKey(filters.labels?.any),
    labelKey(filters.labels?.all),
    labelKey(filters.labels?.none),
    view.layout,
    view.grouping,
    view.swimlanes,
    view.ordering,
    view.subTasks,
    view.showCompleted,
    view.showEmptyColumns,
  ]);
}

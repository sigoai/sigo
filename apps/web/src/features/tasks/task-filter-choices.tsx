import {
  assigneeAccountId,
  sameAssignee,
  type TaskAssignee,
  TASK_ASSIGNEE_ME,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type TaskListFilters,
  type TaskPriority,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";

import { DropdownMenuItem } from "../../ui/index.ts";
import type { FilterChoice } from "./task-filter-choice.tsx";
import { TaskPriorityIcon } from "./task-glyphs.tsx";
import type { TaskLabelFilterOptions } from "./task-label-filter.tsx";
import { DUE_DATE_OPTIONS, toggleInArray } from "./task-list-filters.ts";
import { TaskProjectOptions } from "./task-project-picker.tsx";
import type { TaskStatusFilterOptions } from "./task-status-filter.tsx";

function matches(a: TaskAssignee | "me", b: TaskAssignee | "me") {
  return a === "me" || b === "me" ? a === b : sameAssignee(a, b);
}

/** Every filter of the Task list, in the order of the Filter menu and of the chips. */
export function taskFilterChoices({
  filters,
  onFiltersChange,
  members,
  projects,
  assigneePicker,
  statusFilter,
  labelFilter,
}: {
  readonly filters: TaskListFilters;
  readonly onFiltersChange: (filters: TaskListFilters) => void;
  readonly members: readonly WorkspaceMember[];
  /** Absent in the list of one Project, which cannot be filtered by Project. */
  readonly projects: readonly WorkspaceProject[] | undefined;
  readonly assigneePicker: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  };
  readonly statusFilter: TaskStatusFilterOptions;
  readonly labelFilter: TaskLabelFilterOptions;
}): readonly FilterChoice[] {
  const assigneeNames = (filters.assignees ?? []).map((id) =>
    id === null
      ? "Unassigned"
      : id === TASK_ASSIGNEE_ME
        ? "Me"
        : (members.find((member) => member.accountId === assigneeAccountId(id))?.name ??
          "Former member"),
  );
  const priorityNames = (filters.priorities ?? []).map(
    (priority) => TASK_PRIORITY_LABELS[priority],
  );
  const activeDueOption = DUE_DATE_OPTIONS.find((item) => item.value === filters.dueDate);
  const [projectFilterId] = filters.projectIds ?? [];
  const projectName =
    projectFilterId === undefined
      ? undefined
      : (projects?.find((project) => project.id === projectFilterId)?.name ?? "Deleted Project");
  const selectedAssignees = filters.assignees ?? [];
  const toggleAssignee = (value: TaskAssignee | "me") => {
    const assignees = selectedAssignees.some((a) => matches(a, value))
      ? selectedAssignees.filter((a) => !matches(a, value))
      : [...selectedAssignees, value];
    onFiltersChange({ ...filters, assignees });
  };

  const choices: FilterChoice[] = [
    {
      kind: "assignee",
      name: "Assignee",
      summary: assigneeNames.join(", "),
      clear: () => onFiltersChange({ ...filters, assignees: undefined }),
      picker: {
        members,
        selected: selectedAssignees,
        onToggle: toggleAssignee,
      },
      ...assigneePicker,
    },
    { kind: "status", name: "Status", ...statusFilter },
    {
      kind: "menu",
      name: "Priority",
      summary: priorityNames.join(", "),
      clear: () => onFiltersChange({ ...filters, priorities: undefined }),
      items: (
        <>
          {TASK_PRIORITIES.map((priority: TaskPriority) => {
            const selected = filters.priorities?.includes(priority) ?? false;
            return (
              <DropdownMenuItem
                key={priority}
                onSelect={(event) => {
                  event.preventDefault();
                  onFiltersChange({
                    ...filters,
                    priorities: toggleInArray(filters.priorities, priority),
                  });
                }}
                selected={selected}
              >
                <TaskPriorityIcon priority={priority} size="sm" withRole={false} />
                <span className="flex-1">{TASK_PRIORITY_LABELS[priority]}</span>
              </DropdownMenuItem>
            );
          })}
        </>
      ),
    },
    {
      kind: "menu",
      name: "Due date",
      summary: activeDueOption?.label,
      clear: () => onFiltersChange({ ...filters, dueDate: undefined }),
      items: (
        <>
          {DUE_DATE_OPTIONS.map((option) => {
            const selected = filters.dueDate === option.value;
            return (
              <DropdownMenuItem
                key={option.value}
                onSelect={() => {
                  onFiltersChange({
                    ...filters,
                    dueDate: selected ? undefined : option.value,
                  });
                }}
                selected={selected}
              >
                <span className="flex-1">{option.label}</span>
              </DropdownMenuItem>
            );
          })}
        </>
      ),
    },
  ];
  if (projects && (projects.length > 0 || projectFilterId !== undefined)) {
    choices.push({
      kind: "menu",
      name: "Project",
      summary: projectName,
      clear: () => onFiltersChange({ ...filters, projectIds: undefined }),
      items: (
        <TaskProjectOptions
          projects={projects}
          projectId={projectFilterId ?? null}
          onChange={(id) => onFiltersChange({ ...filters, projectIds: id ? [id] : undefined })}
          emptyLabel="Any Project"
          keepOpenOnSelect
        />
      ),
    });
  }
  choices.push(
    { kind: "labels", name: "Labels", ...labelFilter },
    {
      kind: "toggle",
      name: "Has sub-tasks",
      on: filters.hasSubTasks ?? false,
      onChange: (on) => onFiltersChange({ ...filters, hasSubTasks: on || undefined }),
    },
  );
  return choices;
}

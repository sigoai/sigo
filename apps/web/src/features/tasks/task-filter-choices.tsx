import {
  assigneeAccountId,
  memberAssignee,
  sameAssignee,
  type TaskAssignee,
} from "@sigo/tasks/contract";
import {
  canBeTaskAssignee,
  TASK_ASSIGNEE_ME,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type TaskListFilters,
  type TaskPriority,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";

import { DropdownMenuItem } from "../../ui/index.ts";
import type { FilterChoice } from "./task-filter-button.tsx";
import { TaskOwnerAvatar, TaskPriorityIcon } from "./task-glyphs.tsx";
import { DUE_DATE_OPTIONS, toggleInArray } from "./task-list-filters.ts";
import { TaskProjectOptions } from "./task-project-picker.tsx";

function matches(a: TaskAssignee | "me", b: TaskAssignee | "me") {
  return a === "me" || b === "me" ? a === b : sameAssignee(a, b);
}

/** The filters picked from a plain menu: Owner, Priority, Due date and Project. */
export function taskFilterChoices({
  filters,
  onFiltersChange,
  members,
  currentAccountId,
  projects,
}: {
  readonly filters: TaskListFilters;
  readonly onFiltersChange: (filters: TaskListFilters) => void;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId: string | null;
  /** Absent in the list of one Project, which cannot be filtered by Project. */
  readonly projects: readonly WorkspaceProject[] | undefined;
}): readonly FilterChoice[] {
  const ownerNames = (filters.assignees ?? []).map((id) =>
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
  const eligibleOwners = members.filter((member) => canBeTaskAssignee(member.role));
  const selectedAssignees = filters.assignees ?? [];
  const toggleOwner = (value: TaskAssignee | "me") => {
    const assignees = selectedAssignees.some((a) => matches(a, value))
      ? selectedAssignees.filter((a) => !matches(a, value))
      : [...selectedAssignees, value];
    onFiltersChange({ ...filters, assignees });
  };

  const choices: FilterChoice[] = [
    {
      name: "Owner",
      summary: ownerNames.join(", "),
      clear: () => onFiltersChange({ ...filters, assignees: undefined }),
      items: (
        <>
          {eligibleOwners.some(({ accountId }) => accountId === currentAccountId) && (
            <DropdownMenuItem
              aria-label="Me"
              onSelect={(event) => {
                event.preventDefault();
                toggleOwner(TASK_ASSIGNEE_ME);
              }}
              selected={filters.assignees?.includes(TASK_ASSIGNEE_ME) ?? false}
            >
              <TaskOwnerAvatar
                name={members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null}
                size="xs"
                withRole={false}
              />
              <span className="flex-1">Me</span>
              <span className="text-label text-fg-subtle">Whoever looks</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              toggleOwner(null);
            }}
            selected={filters.assignees?.includes(null) ?? false}
          >
            <TaskOwnerAvatar name={null} size="xs" withRole={false} />
            <span className="flex-1">Unassigned</span>
          </DropdownMenuItem>
          {eligibleOwners.map((member) => {
            const selected = selectedAssignees.some((a) =>
              matches(a, memberAssignee(member.accountId)),
            );
            return (
              <DropdownMenuItem
                key={member.accountId}
                onSelect={(event) => {
                  event.preventDefault();
                  toggleOwner(memberAssignee(member.accountId));
                }}
                selected={selected}
              >
                <TaskOwnerAvatar name={member.name} size="xs" withRole={false} />
                <span className="flex-1 truncate">
                  {member.name}
                  {member.you ? " (you)" : ""}
                </span>
              </DropdownMenuItem>
            );
          })}
        </>
      ),
    },
    {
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
  return choices;
}

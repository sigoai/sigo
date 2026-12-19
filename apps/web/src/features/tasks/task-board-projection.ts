import {
  DEFAULT_TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  canBeTaskOwner,
  compareTasksByOrdering,
  orderTaskStatusesForBoard,
  resolveTaskStatus,
  type TaskBoardGroup,
  type TaskBoardGrouping,
  type TaskBoardMember,
  type TaskCategoryGroup,
  type TaskLabelRow,
  type TaskOrdering,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useMemo } from "react";

import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { groupTasksByLabel } from "./task-label-grouping.ts";

export interface TaskBoardColumn {
  readonly id: string;
  readonly group: TaskBoardGroup;
  readonly lane?: TaskBoardGroup;
  readonly laneName?: string;
  readonly baseColumnId?: string;
  readonly name: string;
  readonly tasks: readonly TaskRow[];
  readonly status?: TaskStatusRow;
  readonly label?: TaskLabelRow;
  readonly project?: WorkspaceProject;
  readonly note?: string;
}

export interface TaskBoardLane {
  readonly header: TaskBoardColumn;
  readonly cells: readonly TaskBoardColumn[];
  readonly menuCells: readonly TaskBoardColumn[];
}

export interface TaskBoardProjectionRequest {
  readonly groups: readonly TaskCategoryGroup[];
  readonly grouping: TaskBoardGrouping;
  readonly statuses: readonly TaskStatusRow[];
  readonly members?: readonly TaskBoardMember[] | undefined;
  readonly currentAccountId?: string | null | undefined;
  readonly projects?: ReadonlyMap<string, WorkspaceProject> | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly showCompleted?: boolean | undefined;
  readonly showEmptyColumns?: boolean | undefined;
  readonly ordering: TaskOrdering;
}

export function useTaskBoardColumns({
  groups,
  grouping,
  statuses,
  members,
  currentAccountId,
  projects,
  labels,
  showCompleted,
  showEmptyColumns,
  ordering,
}: Omit<TaskBoardProjectionRequest, "grouping"> & { grouping: TaskBoardGrouping | null }) {
  return useMemo(
    () =>
      grouping === null
        ? []
        : projectTaskBoardColumns({
            groups,
            grouping,
            statuses,
            members,
            currentAccountId,
            projects,
            labels,
            showCompleted,
            showEmptyColumns,
            ordering,
          }),
    [
      groups,
      grouping,
      statuses,
      members,
      currentAccountId,
      projects,
      labels,
      showCompleted,
      showEmptyColumns,
      ordering,
    ],
  );
}

export function useExpandedClosedTaskGroups(
  groups: readonly TaskCategoryGroup[],
  closedOverrides: ReadonlyMap<string, boolean>,
  onlyClosed: boolean,
) {
  return useMemo(
    () =>
      new Set(
        groups
          .filter((group) => group.isClosed && (closedOverrides.get(group.statusId) ?? onlyClosed))
          .map((group) => group.statusId),
      ),
    [groups, closedOverrides, onlyClosed],
  );
}

export function taskBoardColumnId(group: TaskBoardGroup): string {
  return group.dimension === "status" && group.value !== null
    ? group.value
    : JSON.stringify([group.dimension, group.value]);
}

export function taskBoardOccurrenceId(taskId: string, column: TaskBoardColumn): string {
  return column.group.dimension.startsWith("label") || column.lane?.dimension.startsWith("label")
    ? JSON.stringify([column.id, taskId])
    : taskId;
}

export function projectTaskBoardLanes(
  columns: readonly TaskBoardColumn[],
  lanes: readonly TaskBoardColumn[],
  menuColumns: readonly TaskBoardColumn[],
): TaskBoardLane[] {
  return lanes.map((lane) => {
    const taskIds = new Set(lane.tasks.map(({ id }) => id));
    const cell = (column: TaskBoardColumn): TaskBoardColumn => ({
      ...column,
      id: JSON.stringify([column.id, lane.id]),
      baseColumnId: column.id,
      lane: lane.group,
      laneName: lane.name,
      tasks: column.tasks.filter(({ id }) => taskIds.has(id)),
    });
    return { header: lane, cells: columns.map(cell), menuCells: menuColumns.map(cell) };
  });
}

export function projectTaskBoardColumns(request: TaskBoardProjectionRequest): TaskBoardColumn[] {
  const {
    grouping,
    groups,
    ordering,
    labels,
    projects,
    members,
    currentAccountId,
    showEmptyColumns = true,
  } = request;
  const statuses = request.statuses.length ? request.statuses : DEFAULT_TASK_STATUSES;
  const all = groups.flatMap(({ tasks }) => tasks);
  const sort = (tasks: readonly TaskRow[]) =>
    tasks.toSorted((a, b) => compareTasksByOrdering(a, b, ordering));
  function column(
    value: string | null,
    name: string,
    tasks: readonly TaskRow[],
    metadata?: Pick<TaskBoardColumn, "status" | "label" | "project" | "note">,
  ): TaskBoardColumn {
    const group = { dimension: grouping, value };
    return { id: taskBoardColumnId(group), group, name, tasks: sort(tasks), ...metadata };
  }
  let columns: TaskBoardColumn[];
  if (grouping === "status") {
    const byId = new Map(statuses.map((status) => [status.id, status]));
    const buckets = new Map<string, TaskRow[]>();
    for (const task of all) {
      const id = resolveTaskStatus(task.statusId, byId)?.id ?? task.statusId;
      const bucket = buckets.get(id) ?? [];
      bucket.push(task);
      buckets.set(id, bucket);
    }
    columns = orderTaskStatusesForBoard(statuses).map((status) =>
      column(status.id, status.name, buckets.get(status.id) ?? [], { status }),
    );
  } else if (grouping === "priority") {
    columns = TASK_PRIORITIES.map((priority) =>
      column(
        priority === "none" ? null : priority,
        TASK_PRIORITY_LABELS[priority],
        all.filter((task) => task.priority === priority),
      ),
    );
  } else if (grouping === "owner") {
    const eligible = (members ?? [])
      .filter(({ role }) => canBeTaskOwner(role))
      .toSorted(
        (a, b) =>
          Number(b.accountId === currentAccountId) - Number(a.accountId === currentAccountId) ||
          a.name.localeCompare(b.name),
      );
    const ids = new Set(eligible.map(({ accountId }) => accountId));
    columns = eligible.map(({ accountId, name }) =>
      column(
        accountId,
        accountId === currentAccountId ? "You" : name,
        all.filter((task) => task.ownerId === accountId),
      ),
    );
    for (const id of new Set(
      all.flatMap(({ ownerId }) => (ownerId !== null && !ids.has(ownerId) ? [ownerId] : [])),
    ))
      columns.push(
        column(
          id,
          members?.find(({ accountId }) => accountId === id)?.name ?? "Former member",
          all.filter((task) => task.ownerId === id),
        ),
      );
    columns.push(
      column(
        null,
        "No owner",
        all.filter((task) => task.ownerId === null),
      ),
    );
  } else if (grouping === "project") {
    columns = [...(projects?.values() ?? [])]
      .filter(({ deletedAt }) => deletedAt === null)
      .map((project) =>
        column(
          project.id,
          project.name,
          all.filter((task) => task.projectId === project.id),
          { project },
        ),
      );
    columns.push(
      column(
        null,
        "No project",
        all.filter((task) => task.projectId === null || !projects?.has(task.projectId)),
      ),
    );
  } else {
    const scope =
      grouping === "label" ? undefined : labels?.groups.get(grouping.slice("label-group:".length));
    columns = groupTasksByLabel(
      groups,
      labels?.vocabulary ?? [],
      labels?.groups ?? new Map(),
      scope,
      request.showCompleted ?? false,
      showEmptyColumns,
      ordering,
    ).map((section) =>
      column(section.label?.id ?? null, section.name, section.tasks, {
        ...(section.label && { label: section.label }),
        ...(section.note && { note: section.note }),
      }),
    );
  }
  return showEmptyColumns ? columns : columns.filter(({ tasks }) => tasks.length > 0);
}

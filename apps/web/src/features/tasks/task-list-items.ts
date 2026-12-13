import type {
  TaskCategoryGroup,
  TaskRow,
  TaskStatusCategory,
  TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

export type VirtualListItem =
  | {
      readonly kind: "open-header";
      readonly group: TaskCategoryGroup;
      readonly status?: TaskStatusRow;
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
    }
  | { readonly kind: "task"; readonly task: TaskRow };

export function flattenGroups(
  groups: readonly TaskCategoryGroup[],
  expandedClosed: ReadonlySet<TaskStatusCategory>,
  statuses?: readonly TaskStatusRow[],
): VirtualListItem[] {
  const items: VirtualListItem[] = [];
  for (const group of groups) {
    if (group.isClosed) {
      const expanded = expandedClosed.has(group.category);
      items.push({ kind: "closed-header", group, expanded });
      if (expanded) {
        for (const task of group.tasks) {
          items.push({ kind: "task", task });
        }
      }
    } else if (statuses) {
      for (const status of statuses) {
        if (status.category !== group.category) continue;
        const matching = group.tasks.filter((task) => task.statusId === status.id);
        if (matching.length === 0) continue;
        items.push({
          kind: "open-header",
          status,
          group: { ...group, label: status.name, tasks: matching, count: matching.length },
        });
        for (const task of matching) items.push({ kind: "task", task });
      }
      const unknown = group.tasks.filter(
        (task) => !statuses.some(({ id }) => id === task.statusId),
      );
      if (unknown.length > 0) {
        items.push({
          kind: "open-header",
          group: { ...group, tasks: unknown, count: unknown.length },
        });
        for (const task of unknown) items.push({ kind: "task", task });
      }
    } else {
      items.push({ kind: "open-header", group });
      for (const task of group.tasks) {
        items.push({ kind: "task", task });
      }
    }
  }
  return items;
}

export function flattenProjects(
  groups: readonly TaskCategoryGroup[],
  projects: ReadonlyMap<string, WorkspaceProject>,
): VirtualListItem[] {
  const grouped = new Map<string | null, TaskRow[]>();
  for (const { tasks } of groups) {
    for (const task of tasks) {
      const id = task.projectId !== null && projects.has(task.projectId) ? task.projectId : null;
      const group = grouped.get(id);
      if (group) group.push(task);
      else grouped.set(id, [task]);
    }
  }
  const items: VirtualListItem[] = [];
  for (const [id, project] of [...projects, [null, undefined]] as const) {
    const tasks = grouped.get(id);
    if (!tasks) continue;
    items.push({ kind: "project-header", project, count: tasks.length });
    for (const task of tasks) items.push({ kind: "task", task });
  }
  return items;
}

export function itemRowHeight(item: VirtualListItem | undefined): number {
  if (!item) return 36;
  if (item.kind === "open-header" || item.kind === "project-header") return 42;
  if (item.kind === "closed-header") return 38;
  return 36;
}

export function buildFallbackVirtualRows(items: readonly VirtualListItem[], limit: number) {
  const rows: { readonly key: number; readonly index: number; readonly start: number }[] = [];
  let offset = 0;
  const count = Math.min(items.length, limit);
  for (let index = 0; index < count; index += 1) {
    rows.push({ key: index, index, start: offset });
    offset += itemRowHeight(items[index]);
  }
  return { rows, totalHeight: offset };
}

export function formatTaskRefForToast(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

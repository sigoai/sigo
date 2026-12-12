import {
  TASK_PRIORITY_LABELS,
  type TaskCategoryGroup,
  type TaskListFilters,
  type TaskListScope,
  type TaskPriority,
  type TaskRow,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useFilteredWorkspaceTasks, useWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "../../ui/index.ts";
import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { ProjectTaskKanban } from "./project-task-kanban.tsx";
import { formatShortDueDate, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskListRow, type ActiveRowPickerKind } from "./task-list-row.tsx";
import {
  hasActiveTaskFilters,
  TaskListToolbar,
  type TaskGrouping,
  type TaskLayout,
} from "./task-list-toolbar.tsx";
import { TaskProjectLabel } from "./task-project-picker.tsx";
import { isEditableShortcutTarget, isTaskComposingKey } from "./task-undo-stack.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Virtualized Workspace Task list matching DeskTaskList (Decisions 0071, 0072, 0073, 0124; SIGO-653).
// Renders category groups (Started -> Unstarted -> Backlog) and folded Completed / Canceled rows,
// My tasks / All tasks switch, 4 filters, keyboard navigation + S/P/A/Shift+D/C/Cmd+Z shortcuts,
// first-load progress bar (zero spinners), empty state, and floating Undo / rejection toast.

type VirtualListItem =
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

const FIRST_LOAD_SKELETON_WIDTHS = [
  "w-3/5",
  "w-1/2",
  "w-2/3",
  "w-2/5",
  "w-7/12",
  "w-5/12",
] as const;

function flattenGroups(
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

function flattenProjects(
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

function itemRowHeight(item: VirtualListItem | undefined): number {
  if (!item) return 36;
  if (item.kind === "open-header" || item.kind === "project-header") return 42;
  if (item.kind === "closed-header") return 38;
  return 36;
}

function buildFallbackVirtualRows(items: readonly VirtualListItem[], limit: number) {
  const rows: { readonly key: number; readonly index: number; readonly start: number }[] = [];
  let offset = 0;
  const count = Math.min(items.length, limit);
  for (let index = 0; index < count; index += 1) {
    rows.push({ key: index, index, start: offset });
    offset += itemRowHeight(items[index]);
  }
  return { rows, totalHeight: offset };
}

function formatTaskRefForToast(task: TaskRow, workspaceKey: string): string {
  if (task.identifier) return task.identifier;
  if (task.number !== null) return `${workspaceKey}-${String(task.number)}`;
  return task.title;
}

export interface TaskListViewProps {
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly fixedProjectId?: string | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
  readonly initialScope?: TaskListScope | undefined;
}

export function TaskListView(props: TaskListViewProps) {
  const { workspace, isHydrating, isFirstLoad, loadProgress } = useWorkspaceTasksSession();

  // While hydrating an existing local IndexedDB replica (typically < 25 ms), render an empty canvas
  // without any skeleton or empty-state flash (Decision 0124).
  if (isHydrating) {
    return <div className="relative flex min-h-0 w-full flex-1 flex-col" />;
  }

  // First-load progress state: shown ONLY on first open of a Workspace on this device with an empty replica.
  // Returned BEFORE subscribing to `useFilteredWorkspaceTasks` so 10,000-Task snapshot streaming never sorts on progress ticks.
  if (isFirstLoad) {
    const loaded = loadProgress?.loaded ?? 0;
    const total = loadProgress?.total ?? 0;
    const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 12;
    const countCopy =
      total > 0
        ? `${loaded.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} Tasks`
        : "Preparing local copy";

    return (
      <section
        aria-label="Getting Tasks ready"
        aria-busy="true"
        className="flex min-h-0 w-full flex-1 flex-col gap-3.5 px-4 pt-4 pb-5"
      >
        <div
          role="progressbar"
          aria-label="Tasks downloaded to this device"
          aria-valuemin={0}
          aria-valuemax={total > 0 ? total : 100}
          aria-valuenow={total > 0 ? loaded : percent}
          className="flex flex-col gap-2 pb-1.5"
        >
          <div className="flex items-baseline gap-2 text-body">
            <span className="font-medium text-fg">
              Getting {workspace.name} ready on this device
            </span>
            <span className="flex-1" />
            <span className="text-label text-fg-subtle tabular-nums">{countCopy}</span>
          </div>
          <span
            aria-hidden="true"
            className="block h-1 overflow-hidden rounded-capsule bg-fill-regular"
          >
            <span
              className="block h-full rounded-capsule bg-accent transition-[width] duration-150"
              style={{ width: `${String(percent)}%` }}
            />
          </span>
        </div>
        {FIRST_LOAD_SKELETON_WIDTHS.map((widthClass) => (
          <div key={widthClass} className="flex items-center gap-2.5">
            <span className="size-3.5 flex-none rounded-capsule bg-fill-regular" />
            <span className="h-2.5 w-11 flex-none rounded-capsule bg-fill-regular" />
            <span className={cn("h-2.5 rounded-capsule bg-fill-regular", widthClass)} />
          </div>
        ))}
      </section>
    );
  }

  return <TaskListLoaded {...props} />;
}

function TaskListLoaded({
  onOpenTask,
  onOpenProject,
  fixedProjectId,
  now: fixedNow,
  initialScope,
}: TaskListViewProps) {
  const {
    workspace,
    session,
    members,
    currentAccountId,
    canMutate,
    workspaceKey,
    toastNotice,
    newTaskOpen,
    openNewTask,
    taskProjectFilterId,
    setTaskProjectFilterId,
    updateTask,
    deleteTask,
    undoLast,
    dismissToast,
  } = useWorkspaceTasksSession();

  const [scope, setScope] = useState<TaskListScope>(canMutate ? (initialScope ?? "all") : "all");
  const [filters, setFilters] = useState<TaskListFilters>({});
  const [grouping, setGrouping] = useState<TaskGrouping>("status");
  const [layout, setLayout] = useState<TaskLayout>("list");
  const { items: projectRows } = useWorkspaceProjects(session);
  const projects = projectRows
    .filter(isActiveProject)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const filterId =
    taskProjectFilterId && projectsById.has(taskProjectFilterId) ? taskProjectFilterId : undefined;
  const projectId = fixedProjectId ?? filterId;
  const projectFilters = filterId && !fixedProjectId ? [filterId] : undefined;
  const isProjectList = fixedProjectId !== undefined;
  const displayFilters = { ...filters, projectIds: projectFilters };

  function changeFilters({ projectIds, ...next }: TaskListFilters) {
    setFilters(next);
    if (!isProjectList) setTaskProjectFilterId(projectIds?.[0]);
  }
  const [expandedClosed, setExpandedClosed] = useState<ReadonlySet<TaskStatusCategory>>(
    () => new Set(),
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activePicker, setActivePicker] = useState<{
    readonly taskId: string;
    readonly kind: ActiveRowPickerKind;
  } | null>(null);

  const effectiveScope: TaskListScope = canMutate && !isProjectList ? scope : "all";
  const allTasksResult = useWorkspaceTasks(session);
  const hasAnyNonDeletedTask = allTasksResult.items.some((task) => task.deletedAt === null);

  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);
  const now = fixedNow ?? clockNow;
  const filtered = useFilteredWorkspaceTasks(session, {
    scope: effectiveScope,
    currentAccountId,
    filters: { ...filters, projectIds: projectId ? [projectId] : undefined },
    now,
  });

  const statusById = new Map<string, TaskStatusRow>();
  for (const status of filtered.statuses) {
    statusById.set(status.id, status);
  }
  const memberNameById = new Map<string, string>();
  for (const member of members) {
    memberNameById.set(member.accountId, member.name);
  }

  const flatItems =
    grouping === "project" && !isProjectList && projects.length > 0
      ? flattenProjects(filtered.groups, projectsById)
      : flattenGroups(
          filtered.groups,
          expandedClosed,
          isProjectList ? filtered.statuses : undefined,
        );
  const visibleTaskIds: string[] = [];
  const visibleTaskIdSet = new Set<string>();
  for (const item of flatItems) {
    if (item.kind === "task") {
      visibleTaskIds.push(item.task.id);
      visibleTaskIdSet.add(item.task.id);
    }
  }

  const activeTaskId =
    selectedTaskId && visibleTaskIdSet.has(selectedTaskId)
      ? selectedTaskId
      : (visibleTaskIds[0] ?? null);

  const openTaskCount = filtered.groups
    .filter((group) => !group.isClosed)
    .reduce((sum, group) => sum + group.count, 0);

  const scrollRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => itemRowHeight(flatItems[index]),
    overscan: 12,
    initialRect: { width: 960, height: 640 },
  });

  function scrollToTask(taskId: string) {
    const flatIndex = flatItems.findIndex(
      (item) => item.kind === "task" && item.task.id === taskId,
    );
    if (flatIndex >= 0) {
      virtualizer.scrollToIndex(flatIndex, { align: "auto" });
    }
  }

  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (isTaskComposingKey(event) || event.defaultPrevented) return;
    if (newTaskOpen) return;
    if (isEditableShortcutTarget(event.target)) return;
    if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]')) {
      return;
    }

    const key = event.key;
    const lower = key.toLowerCase();
    const hasModifier = event.metaKey || event.ctrlKey || event.altKey;

    // `C`: open New Task dialog anywhere in a Workspace (non-Guest).
    if (!hasModifier && !event.shiftKey && lower === "c") {
      if (!canMutate) return;
      event.preventDefault();
      openNewTask(undefined, projectId);
      return;
    }

    if (isProjectList && layout === "kanban" && !(event.metaKey || event.ctrlKey)) return;

    // List navigation (`ArrowDown`/`J`, `ArrowUp`/`K`, `Enter`).
    if (!hasModifier && !event.shiftKey && (key === "ArrowDown" || lower === "j")) {
      if (visibleTaskIds.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleTaskIds.indexOf(activeTaskId) : -1;
      const nextId = visibleTaskIds[Math.min(visibleTaskIds.length - 1, currentIdx + 1)];
      if (nextId) {
        setSelectedTaskId(nextId);
        scrollToTask(nextId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && (key === "ArrowUp" || lower === "k")) {
      if (visibleTaskIds.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleTaskIds.indexOf(activeTaskId) : 0;
      const prevId = visibleTaskIds[Math.max(0, currentIdx - 1)];
      if (prevId) {
        setSelectedTaskId(prevId);
        scrollToTask(prevId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && key === "Enter" && activeTaskId) {
      if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement) {
        return;
      }
      const task = flatItems.find(
        (item): item is Extract<VirtualListItem, { kind: "task" }> =>
          item.kind === "task" && item.task.id === activeTaskId,
      )?.task;
      if (task) {
        event.preventDefault();
        onOpenTask(task);
      }
      return;
    }

    if (!canMutate || !activeTaskId) return;

    // Single-key row property shortcuts (`S`, `P`, `A`, `Shift D`) and Delete (`Meta+Backspace`).
    if (!hasModifier && !event.shiftKey && lower === "s") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "status" });
      return;
    }
    if (!hasModifier && !event.shiftKey && lower === "p") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "priority" });
      return;
    }
    if (!hasModifier && !event.shiftKey && lower === "a") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "owner" });
      return;
    }
    if (!hasModifier && event.shiftKey && lower === "d") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "dueDate" });
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      key === "Backspace"
    ) {
      const task = flatItems.find(
        (item): item is Extract<VirtualListItem, { kind: "task" }> =>
          item.kind === "task" && item.task.id === activeTaskId,
      )?.task;
      if (task) {
        event.preventDefault();
        setActivePicker(null);
        deleteTask(task);
      }
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, []);

  function toggleClosedGroup(category: TaskStatusCategory) {
    setExpandedClosed((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  function handleChangeStatus(task: TaskRow, statusId: string) {
    setActivePicker(null);
    if (task.statusId === statusId) return;
    const statusName = statusById.get(statusId)?.name ?? "Updated";
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { statusId }, `${ref} moved to ${statusName}`);
  }

  function handleChangePriority(task: TaskRow, priority: TaskPriority) {
    setActivePicker(null);
    if (task.priority === priority) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { priority }, `${ref} priority set to ${TASK_PRIORITY_LABELS[priority]}`);
  }

  function handleChangeOwner(task: TaskRow, ownerId: string | null) {
    setActivePicker(null);
    if (task.ownerId === ownerId) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    const ownerName = ownerId ? (memberNameById.get(ownerId) ?? "member") : null;
    updateTask(
      task,
      { ownerId },
      ownerName ? `${ref} assigned to ${ownerName}` : `${ref} unassigned`,
    );
  }

  function handleChangeDueDate(task: TaskRow, dueDate: string | null) {
    setActivePicker(null);
    if (task.dueDate === dueDate) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(
      task,
      { dueDate },
      dueDate ? `${ref} due ${formatShortDueDate(dueDate)}` : `${ref} due date cleared`,
    );
  }

  // Empty Workspace (no non-deleted Tasks at all).
  if (!hasAnyNonDeletedTask && !isProjectList) {
    const emptyHint =
      workspace.memberCount === 1
        ? "Only you can see this Workspace. Capture the work and delegate it to your Bots. Invite people when you want to share it."
        : "Capture the work for this Workspace and assign Task owners to track progress.";

    return (
      <div className="relative flex min-h-0 w-full flex-1 flex-col">
        <section
          aria-label="No Tasks"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" className="size-10 text-fg-subtle">
            <circle
              cx="8"
              cy="8"
              r="6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.6"
              strokeDasharray="1.4 1.1"
            />
          </svg>
          <div className="flex max-w-100 flex-col gap-1.5">
            <h2 className="m-0 text-title-lg font-semibold text-fg">
              No Tasks in {workspace.name} yet
            </h2>
            <p className="m-0 text-body text-fg-muted">{emptyHint}</p>
          </div>
          {canMutate && (
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => openNewTask(undefined, projectId)}
                className="h-8.5 cursor-pointer rounded-capsule border-0 bg-accent px-4 text-body font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                New Task
              </button>
            </div>
          )}
        </section>
        {toastNotice && (
          <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
        )}
      </div>
    );
  }

  const measuredRows = virtualizer.getVirtualItems();
  const fallback =
    measuredRows.length === 0 && flatItems.length > 0
      ? buildFallbackVirtualRows(flatItems, 40)
      : null;
  const virtualRows = fallback ? fallback.rows : measuredRows;
  const totalCanvasHeight = fallback ? fallback.totalHeight : virtualizer.getTotalSize();
  const hasFilters = hasActiveTaskFilters(displayFilters);

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <TaskListToolbar
        scope={effectiveScope}
        onScopeChange={setScope}
        showViewSwitch={canMutate && !isProjectList}
        filters={displayFilters}
        onFiltersChange={changeFilters}
        projects={projects}
        grouping={grouping}
        onGroupingChange={setGrouping}
        projectLayout={isProjectList ? layout : undefined}
        onLayoutChange={setLayout}
        statuses={filtered.statuses}
        members={members}
        openCount={openTaskCount}
      />

      {isProjectList && layout === "kanban" ? (
        <ProjectTaskKanban
          groups={filtered.groups}
          statuses={filtered.statuses}
          canMutate={canMutate}
          onOpenTask={onOpenTask}
          onChangeStatus={handleChangeStatus}
        />
      ) : flatItems.length === 0 ? (
        <section
          aria-label="No matching Tasks"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-16 text-center"
        >
          <p className="m-0 text-body font-medium text-fg">
            {isProjectList && !hasFilters
              ? "No Tasks in this Project yet"
              : effectiveScope === "mine" && !hasFilters
                ? "No Tasks assigned to you yet"
                : "No Tasks match these filters"}
          </p>
          {hasFilters ? (
            <button
              type="button"
              onClick={() => changeFilters({})}
              className="h-7.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label font-medium text-fg hover:bg-fill-strong"
            >
              Clear filters
            </button>
          ) : effectiveScope === "mine" ? (
            <button
              type="button"
              onClick={() => setScope("all")}
              className="h-7.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-label font-medium text-fg hover:bg-fill-strong"
            >
              Show all tasks
            </button>
          ) : null}
        </section>
      ) : (
        <section
          ref={scrollRef}
          aria-label="Task groups"
          className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-6"
        >
          <div className="relative w-full" style={{ height: totalCanvasHeight }}>
            {virtualRows.map((virtualRow) => {
              const item = flatItems[virtualRow.index];
              if (!item) return null;

              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  className="absolute left-0 w-full"
                  style={{ top: virtualRow.start }}
                >
                  {item.kind === "project-header" ? (
                    <h2
                      data-slot="task-project-group"
                      className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
                    >
                      <TaskProjectLabel project={item.project} />
                      <span className="font-normal text-fg-subtle tabular-nums">
                        {String(item.count)}
                      </span>
                    </h2>
                  ) : item.kind === "open-header" ? (
                    <div className="pt-2 pb-0.5 first:pt-0">
                      <h2
                        data-slot="task-group-header"
                        data-category={item.group.category}
                        className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
                      >
                        <TaskStatusGlyph status={item.status} category={item.group.category} />
                        <span>{item.group.label}</span>
                        <span className="font-normal text-fg-subtle tabular-nums">
                          {String(item.group.count)}
                        </span>
                      </h2>
                    </div>
                  ) : item.kind === "closed-header" ? (
                    <div className="pt-1 pb-0.5">
                      <button
                        type="button"
                        data-slot="task-folded-group"
                        data-category={item.group.category}
                        aria-expanded={item.expanded}
                        onClick={() => toggleClosedGroup(item.group.category)}
                        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-3 text-left text-body text-fg-muted outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
                      >
                        <TaskStatusGlyph category={item.group.category} />
                        <span className="font-semibold">{item.group.label}</span>
                        <span className="text-fg-subtle tabular-nums">
                          {String(item.group.count)}
                        </span>
                        {item.expanded ? (
                          <ChevronDown aria-hidden="true" className="size-3 text-fg-subtle" />
                        ) : (
                          <ChevronRight aria-hidden="true" className="size-3 text-fg-subtle" />
                        )}
                      </button>
                    </div>
                  ) : (
                    <TaskListRow
                      task={item.task}
                      workspaceKey={workspaceKey}
                      status={statusById.get(item.task.statusId)}
                      statuses={filtered.statuses}
                      members={members}
                      project={
                        isProjectList || item.task.projectId === null
                          ? undefined
                          : projectsById.get(item.task.projectId)
                      }
                      onOpenProject={onOpenProject}
                      memberNameById={memberNameById}
                      selected={activeTaskId === item.task.id}
                      canMutate={canMutate}
                      activePicker={
                        activePicker?.taskId === item.task.id ? activePicker.kind : null
                      }
                      onActivePickerChange={(kind) =>
                        setActivePicker(kind ? { taskId: item.task.id, kind } : null)
                      }
                      onSelectRow={() => setSelectedTaskId(item.task.id)}
                      onOpenTask={() => onOpenTask(item.task)}
                      onChangeStatus={(statusId) => handleChangeStatus(item.task, statusId)}
                      onChangePriority={(priority) => handleChangePriority(item.task, priority)}
                      onChangeOwner={(ownerId) => handleChangeOwner(item.task, ownerId)}
                      onChangeDueDate={(dueDate) => handleChangeDueDate(item.task, dueDate)}
                      onDeleteTask={() => deleteTask(item.task)}
                      now={now}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!isProjectList && toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}

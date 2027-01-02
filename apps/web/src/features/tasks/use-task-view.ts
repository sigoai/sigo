import {
  ALL_TASKS_VIEW,
  BUILT_IN_TASK_VIEWS,
  UPDATES_TASK_VIEW,
  canMutateTasks,
  sameTaskViewDefinition,
  taskBoardDimension,
  type TaskListFilters,
  type TaskViewDefinition,
  type TaskViewRow,
} from "@sigo/tasks/contract";
import { useWorkspaceTaskViews } from "@sigo/tasks/headless";

import {
  forgetUnsavedTaskView,
  keepUnsavedTaskView,
  rememberTaskView,
  useRememberedTaskViewId,
  useUnsavedTaskView,
  type TaskViewPlace,
} from "./task-display-preferences.ts";
import type { ListPosition } from "./task-list-history.ts";
import { useTaskUpdateList } from "./use-task-update-list.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the page address asks the Task list to show, and how to change it. */
export interface TaskViewLink {
  readonly viewId?: string | undefined;
  readonly position: ListPosition | undefined;
  readonly remember: (view: string) => void;
  /** One label or status picked in Workspace settings or Search, shown on `All tasks`. */
  readonly labelId?: string | undefined;
  readonly statusId?: string | undefined;
  /** Shows a View, or without an id the one opened last, and drops the label or status. */
  readonly open: (viewId: string | undefined) => Promise<void>;
}

export interface TaskViewTab {
  readonly id: string;
  readonly name: string;
  readonly definition: TaskViewDefinition;
  /** The saved View behind the tab; absent for a built-in one. */
  readonly saved?: TaskViewRow | undefined;
  /** How many Tasks and Documents wait to be read there. Only `Updates` counts. */
  readonly newCount?: number | undefined;
}

export type OpenTaskView = ReturnType<typeof useTaskView>;

function linkedFilters(link: TaskViewLink | undefined): TaskListFilters | undefined {
  if (link?.labelId) return { labels: { any: [link.labelId], all: [], none: [] } };
  if (link?.statusId) return { statusIds: [link.statusId] };
  return undefined;
}

/** The View a Task list shows: a tab, plus this person's own unsaved changes to it. */
export function useTaskView(projectId?: string) {
  const { workspace, session, currentAccountId, role, syncStatus, viewLink } =
    useWorkspaceTasksSession();
  const place: TaskViewPlace = {
    accountId: currentAccountId,
    workspaceId: workspace.id,
    projectId,
  };
  const saved = useWorkspaceTaskViews(session);
  const canOwnTasks = canMutateTasks(role);
  const updatesTab = { ...UPDATES_TASK_VIEW, newCount: useTaskUpdateList(session).length };
  const tabs: readonly TaskViewTab[] = [
    // Guests never own a Task, so theirs would always be empty.
    ...BUILT_IN_TASK_VIEWS.filter(({ id }) => id !== "mine" || canOwnTasks).map((view) =>
      view === UPDATES_TASK_VIEW ? updatesTab : view,
    ),
    ...saved.items.map((view) => ({
      id: view.id,
      name: view.name,
      definition: view.definition,
      saved: view,
    })),
  ];
  const link = projectId === undefined ? viewLink : undefined;
  const linked = linkedFilters(link);
  const position = link?.position;
  const remembered = useRememberedTaskViewId(linked || link?.viewId ? undefined : place);
  const requested = linked
    ? ALL_TASKS_VIEW.id
    : (link?.viewId ?? position?.view ?? remembered ?? ALL_TASKS_VIEW.id);
  const found = projectId === undefined ? tabs.find(({ id }) => id === requested) : undefined;
  const open: TaskViewTab = found ?? ALL_TASKS_VIEW;
  const unsaved = useUnsavedTaskView(place, open.id);
  const definition: TaskViewDefinition = linked
    ? { ...ALL_TASKS_VIEW.definition, filters: linked }
    : (unsaved ?? open.definition);

  /** Settles once the page address names the View. */
  async function select(viewId: string): Promise<void> {
    rememberTaskView(place, viewId);
    await link?.open(viewId);
  }

  return {
    tabs,
    open,
    definition,
    changed: !sameTaskViewDefinition(definition, open.definition),
    /** A View that was asked for is not there, and the replica is up to date. */
    missing: projectId === undefined && !found && saved.isReady && syncStatus === "synced",
    select,
    change: (patch: Partial<TaskViewDefinition>): void => {
      const next = { ...definition, ...patch };
      // One property cannot be both the columns and the swimlanes.
      if (next.swimlanes === taskBoardDimension(next.grouping)) next.swimlanes = null;
      keepUnsavedTaskView(place, open.id, next, open.definition);
      if (linked) void select(open.id);
    },
    reset: (): void => {
      forgetUnsavedTaskView(place, open.id);
      if (linked) void select(open.id);
    },
  };
}

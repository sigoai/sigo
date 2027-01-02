import { UPDATES_TASK_VIEW, type TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import { useRem } from "../../ui/hooks/use-rem.ts";
import { TaskListFirstLoad } from "./task-list-first-load.tsx";
import { useTaskListHistory } from "./task-list-history.ts";
import { TaskListLoaded } from "./task-list-loaded.tsx";
import { TaskUpdatesView } from "./task-updates-view.tsx";
import { useTaskView } from "./use-task-view.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Virtualized Workspace Task list matching DeskTaskList (Decisions 0071, 0072, 0073, 0124; SIGO-653).
// Renders category groups (Started -> Unstarted -> Backlog) and folded Completed / Canceled rows,
// View tabs (Decision 0216), filters, keyboard navigation + S/P/A/Shift+D/C/Cmd+Z shortcuts,
// first-load progress bar (zero spinners), empty state, and floating Undo / rejection toast.

export interface TaskListViewProps {
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly fixedProjectId?: string | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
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
    return <TaskListFirstLoad workspaceName={workspace.name} loadProgress={loadProgress} />;
  }

  return <OpenTaskList {...props} />;
}

function OpenTaskList(props: TaskListViewProps) {
  const view = useTaskView(props.fixedProjectId);
  const { viewLink } = useWorkspaceTasksSession();
  const list = props.fixedProjectId ? undefined : viewLink;
  useTaskListHistory(list?.position, view.open.id);
  const onOpenTask = (task: TaskRow, result?: string) => {
    list?.remember(view.open.id, list.findText, result);
    props.onOpenTask(task);
  };
  // Whoever goes to `Updates` and back does not measure the font again.
  useRem();
  return view.open.id === UPDATES_TASK_VIEW.id ? (
    <TaskUpdatesView {...props} onOpenTask={onOpenTask} view={view} />
  ) : (
    <TaskListLoaded {...props} onOpenTask={onOpenTask} view={view} />
  );
}

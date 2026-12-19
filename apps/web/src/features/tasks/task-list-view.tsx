import type { TaskListScope, TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import { TaskListFirstLoad } from "./task-list-first-load.tsx";
import { TaskListLoaded } from "./task-list-loaded.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Virtualized Workspace Task list matching DeskTaskList (Decisions 0071, 0072, 0073, 0124; SIGO-653).
// Renders category groups (Started -> Unstarted -> Backlog) and folded Completed / Canceled rows,
// My tasks / All tasks switch, 4 filters, keyboard navigation + S/P/A/Shift+D/C/Cmd+Z shortcuts,
// first-load progress bar (zero spinners), empty state, and floating Undo / rejection toast.

export interface TaskListViewProps {
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly fixedProjectId?: string | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
  readonly initialScope?: TaskListScope | undefined;
  readonly linkedLabelId?: string | undefined;
  readonly linkedStatusId?: string | undefined;
  readonly onClearLinkedLabel?: (() => void) | undefined;
  readonly onClearLinkedStatus?: (() => void) | undefined;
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

  return <TaskListLoaded {...props} />;
}

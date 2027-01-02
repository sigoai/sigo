import type { SubjectUpdate } from "@sigo/comments/contract";
import type {
  SubTaskProgress,
  TaskBoardPosition,
  TaskCategoryGroup,
  TaskRow,
  TaskStatusRow,
  TaskOrdering,
  TaskBoardGrouping,
  TaskBoardMember,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import type { TaskBoardColumn, TaskBoardLane } from "./task-board-projection.ts";
import type { TaskBoardSelection } from "./task-board-selection.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { MoveTaskToEdge } from "./task-manual-order.ts";
import type { WaitingTasks } from "./task-waiting.tsx";
import type { TaskBoardFind } from "./use-task-board-find.ts";

export interface ProjectTaskKanbanProps {
  readonly groups: readonly TaskCategoryGroup[];
  readonly tasksById: ReadonlyMap<string, TaskRow>;
  readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
  readonly waitingByTask?: WaitingTasks | undefined;
  readonly statuses: readonly TaskStatusRow[];
  /** What this person has not read, by Task. */
  readonly updates?: ReadonlyMap<string, SubjectUpdate> | undefined;
  readonly memberNameById: ReadonlyMap<string, string>;
  readonly canMutate: boolean;
  readonly hasFilters?: boolean;
  readonly onlyClosed?: boolean;
  readonly now: number;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onChangeStatus: (task: TaskRow, statusId: string) => void;
  readonly ordering?: TaskOrdering;
  readonly onSwitchToManual?: () => void;
  readonly onBoardMove?: (positions: readonly TaskBoardPosition[]) => void;
  readonly onMoveToEdge?: MoveTaskToEdge | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly columns?: readonly TaskBoardColumn[] | undefined;
  readonly menuColumns?: readonly TaskBoardColumn[] | undefined;
  readonly lanes?: readonly TaskBoardLane[] | undefined;
  readonly grouping?: TaskBoardGrouping | undefined;
  readonly members?: readonly TaskBoardMember[] | undefined;
  readonly projects?: ReadonlyMap<string, WorkspaceProject> | undefined;
  readonly selection?: TaskBoardSelection | undefined;
  readonly find?: TaskBoardFind | undefined;
}

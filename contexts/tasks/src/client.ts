export {
  TASK_SYNC_COLLECTIONS,
  taskCompletionsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  taskLabelGroupsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  taskViewsCollectionDescriptor,
  taskRelationsCollectionDescriptor,
  taskDeliveriesCollectionDescriptor,
} from "./client/task-collections.ts";
export { discussionOfLinkedTask } from "./client/task-discussion.ts";
export {
  createTaskViewOptimistically,
  deleteTaskViewOptimistically,
  restoreTaskViewOptimistically,
  taskViewNeighborSortKey,
  updateTaskViewOptimistically,
  type TaskViewMutation,
} from "./client/task-view-mutations.ts";
export {
  createTaskOptimistically,
  deleteTaskOptimistically,
  moveTasksOptimistically,
  restoreTaskOptimistically,
  updateTaskOptimistically,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type RestoreTaskOptimisticallyInput,
  type UpdateTaskOptimisticallyHandle,
  type UpdateTaskOptimisticallyInput,
} from "./client/task-mutations.ts";
export {
  createTaskDeliveries,
  type TaskDeliveries,
  type TaskDeliveriesState,
} from "./client/task-deliveries.ts";
export {
  decideTaskDeliveryOptimistically,
  type TaskReviewAnswer,
} from "./client/task-delivery-mutations.ts";
export { endTaskWorkOptimistically } from "./client/task-work-mutations.ts";
export {
  moveManualTaskOrderOptimistically,
  moveTaskBoardOptimistically,
  inverseTaskBoardPositions,
} from "./client/task-manual-order-mutations.ts";
export {
  getDeletedTaskInfo,
  listProjectTaskCompletions,
  listTaskEvents,
  parseDeletedTaskConflict,
  resolveTaskByIdentifier,
  type ResolveTaskByIdentifierOptions,
} from "./client/task-queries.ts";

export {
  searchWorkspaceTasks,
  searchWorkspaceTaskLabels,
  TaskSearchError,
  type SearchWorkspaceTasksOptions,
} from "./task-search-client.ts";

export {
  createTasksOptimistically,
  undoCreatedTasks,
  type CreateTasksOptimisticallyHandle,
  type CreateTasksOptimisticallyInput,
} from "./client/task-create-batch.ts";
export {
  deleteTaskBatch,
  updateTaskBatch,
  type TaskBulkMutationHandle,
} from "./client/task-bulk-mutations.ts";
export { updateTaskBatchLabels } from "./client/task-bulk-label-mutations.ts";
export { selectTaskSubtree } from "./domain/task-subtree.ts";

export {
  closeTaskDescendantsOptimistically,
  undoTaskDispositionOptimistically,
} from "./client/task-disposition-mutations.ts";

export {
  createTaskLabelOptimistically,
  updateTaskLabelOptimistically,
  undoTaskLabelsOptimistically,
  type TaskLabelRestorePreview,
  type CreateTaskLabelOptimisticallyInput,
} from "./client/task-label-mutations.ts";
export {
  mergeTaskLabelOptimistically,
  undoTaskLabelMergeOptimistically,
} from "./client/task-label-merge.ts";
export { editTaskLabelGroupsOptimistically } from "./client/task-label-groups.ts";
export {
  editTaskLabelLifecycleOptimistically,
  restoreTaskLabelOptimistically,
  undoTaskLabelLifecycleOptimistically,
} from "./client/task-label-lifecycle.ts";
export {
  createTaskStatusOptimistically,
  moveTaskStatusOptimistically,
  moveTaskStatusRoleOptimistically,
  undoTaskStatusOptimistically,
  undoTaskStatusRoleMoveOptimistically,
  updateTaskStatusOptimistically,
  type CreateTaskStatusOptimisticallyHandle,
  type CreateTaskStatusOptimisticallyInput,
  type MoveTaskStatusOptimisticallyHandle,
  type MoveTaskStatusRoleOptimisticallyHandle,
  type MoveTaskStatusRoleOptimisticallyInput,
  type UndoTaskStatusOptimisticallyInput,
  type UndoTaskStatusRoleMoveOptimisticallyInput,
  type UpdateTaskStatusOptimisticallyHandle,
  type UpdateTaskStatusOptimisticallyInput,
} from "./client/task-status-mutations.ts";
export {
  deleteTaskStatusOptimistically,
  undoTaskStatusDeleteOptimistically,
  type DeleteTaskStatusOptimisticallyHandle,
  type DeleteTaskStatusOptimisticallyInput,
  type UndoTaskStatusDeleteOptimisticallyInput,
} from "./client/task-status-delete-mutations.ts";

export {
  findTaskStatusByRole,
  resolveTaskStatus,
  taskStatusNameKey,
  taskStatusPieFraction,
  type TaskStatusReference,
} from "./contract.ts";

export {
  changeTaskRelationsOptimistically,
  undoTaskRelationChange,
  type TaskRelationChange,
} from "./client/task-relation-mutations.ts";

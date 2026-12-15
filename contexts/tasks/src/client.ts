export {
  TASK_SYNC_COLLECTIONS,
  taskCompletionsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
} from "./client/task-collections.ts";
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
  getDeletedTaskInfo,
  listProjectTaskCompletions,
  listTaskEvents,
  parseDeletedTaskConflict,
  resolveTaskByIdentifier,
  type ResolveTaskByIdentifierOptions,
} from "./client/task-queries.ts";

export {
  searchWorkspaceTasks,
  TaskSearchError,
  type SearchWorkspaceTasksOptions,
} from "./task-search-client.ts";

export { taskDeletionRows } from "./client/task-subtree.ts";

export {
  createTasksOptimistically,
  undoCreatedTasks,
  type CreateTasksOptimisticallyHandle,
  type CreateTasksOptimisticallyInput,
} from "./client/task-create-batch.ts";

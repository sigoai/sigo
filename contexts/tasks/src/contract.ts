export * from "./domain/assignee.ts";
export * from "./contract/tasks.ts";
export * from "./contract/task-relations.ts";
export * from "./contract/task-work.ts";
export * from "./contract/task-deliveries.ts";
export * from "./domain/task-delivery.ts";
export * from "./domain/task-blockers.ts";
export * from "./domain/task-review.ts";
export type { TaskRelationsEventPayload } from "./domain/task-relation-events.ts";
export * from "./domain/task-relations.ts";
export * from "./domain/task-work.ts";

export * from "./contract/task-status-settings.ts";
export * from "./contract/task-labels.ts";
export * from "./contract/task-label-merge.ts";
export * from "./contract/task-context.ts";
export * from "./contract/deleted-tasks.ts";
export * from "./contract/task-disposition.ts";
export * from "./contract/task-bulk.ts";
export * from "./contract/task-views.ts";
export {
  ALL_TASKS_VIEW,
  BUILT_IN_TASK_VIEWS,
  DEFAULT_TASK_VIEW_DEFINITION,
  UPDATES_TASK_VIEW,
  hasActiveTaskFilters,
  sameTaskViewDefinition,
  taskViewDefinitionSchema,
  type BuiltInTaskView,
  type TaskViewDefinition,
  type TaskViewLayout,
} from "./domain/task-view.ts";
export { TASKS_SYNC_CONTRACT } from "./contract/task-sync-contract.ts";

export {
  TASK_DUE_SOON_DAYS,
  classifyTaskDueDate,
  computeDueDateWindow,
  formatUtcIsoDate,
  isValidIsoDate,
  shouldShowDueDateInRow,
  taskDueDateSchema,
  type TaskDueDateUrgency,
} from "./domain/due-date.ts";
export {
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  UNKNOWN_TASK_EVENT_ACTION,
  collapseTaskTimeline,
  formatUnassignedNote,
  formatTaskEventSummary,
  formatTaskWorkEvent,
  taskEventKindSchema,
  taskEventSchema,
  taskParentEventPayloadSchema,
  taskEventPayloadSchema,
  type TaskEventPayload,
  type TaskAddedSubTask,
  type CollapseTimelineOptions,
  type CollapsedTimelineItem,
  type TaskActivityEntry,
  type TaskEvent,
  type TaskEventKind,
  type TaskParentEventPayload,
} from "./domain/events.ts";
export {
  formatTaskBranchName,
  formatTaskIdentifier,
  parseTaskIdentifier,
  type ParsedTaskIdentifier,
} from "./domain/identifier.ts";
export {
  TASK_RESTORE_WINDOW_DAYS,
  TASK_RESTORE_WINDOW_MS,
  canBeTaskAssignee,
  canMutateTasks,
  canRestoreTask,
  taskRestoreDeadline,
  type CanRestoreTaskInput,
} from "./domain/permissions.ts";
export {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_PRIORITY_WEIGHT,
  compareTaskPriority,
  taskPrioritySchema,
  type TaskPriority,
} from "./domain/priority.ts";
export {
  DEFAULT_TASK_STATUSES,
  TASK_CATEGORY_LABELS,
  TASK_CATEGORY_LIST_ORDER,
  TASK_STATUS_CATEGORIES,
  TASK_STATUS_COLORS,
  TASK_STATUS_DESCRIPTION_LIMIT,
  TASK_STATUS_NAME_LIMIT,
  TASK_STATUS_ROLES,
  TASK_STATUS_ROLE_ALLOWED_TEXT,
  TASK_STATUS_ROLE_CATEGORIES,
  TASK_STATUS_ROLE_LABELS,
  TASK_STATUS_ROLE_ROW_LABELS,
  TASK_STATUS_ROLE_WHY,
  WORKSPACE_TASK_STATUS_LIMIT,
  findTaskStatusByRole,
  isCanonicalTaskStatus,
  isStatusCategoryClosed,
  isStatusCategoryDefaultFolded,
  isStatusCategoryOpen,
  isTaskStatusRoleAllowedInCategory,
  leastUsedTaskStatusColor,
  compareTaskStatusSettingsOrder,
  orderTaskStatusesForBoard,
  orderTaskStatusesForList,
  resolveTaskStatus,
  resolveTaskStatusFilterSet,
  sortTaskStatusRoles,
  taskStatusCategorySchema,
  taskStatusColorSchema,
  taskStatusDescriptionSchema,
  taskStatusNameKey,
  taskStatusNameSchema,
  taskStatusPieFraction,
  taskStatusRoleSchema,
  taskStatusRowSchema,
  type TaskStatusCategory,
  type TaskStatusColor,
  type TaskStatusReference,
  type TaskStatusRole,
  type TaskStatusRow,
  type TaskStatusRow as TaskStatus,
} from "./domain/statuses.ts";
export {
  areTaskStatusCategoriesMergeCompatible,
  canMergeTaskStatus,
  taskStatusDeleteTargets,
} from "./domain/task-status-merge.ts";

export {
  queryTasks,
  type QueryTasksOptions,
  type QueryTasksResult,
  type TaskCategoryGroup,
  type TaskStatusGroup,
  type TaskDueDateFilter,
  type TaskListFilters,
  type TaskSearch,
} from "./domain/query.ts";
export {
  matchTask,
  parseTaskQuery,
  findTaskByNumber,
  prepareTaskSearch,
  type MatchableTask,
  type MatchableTaskLabel,
  type TaskMatch,
  type TaskQuery,
} from "./domain/task-match.ts";
export type { TextRange } from "@sigo/commands";
export { taskStatusFilterFrom, taskStatusFilterIds } from "./domain/task-status-filter.ts";
export { compareTasksByOrdering, type TaskOrdering } from "./domain/task-ordering.ts";

export { taskStatusRowSchema as taskStatusSchema } from "./domain/statuses.ts";

export {
  OPEN_TASK_COMMAND,
  OPEN_TASK_VIEW_COMMAND,
  taskViewPaletteItems,
  taskPaletteItems,
  taskPaletteTitle,
  taskSearchPaletteItems,
  type TaskPaletteSnapshot,
} from "./palette-items.ts";

export {
  SEARCH_TASKS_QUERY,
  TASK_SEARCH_PREFERRED_LIMIT,
  TASK_SEARCH_QUERY_MAX_LENGTH,
  TASK_SEARCH_RESULT_LIMIT,
  TASK_SEARCH_WORKSPACE_LIMIT,
  TASK_SEARCH_WORKSPACE_TIMEOUT_MS,
  TASKS_SEARCH_PATH,
  isTaskSearchQuery,
  parseTaskSearchRequest,
  searchTasksInputSchema,
  searchTasksResultSchema,
  taskSearchHitSchema,
  taskSearchResponseSchema,
  workspaceTaskHitSchema,
  type SearchTasksInput,
  type SearchTasksResult,
  type TaskSearchHit,
  type TaskSearchRequest,
  type TaskSearchResponse,
  type WorkspaceTaskHit,
} from "./task-search.ts";

export * from "./contract/task-manual-order.ts";
export * from "./contract/task-board-move.ts";
export { orderTaskInsertion, taskSiblings, type TaskSibling } from "./contract/task-sort.ts";
export { previewTaskMove } from "./contract/task-move-preview.ts";
export { resolveSubTaskDefaults } from "./domain/sub-task-defaults.ts";
export { selectSubTaskProgress, type SubTaskProgress } from "./domain/sub-task-progress.ts";
export { formatTaskParentRecovery, taskParentRecoveryNotice } from "./domain/task-recovery-copy.ts";

export {
  buildTaskListRows,
  type SubTaskDisplayMode,
  type TaskListPresentationOptions,
  type TaskListPresentationRow,
} from "./domain/task-list-rows.ts";

export {
  indexLiveTaskChildren,
  selectTaskDisposition,
  selectVisibleSubTasks,
} from "./domain/task-subtree.ts";

export {
  areTaskLabelNamesSimilar,
  compareGroupedTaskLabels,
  compareTaskLabels,
  resolveTaskLabel,
  resolveTaskLabels,
  taskLabelNameKey,
  type TaskLabelReference,
} from "./domain/task-labels.ts";

export {
  TASK_WRITE_REASON_LIMIT,
  taskWriteAttributionSchema,
  type TaskWriteAttribution,
} from "./domain/task-write-attribution.ts";
export { mergeTaskLabelActivity, type TaskActivityEvent } from "./domain/task-activity.ts";

export {
  EMPTY_TASK_LABEL_FILTER,
  TASK_LABEL_MATCH_MODES,
  buildTaskLabelIndex,
  countOpenTaskLabels,
  normalizeTaskLabelFilter,
  requiresMissingTaskLabel,
  taskLabelMembership,
  taskLabelFilterOptionKey,
  type TaskLabelFilter,
  type TaskLabelFilterOption,
  type TaskLabelGroupFilterOption,
  type TaskLabelIndex,
  type TaskLabelMatchMode,
} from "./domain/task-label-filter.ts";

export {
  OPEN_LABEL_TASKS_COMMAND,
  SEARCH_TASK_LABELS_QUERY,
  TASK_LABEL_SEARCH_PATH,
  taskLabelPaletteItem,
  taskLabelSearchQuerySchema,
  taskLabelSearchResponseSchema,
  workspaceLabelSearchResultSchema,
  type TaskLabelSearchHit,
} from "./task-label-search.ts";

export * from "./contract/task-label-groups.ts";
export {
  planTaskLabelDiff,
  planTaskLabelEdits,
  type TaskLabelDiff,
} from "./domain/task-label-diff.ts";
export * from "./contract/task-label-lifecycle.ts";

export {
  suggestTaskLabelIds,
  type TaskLabelSuggestionContext,
} from "./domain/task-label-suggestions.ts";

export { diffTaskLabelAssignments } from "./domain/task-label-diff.ts";

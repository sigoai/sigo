import type { WorkspaceSyncContractPart } from "@sigo/workspaces/contract";
import { z } from "zod";

import { taskStatusRowSchema } from "../domain/statuses.ts";
import { taskWriteAttributionSchema } from "../domain/task-write-attribution.ts";
import {
  MOVE_TASK_BOARD_MUTATION,
  taskBoardMoveInputSchema,
  taskBoardMoveResultSchema,
} from "./task-board-move.ts";
import {
  DELETE_MANY_TASKS_MUTATION,
  UNDO_TASK_BULK_MUTATION,
  taskBulkDeleteInputSchema,
  taskBulkDeleteResultSchema,
  taskBulkUpdateResultSchema,
  undoTaskBulkInputSchema,
} from "./task-bulk.ts";
import {
  SET_TASK_COMMENT_REACTION_MUTATION,
  TASK_COMMENT_REACTIONS_COLLECTION,
  setTaskCommentReactionInputSchema,
  taskCommentReactionSchema,
} from "./task-comment-reactions.ts";
import {
  DELETE_TASK_COMMENT_MUTATION,
  EDIT_TASK_COMMENT_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  RESTORE_TASK_COMMENT_MUTATION,
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
  changeTaskCommentResultSchema,
  deleteTaskCommentResultSchema,
  editTaskCommentInputSchema,
  postTaskCommentInputSchema,
  postTaskCommentResultSchema,
  taskCommentIdInputSchema,
  setTaskCommentThreadResolutionInputSchema,
  setTaskCommentThreadResolutionResultSchema,
  taskCommentSchema,
  taskCommentThreadSchema,
} from "./task-comments.ts";
import {
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  taskBatchUpdateResultSchema,
  undoTaskDispositionInputSchema,
  updateManyTasksInputSchema,
} from "./task-disposition.ts";
import {
  SET_TASK_FOLLOWING_MUTATION,
  TASK_FOLLOWERS_COLLECTION,
  setTaskFollowingInputSchema,
  setTaskFollowingResultSchema,
  taskFollowerSchema,
} from "./task-followers.ts";
import {
  EDIT_TASK_LABEL_GROUPS_MUTATION,
  TASK_LABEL_GROUPS_COLLECTION,
  editTaskLabelGroupsInputSchema,
  editTaskLabelGroupsResultSchema,
  taskLabelGroupRowSchema,
} from "./task-label-groups.ts";
import {
  ARCHIVE_TASK_LABEL_MUTATION,
  DELETE_TASK_LABEL_MUTATION,
  RESTORE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
  restoreTaskLabelInputSchema,
  taskLabelLifecycleInputSchema,
  taskLabelLifecycleResultSchema,
  undoTaskLabelLifecycleInputSchema,
} from "./task-label-lifecycle.ts";
import {
  MERGE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_MERGE_MUTATION,
  mergeTaskLabelInputSchema,
  mergeTaskLabelResultSchema,
  undoTaskLabelMergeInputSchema,
} from "./task-label-merge.ts";
import {
  CREATE_TASK_LABEL_MUTATION,
  TASK_LABELS_COLLECTION,
  UNDO_TASK_LABELS_MUTATION,
  UPDATE_TASK_LABEL_MUTATION,
  createTaskLabelInputSchema,
  createTaskLabelResultSchema,
  taskLabelRowSchema,
  undoTaskLabelsInputSchema,
  updateTaskLabelInputSchema,
} from "./task-labels.ts";
import { MANUAL_ORDER_TASKS_MUTATION, manualTaskOrderInputSchema } from "./task-manual-order.ts";
import {
  CREATE_TASK_STATUS_MUTATION,
  DELETE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_ROLE_MUTATION,
  UNDO_TASK_STATUS_DELETE_MUTATION,
  UNDO_TASK_STATUS_MUTATION,
  UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
  UPDATE_TASK_STATUS_MUTATION,
  createTaskStatusInputSchema,
  createTaskStatusResultSchema,
  deleteTaskStatusInputSchema,
  deleteTaskStatusResultSchema,
  moveTaskStatusInputSchema,
  moveTaskStatusResultSchema,
  moveTaskStatusRoleInputSchema,
  taskStatusRoleChangeResultSchema,
  undoTaskStatusDeleteInputSchema,
  undoTaskStatusDeleteResultSchema,
  undoTaskStatusInputSchema,
  undoTaskStatusResultSchema,
  undoTaskStatusRoleMoveInputSchema,
  updateTaskStatusInputSchema,
  updateTaskStatusResultSchema,
} from "./task-status-settings.ts";
import {
  MARK_TASK_UPDATES_READ_MUTATION,
  TASK_UPDATES_COLLECTION,
  UNDO_MARK_TASK_UPDATES_READ_MUTATION,
  markTaskUpdatesReadInputSchema,
  taskUpdateSchema,
  undoMarkTaskUpdatesReadInputSchema,
} from "./task-updates.ts";
import {
  CREATE_TASK_VIEW_MUTATION,
  DELETE_TASK_VIEW_MUTATION,
  RESTORE_TASK_VIEW_MUTATION,
  TASK_VIEWS_COLLECTION,
  UPDATE_TASK_VIEW_MUTATION,
  createTaskViewInputSchema,
  taskViewIdInputSchema,
  taskViewRowSchema,
  updateTaskViewInputSchema,
} from "./task-views.ts";
import {
  START_TASK_WORK_MUTATION,
  END_TASK_WORK_MUTATION,
  startTaskWorkInputSchema,
  endTaskWorkInputSchema,
  taskWorkResultSchema,
} from "./task-work.ts";
import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  createManyTasksInputSchema,
  createManyTasksResultSchema,
  createTaskInputSchema,
  createTaskResultSchema,
  deleteTaskInputSchema,
  deleteTaskResultSchema,
  moveTaskInputSchema,
  moveTaskResultSchema,
  restoreTaskInputSchema,
  restoreTaskResultSchema,
  taskCompletionSchema,
  taskRowSchema,
  undoCreatedTasksResultSchema,
  updateTaskInputSchema,
  updateTaskResultSchema,
} from "./tasks.ts";

/** Task edits accept the CLI's optional write attribution beside their own input. */
const attribution = taskWriteAttributionSchema;
const taskViewLifecycle = { input: taskViewIdInputSchema, attribution, result: z.null() };

/** Task rows and mutations in the Workspace sync contract. */
export const TASKS_SYNC_CONTRACT: WorkspaceSyncContractPart = {
  collections: {
    [TASKS_COLLECTION]: taskRowSchema,
    [TASK_STATUSES_COLLECTION]: taskStatusRowSchema,
    [TASK_COMPLETIONS_COLLECTION]: taskCompletionSchema,
    [TASK_COMMENT_THREADS_COLLECTION]: taskCommentThreadSchema,
    [TASK_COMMENTS_COLLECTION]: taskCommentSchema,
    [TASK_COMMENT_REACTIONS_COLLECTION]: taskCommentReactionSchema,
    [TASK_FOLLOWERS_COLLECTION]: taskFollowerSchema,
    [TASK_UPDATES_COLLECTION]: taskUpdateSchema,
    [TASK_LABELS_COLLECTION]: taskLabelRowSchema,
    [TASK_LABEL_GROUPS_COLLECTION]: taskLabelGroupRowSchema,
    [TASK_VIEWS_COLLECTION]: taskViewRowSchema,
  },
  mutations: {
    [START_TASK_WORK_MUTATION]: { input: startTaskWorkInputSchema, result: taskWorkResultSchema },
    [END_TASK_WORK_MUTATION]: { input: endTaskWorkInputSchema, result: taskWorkResultSchema },
    [CREATE_TASK_MUTATION]: {
      input: createTaskInputSchema,
      attribution,
      result: createTaskResultSchema,
    },
    [CREATE_MANY_TASKS_MUTATION]: {
      input: createManyTasksInputSchema,
      attribution,
      result: z.union([createManyTasksResultSchema, undoCreatedTasksResultSchema]),
    },
    [UPDATE_TASK_MUTATION]: {
      input: updateTaskInputSchema,
      attribution,
      result: updateTaskResultSchema,
    },
    [UPDATE_MANY_TASKS_MUTATION]: {
      input: updateManyTasksInputSchema,
      attribution,
      result: z.union([taskBulkUpdateResultSchema, taskBatchUpdateResultSchema]),
    },
    [UNDO_TASK_DISPOSITION_MUTATION]: {
      input: undoTaskDispositionInputSchema,
      attribution,
      result: taskBatchUpdateResultSchema,
    },
    [DELETE_MANY_TASKS_MUTATION]: {
      input: taskBulkDeleteInputSchema,
      attribution,
      result: taskBulkDeleteResultSchema,
    },
    [UNDO_TASK_BULK_MUTATION]: {
      input: undoTaskBulkInputSchema,
      attribution,
      result: taskBatchUpdateResultSchema,
    },
    [MOVE_TASK_MUTATION]: { input: moveTaskInputSchema, attribution, result: moveTaskResultSchema },
    [MANUAL_ORDER_TASKS_MUTATION]: {
      input: manualTaskOrderInputSchema,
      attribution,
      result: taskBoardMoveResultSchema,
    },
    [MOVE_TASK_BOARD_MUTATION]: {
      input: taskBoardMoveInputSchema,
      attribution,
      result: taskBoardMoveResultSchema,
    },
    [DELETE_TASK_MUTATION]: {
      input: deleteTaskInputSchema,
      attribution,
      result: deleteTaskResultSchema,
    },
    [RESTORE_TASK_MUTATION]: {
      input: restoreTaskInputSchema,
      attribution,
      result: restoreTaskResultSchema,
    },
    [POST_TASK_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: postTaskCommentInputSchema,
      attribution,
      result: postTaskCommentResultSchema,
    },
    [EDIT_TASK_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: editTaskCommentInputSchema,
      attribution,
      result: changeTaskCommentResultSchema,
    },
    [DELETE_TASK_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: taskCommentIdInputSchema,
      attribution,
      result: deleteTaskCommentResultSchema,
    },
    [RESTORE_TASK_COMMENT_MUTATION]: {
      minimumRole: "guest",
      input: taskCommentIdInputSchema,
      attribution,
      result: changeTaskCommentResultSchema,
    },
    [SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION]: {
      minimumRole: "guest",
      input: setTaskCommentThreadResolutionInputSchema,
      attribution,
      result: setTaskCommentThreadResolutionResultSchema,
    },
    [SET_TASK_COMMENT_REACTION_MUTATION]: {
      minimumRole: "guest",
      input: setTaskCommentReactionInputSchema,
      attribution,
      result: z.null(),
    },
    [SET_TASK_FOLLOWING_MUTATION]: {
      minimumRole: "guest",
      input: setTaskFollowingInputSchema,
      attribution,
      result: setTaskFollowingResultSchema,
    },
    [MARK_TASK_UPDATES_READ_MUTATION]: {
      minimumRole: "guest",
      input: markTaskUpdatesReadInputSchema,
      attribution,
      result: z.null(),
    },
    [UNDO_MARK_TASK_UPDATES_READ_MUTATION]: {
      minimumRole: "guest",
      input: undoMarkTaskUpdatesReadInputSchema,
      attribution,
      result: z.null(),
    },
    [CREATE_TASK_LABEL_MUTATION]: {
      input: createTaskLabelInputSchema,
      attribution,
      result: createTaskLabelResultSchema,
    },
    [UPDATE_TASK_LABEL_MUTATION]: {
      input: updateTaskLabelInputSchema,
      attribution,
      result: taskLabelRowSchema,
    },
    [UNDO_TASK_LABELS_MUTATION]: {
      input: undoTaskLabelsInputSchema,
      attribution,
      result: z.object({ tasks: z.array(taskRowSchema) }),
    },
    [MERGE_TASK_LABEL_MUTATION]: {
      input: mergeTaskLabelInputSchema,
      attribution,
      result: mergeTaskLabelResultSchema,
    },
    [UNDO_TASK_LABEL_MERGE_MUTATION]: {
      input: undoTaskLabelMergeInputSchema,
      attribution,
      result: z.null(),
    },
    [ARCHIVE_TASK_LABEL_MUTATION]: {
      input: taskLabelLifecycleInputSchema,
      attribution,
      result: taskLabelLifecycleResultSchema,
    },
    [DELETE_TASK_LABEL_MUTATION]: {
      input: taskLabelLifecycleInputSchema,
      attribution,
      result: taskLabelLifecycleResultSchema,
    },
    [RESTORE_TASK_LABEL_MUTATION]: {
      input: restoreTaskLabelInputSchema,
      attribution,
      result: taskLabelLifecycleResultSchema,
    },
    [UNDO_TASK_LABEL_LIFECYCLE_MUTATION]: {
      input: undoTaskLabelLifecycleInputSchema,
      attribution,
      result: taskLabelLifecycleResultSchema,
    },
    [EDIT_TASK_LABEL_GROUPS_MUTATION]: {
      input: editTaskLabelGroupsInputSchema,
      attribution,
      result: editTaskLabelGroupsResultSchema,
    },
    [CREATE_TASK_STATUS_MUTATION]: {
      input: createTaskStatusInputSchema,
      attribution,
      result: createTaskStatusResultSchema,
    },
    [UPDATE_TASK_STATUS_MUTATION]: {
      input: updateTaskStatusInputSchema,
      attribution,
      result: updateTaskStatusResultSchema,
    },
    [MOVE_TASK_STATUS_MUTATION]: {
      input: moveTaskStatusInputSchema,
      attribution,
      result: moveTaskStatusResultSchema,
    },
    [UNDO_TASK_STATUS_MUTATION]: {
      input: undoTaskStatusInputSchema,
      attribution,
      result: undoTaskStatusResultSchema,
    },
    [MOVE_TASK_STATUS_ROLE_MUTATION]: {
      input: moveTaskStatusRoleInputSchema,
      attribution,
      result: taskStatusRoleChangeResultSchema,
    },
    [UNDO_TASK_STATUS_ROLE_MOVE_MUTATION]: {
      input: undoTaskStatusRoleMoveInputSchema,
      attribution,
      result: taskStatusRoleChangeResultSchema,
    },
    [DELETE_TASK_STATUS_MUTATION]: {
      input: deleteTaskStatusInputSchema,
      attribution,
      result: deleteTaskStatusResultSchema,
    },
    [UNDO_TASK_STATUS_DELETE_MUTATION]: {
      input: undoTaskStatusDeleteInputSchema,
      attribution,
      result: undoTaskStatusDeleteResultSchema,
    },
    [CREATE_TASK_VIEW_MUTATION]: { ...taskViewLifecycle, input: createTaskViewInputSchema },
    [UPDATE_TASK_VIEW_MUTATION]: {
      input: updateTaskViewInputSchema,
      attribution,
      result: z.null(),
    },
    [DELETE_TASK_VIEW_MUTATION]: taskViewLifecycle,
    [RESTORE_TASK_VIEW_MUTATION]: taskViewLifecycle,
  },
};

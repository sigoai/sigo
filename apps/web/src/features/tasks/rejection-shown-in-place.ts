import {
  ARCHIVE_TASK_LABEL_MUTATION,
  CREATE_TASK_LABEL_MUTATION,
  DELETE_TASK_LABEL_MUTATION,
  MERGE_TASK_LABEL_MUTATION,
  RESTORE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
  UNDO_TASK_LABEL_MERGE_MUTATION,
  UPDATE_TASK_LABEL_MUTATION,
  DECIDE_TASK_DELIVERY_MUTATION,
  createTaskLabelInputSchema,
  restoreTaskLabelInputSchema,
} from "@sigo/tasks/contract";
import {
  isOutdatedWorkspaceChange,
  type WorkspaceMutationRejection,
} from "@sigo/workspaces/client";

import { refusedTaskComment, TASK_COMMENT_TEXT_MUTATIONS } from "./refused-task-comments.ts";

const LABEL_SETTINGS_MUTATIONS: ReadonlySet<string> = new Set([
  UPDATE_TASK_LABEL_MUTATION,
  MERGE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_MERGE_MUTATION,
  ARCHIVE_TASK_LABEL_MUTATION,
  DELETE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
]);

/** Another place says that the change was refused, and says more, so the general notice does not. */
export function isShownInPlace(rejection: WorkspaceMutationRejection): boolean {
  const { type, payload } = rejection;
  // `useOutdatedChangeRecovery` says it, and offers what was in the change.
  if (isOutdatedWorkspaceChange(rejection)) return true;
  // `Accept` has no field that its text could go back to.
  if (type === DECIDE_TASK_DELIVERY_MUTATION) return refusedTaskComment(rejection) !== null;
  if (TASK_COMMENT_TEXT_MUTATIONS.has(type) || LABEL_SETTINGS_MUTATIONS.has(type)) return true;
  if (type === RESTORE_TASK_LABEL_MUTATION) {
    const restore = restoreTaskLabelInputSchema.safeParse(payload);
    return restore.success && !restore.data.taskId;
  }
  if (type === CREATE_TASK_LABEL_MUTATION) {
    const create = createTaskLabelInputSchema.safeParse(payload);
    return create.success && Boolean(create.data.color) && !create.data.taskId;
  }
  return false;
}

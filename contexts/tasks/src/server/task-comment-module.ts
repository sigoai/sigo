import { commentHandlers, readCommentCollections } from "@sigo/comments/server";
import type { WorkspaceMutationHandler, WorkspaceSnapshotReader } from "@sigo/workspaces/server";

import { taskCommentSubjects } from "./task-comment-subject.ts";
import { taskWriteVia } from "./task-write-attribution.ts";
export const TASK_COMMENT_MUTATIONS: Readonly<Record<string, WorkspaceMutationHandler>> =
  commentHandlers(taskCommentSubjects, taskWriteVia);
export const readTaskCommentCollections: WorkspaceSnapshotReader = readCommentCollections;

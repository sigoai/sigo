import {
  type DocumentComments,
  commentHandlers,
  readCommentCollections,
} from "@sigo/comments/server";
import {
  WorkspaceStoreError,
  type WorkspaceMutationHandler,
  type WorkspaceSnapshotReader,
} from "@sigo/workspaces/server";

import { taskCommentSubjects } from "./task-comment-subject.ts";
import { taskWriteVia } from "./task-write-attribution.ts";

export function commentMutationsForSubjects(
  documents?: DocumentComments,
): Readonly<Record<string, WorkspaceMutationHandler>> {
  return commentHandlers(
    {
      ...taskCommentSubjects,
      requireLive(ctx, subject) {
        if (subject.kind === "task") return taskCommentSubjects.requireLive(ctx, subject);
        if (!documents) throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
        return documents.requireLive(ctx, subject.id);
      },
      started(ctx, subject, id, anchor) {
        if (subject.kind === "task") return taskCommentSubjects.started(ctx, subject, id);
        if (!documents || !anchor)
          throw new WorkspaceStoreError(
            "INVALID_MUTATION",
            "Select text or a block in this Document.",
          );
        documents.started(ctx, subject.id, id, anchor);
      },
    },
    taskWriteVia,
  );
}
export const readTaskCommentCollections: WorkspaceSnapshotReader = readCommentCollections;

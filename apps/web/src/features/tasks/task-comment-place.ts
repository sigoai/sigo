import {
  commentThreadsCollectionDescriptor,
  commentsCollectionDescriptor,
} from "@sigo/comments/client";
import type { CommentSubject } from "@sigo/comments/contract";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import { readDraftTarget } from "./task-comment-drafts.ts";

/** A closed partition still identifies the subject of a reply or edit. */
export async function subjectOfCommentTarget(
  session: WorkspaceSyncSession,
  target: string,
): Promise<CommentSubject | null> {
  const { kind, id } = readDraftTarget(target);
  if (kind === "task" || kind === "review") return { kind: "task", id };
  if (kind === "document") return null;
  const partition =
    kind === "thread"
      ? await session.findPartition(commentThreadsCollectionDescriptor, id)
      : await session.findPartition(commentsCollectionDescriptor, id);
  if (!partition) return null;
  if (session.getCollection(tasksCollectionDescriptor).get(partition))
    return { kind: "task", id: partition };
  if (session.getCollection(documentsCollectionDescriptor).get(partition))
    return { kind: "document", id: partition };
  return null;
}

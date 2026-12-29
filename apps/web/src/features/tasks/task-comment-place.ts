import {
  commentThreadsCollectionDescriptor,
  commentsCollectionDescriptor,
} from "@sigo/comments/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import { readDraftTarget } from "./task-comment-drafts.ts";

/** The Task of a field, as far as this device knows its thread or comment. The Task may be closed. */
export async function taskOfCommentTarget(
  session: Pick<WorkspaceSyncSession, "findPartition">,
  target: string,
): Promise<string | undefined> {
  const { kind, id } = readDraftTarget(target);
  switch (kind) {
    case "document":
      return undefined;
    case "task":
      return id;
    case "thread":
      return session.findPartition(commentThreadsCollectionDescriptor, id);
    case "comment":
      return session.findPartition(commentsCollectionDescriptor, id);
  }
}

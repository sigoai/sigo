import {
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

/** The Task of a field, as far as this device knows its thread or comment. */
export function taskOfCommentTarget(
  session: Pick<WorkspaceSyncSession, "getCollection">,
  target: string,
): string | undefined {
  const separator = target.indexOf(":");
  const id = target.slice(separator + 1);
  const threads = session.getCollection(taskCommentThreadsCollectionDescriptor);
  switch (target.slice(0, separator)) {
    case "task":
      return id;
    case "thread":
      return threads.get(id)?.taskId;
    default: {
      const comment = session.getCollection(taskCommentsCollectionDescriptor).get(id);
      return comment && threads.get(comment.threadId)?.taskId;
    }
  }
}

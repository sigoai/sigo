import {
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

/** The Task of a field, as far as this device knows its thread or comment. The Task may be closed. */
export async function taskOfCommentTarget(
  session: Pick<WorkspaceSyncSession, "findPartition">,
  target: string,
): Promise<string | undefined> {
  const separator = target.indexOf(":");
  const id = target.slice(separator + 1);
  switch (target.slice(0, separator)) {
    case "task":
      return id;
    case "thread":
      return session.findPartition(taskCommentThreadsCollectionDescriptor, id);
    default:
      return session.findPartition(taskCommentsCollectionDescriptor, id);
  }
}

import type { SubjectUpdate } from "@sigo/comments/contract";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskRow } from "@sigo/tasks/contract";
import { useTaskUpdates, useWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { useMemo } from "react";

export interface TaskWithUpdate {
  readonly task: TaskRow;
  readonly update: SubjectUpdate;
}

/** The Tasks with something new, who mentions the person first, then the newest first. */
export function useTaskUpdateList(session: WorkspaceSyncSession): readonly TaskWithUpdate[] {
  const updates = useTaskUpdates(session);
  // A Task that was deleted here a moment ago still has its update.
  const { items: tasks } = useWorkspaceTasks(session);
  // The rows are read through the collection, so the compiler would not see that they depend on `tasks`.
  return useMemo(() => {
    const collection = session.getCollection(tasksCollectionDescriptor);
    const listed: TaskWithUpdate[] = [];
    if (tasks.length === 0) return listed;
    for (const update of updates.values()) {
      const task = collection.get(update.subject.id);
      if (task && task.deletedAt === null) listed.push({ task, update });
    }
    return listed.sort(
      ({ update: a }, { update: b }) =>
        Number(a.mentionedAt === null) - Number(b.mentionedAt === null) ||
        b.at - a.at ||
        b.through - a.through,
    );
  }, [session, updates, tasks]);
}

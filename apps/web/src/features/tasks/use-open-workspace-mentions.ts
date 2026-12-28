import { useStore } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import { useTaskUpdates } from "@sigo/tasks/headless";
import { isWorkspaceSyncCollectionReady } from "@sigo/workspaces/client";
import type { WorkspaceInboxMention } from "@sigo/workspaces/contract";

import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

/**
 * Who waits for the person in the open Workspace, the longest wait first, one for each Task. Undefined until
 * the replica knows. It is right at once, also offline, while the account Inbox hears of it later.
 */
export function useOpenWorkspaceMentions({
  session,
  workspace: { id, name, color },
  members,
}: Pick<WorkspaceTasksContextValue, "session" | "workspace" | "members">):
  | readonly WorkspaceInboxMention[]
  | undefined {
  const updates = useTaskUpdates(session);
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const waiting = [...updates.values()].filter(({ mentionedAt }) => mentionedAt !== null);
  const taskOf = (taskId: string) => {
    const task = tasks.get(taskId);
    // One that was deleted here a moment ago still has its update.
    return task && task.deletedAt === null ? task : undefined;
  };
  // Only what a card says of these Tasks, so that a change of any other draws nothing.
  useStore(tasks, () =>
    JSON.stringify(
      waiting.map(({ id: taskId }) => [taskOf(taskId)?.identifier, taskOf(taskId)?.title]),
    ),
  );
  if (!isWorkspaceSyncCollectionReady(tasks)) return undefined;
  return waiting
    .flatMap(({ id: taskId, mentionedAt, news, at }) => {
      const task = taskOf(taskId);
      if (!task || mentionedAt === null || news.kind !== "comment") return [];
      const { actorId, via, commentId, excerpt } = news;
      const member = members.find(({ accountId }) => accountId === actorId);
      return [
        {
          workspace: { id, name, color },
          taskKey: task.identifier ?? task.id,
          taskTitle: task.title,
          commentId,
          actorName: member?.name ?? news.actorName,
          via,
          excerpt,
          at,
          since: mentionedAt,
        },
      ];
    })
    .sort((a, b) => a.since - b.since);
}

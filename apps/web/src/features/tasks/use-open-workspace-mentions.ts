import { useShallow, useStore } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import { useTaskUpdates } from "@sigo/tasks/headless";
import type { WorkspaceInboxMention } from "@sigo/workspaces/contract";
import { useState } from "react";

import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

/**
 * Who waits for the person in the open Workspace, the longest wait first, one for each Task. It hears of a
 * change before the account Inbox does. `isCurrent` is false while the replica has not caught up with the
 * Service: somebody may wait then who is not in it. Without a connection it is current once it was.
 */
export function useOpenWorkspaceMentions({
  session,
  workspace: { id, name, color },
  members,
  syncStatus,
  isOffline,
}: Pick<
  WorkspaceTasksContextValue,
  "session" | "workspace" | "members" | "syncStatus" | "isOffline"
>): { readonly waiting: readonly WorkspaceInboxMention[]; readonly isCurrent: boolean } {
  const isSynced = syncStatus === "synced";
  const [syncedSession, setSyncedSession] = useState<typeof session>();
  if (isSynced && syncedSession !== session) setSyncedSession(session);
  const updates = useTaskUpdates(session);
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const mentions = [...updates.values()].filter(({ mentionedAt }) => mentionedAt !== null);
  // The rows are read here and nowhere else: they can come after the updates, and a change of any other
  // Task draws nothing.
  const rows = useStore(
    tasks,
    useShallow(() => mentions.map(({ subject }) => tasks.get(subject.id))),
  );
  const waiting = mentions
    .flatMap(({ mentionedAt, news, at }, index) => {
      const task = rows[index];
      // One that was deleted here a moment ago still has its update.
      if (!task || task.deletedAt !== null) return [];
      if (mentionedAt === null || news.kind !== "comment") return [];
      const { actorId, via, commentId, excerpt } = news;
      const member = members.find(({ accountId }) => accountId === actorId);
      return [
        {
          workspace: { id, name, color },
          subject: {
            kind: "task" as const,
            id: task.id,
            key: task.identifier ?? task.id,
            title: task.title,
          },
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
  return { waiting, isCurrent: isSynced || (isOffline && syncedSession === session) };
}

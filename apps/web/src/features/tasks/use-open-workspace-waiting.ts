import { subjectUpdatesCollectionDescriptor } from "@sigo/comments/client";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { useShallow, useStore } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { WorkspaceInboxWaitingItem } from "@sigo/workspaces/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { useState } from "react";

import { displayDocumentTitle } from "../documents/document-tree-model.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

/**
 * Who waits for the person in the open Workspace, the longest wait first, one for each subject. It hears of a
 * change before the account Inbox does. `isCurrent` is false while the replica has not caught up with the
 * Service: somebody may wait then who is not in it. Without a connection it is current once it was.
 */
export function useOpenWorkspaceWaiting({
  session,
  workspace: { id, name, color },
  members,
  syncStatus,
  isOffline,
}: Pick<
  WorkspaceTasksContextValue,
  "session" | "workspace" | "members" | "syncStatus" | "isOffline"
>): { readonly waiting: readonly WorkspaceInboxWaitingItem[]; readonly isCurrent: boolean } {
  const isSynced = syncStatus === "synced";
  const [syncedSession, setSyncedSession] = useState<typeof session>();
  if (isSynced && syncedSession !== session) setSyncedSession(session);
  const { items: updates } = useWorkspaceSyncCollection(
    session,
    subjectUpdatesCollectionDescriptor,
  );
  const documents = session.getCollection(documentsCollectionDescriptor);
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const pending = updates.filter(({ waiting }) => waiting !== null);
  // The rows are read here and nowhere else: they can come after the updates, and a change of any other
  // Task draws nothing.
  const rows = useStore(
    tasks,
    useShallow(() =>
      pending.map(({ subject }) => (subject.kind === "task" ? tasks.get(subject.id) : undefined)),
    ),
  );
  const docs = useStore(
    documents,
    useShallow(() =>
      pending.map(({ subject }) =>
        subject.kind === "document" ? documents.get(subject.id) : undefined,
      ),
    ),
  );
  const waiting = pending
    .flatMap<WorkspaceInboxWaitingItem>(({ waiting, news, at }, index) => {
      const task = rows[index];
      // One that was deleted here a moment ago still has its update.
      const doc = docs[index];
      const subject =
        task?.deletedAt === null
          ? {
              kind: "task" as const,
              id: task.id,
              key: task.identifier ?? task.id,
              title: task.title,
            }
          : doc?.deletedAt === null
            ? { kind: "document" as const, id: doc.id, title: displayDocumentTitle(doc.title) }
            : undefined;
      if (!subject || !waiting) return [];
      const { actorId, via } = news;
      const member = members.find(({ accountId }) => accountId === actorId);
      const shared = {
        workspace: { id, name, color },
        actorName: member?.name ?? news.actorName,
        via,
        at,
        since: waiting.since,
      };
      if (waiting.reason === "assignment" && subject.kind === "task") {
        return [
          {
            ...shared,
            subject,
            reason: "assignment" as const,
            commentId: null,
            excerpt: "" as const,
          },
        ];
      }
      if (news.kind !== "comment") return [];
      return [
        {
          ...shared,
          subject,
          reason: "mention" as const,
          commentId: news.commentId,
          excerpt: news.excerpt,
        },
      ];
    })
    .sort((a, b) => a.since - b.since);
  return { waiting, isCurrent: isSynced || (isOffline && syncedSession === session) };
}

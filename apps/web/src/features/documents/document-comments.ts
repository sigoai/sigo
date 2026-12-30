import { createDiscussion, type DiscussionThread } from "@sigo/comments/client";
import type { DocumentCommentAnchor } from "@sigo/comments/contract";
import { documentAnchorsDescriptor } from "@sigo/documents/client";
import { useStore } from "@sigo/state/react";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";
import { createContext, useMemo, useState } from "react";

import { sendTaskComment } from "../tasks/send-task-comment.ts";
import {
  documentCommentDrafts,
  type TaskCommentDraftTarget,
  type TaskCommentDraftScope,
} from "../tasks/task-comment-drafts.ts";
import { useWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";

export interface DocumentCommentScope extends TaskCommentDraftScope {
  readonly sync: WorkspaceSyncSession;
  readonly name: string;
}

export interface DocumentCard {
  readonly id: string;
  readonly anchor: DocumentCommentAnchor;
  readonly thread?: DiscussionThread;
  readonly target: TaskCommentDraftTarget;
}
export type DocumentComments = ReturnType<typeof useDocumentComments>;
export const DocumentCommentsContext = createContext<DocumentComments | null>(null);

export function useDocumentComments(
  scope: DocumentCommentScope,
  documentId: string,
  now: number,
  narrow: boolean,
) {
  const { sync, accountId, workspaceId, serviceOrigin, name } = scope;
  const discussion = useMemo(
    () => createDiscussion(sync, documentId, "document"),
    [sync, documentId],
  );
  const anchors = useMemo(
    () => sync.getPartition(documentId).getCollection(documentAnchorsDescriptor),
    [sync, documentId],
  );
  const store = useMemo(
    () => documentCommentDrafts({ accountId, workspaceId, serviceOrigin }, documentId),
    [accountId, workspaceId, serviceOrigin, documentId],
  );
  const { threads, known } = useStore(discussion, (state) => state);
  const rows = useStore(anchors, (state) => state);
  const local = useStore(store, (state) => state);
  const [linked, point] = useState<string>();
  const [resolved, setResolved] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const byId = new Map(rows.map((row) => [row.id, row.anchor]));
  const { commentDrafts } = useWorkspaceTasksSession();
  const drafts = useStore(commentDrafts, (state) => state);
  const cards: DocumentCard[] = [];
  for (const thread of threads) {
    if (Boolean(thread.resolution) !== resolved) continue;
    const anchor = byId.get(thread.id);
    if (anchor) cards.push({ id: thread.id, anchor, thread, target: `thread:${thread.id}` });
  }
  const count = threads.filter((thread) => !thread.resolution).length;
  if (!resolved)
    for (const [target, draft] of Object.entries(drafts)) {
      if (draft.taskId !== documentId || !draft.anchor || !target.startsWith("document:")) continue;
      const id = target.slice("document:".length);
      if (!threads.some((thread) => thread.id === draft.id))
        cards.push({ id, target: `document:${id}`, anchor: draft.anchor });
    }
  function toggle(open: boolean) {
    store.update((current) => ({ ...current, open }));
  }
  function start(anchor: DocumentCommentAnchor) {
    const id = uuidv7();
    setResolved(false);
    commentDrafts.write(`document:${id}`, documentId, "", anchor);
    toggle(true);
    select(id);
  }
  function send(target: TaskCommentDraftTarget, body: string) {
    setResolved(false);
    sendTaskComment(
      sync,
      commentDrafts,
      { id: accountId, name },
      commentDrafts.send(target, documentId, body, true),
    );
  }
  return {
    now,
    commentDrafts,
    narrow,
    linked,
    point,
    known,
    resolved,
    setResolved,
    threads,
    documentId,
    cards,
    count,
    selected,
    select,
    start,
    toggle,
    send,
    open: local.open ?? (threads.length > 0 || cards.length > 0),
  };
}

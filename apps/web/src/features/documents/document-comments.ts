import {
  createDiscussion,
  postCommentOptimistically,
  type DiscussionThread,
} from "@sigo/comments/client";
import type { DocumentCommentAnchor } from "@sigo/comments/contract";
import { documentAnchorsDescriptor } from "@sigo/documents/client";
import { useStore } from "@sigo/state/react";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";
import { createContext, useMemo, useState } from "react";

import {
  documentCommentDrafts,
  type DocumentDraft,
  type TaskCommentDraftScope,
} from "../tasks/task-comment-drafts.ts";

export interface DocumentCommentScope extends TaskCommentDraftScope {
  readonly sync: WorkspaceSyncSession;
  readonly name: string;
}

export interface DocumentCard {
  readonly id: string;
  readonly anchor: DocumentCommentAnchor;
  readonly thread?: DiscussionThread;
  readonly draft?: DocumentDraft;
}
export type DocumentComments = ReturnType<typeof useDocumentComments>;
export const DocumentCommentsContext = createContext<DocumentComments | null>(null);

export function useDocumentComments(scope: DocumentCommentScope, documentId: string) {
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
  const { threads } = useStore(discussion, (state) => state);
  const rows = useStore(anchors, (state) => state);
  const local = useStore(store, (state) => state);
  const [selected, select] = useState<string | null>(null);
  const byId = new Map(rows.map((row) => [row.id, row.anchor]));
  const drafts = new Map(local.drafts.map((draft) => [draft.threadId ?? draft.id, draft]));
  const cards: DocumentCard[] = [];
  for (const thread of threads) {
    if (thread.resolution) continue;
    const anchor = byId.get(thread.id);
    const draft = drafts.get(thread.id);
    if (anchor) cards.push({ id: thread.id, anchor, thread, ...(draft?.threadId && { draft }) });
    drafts.delete(thread.id);
  }
  const count = cards.length;
  for (const draft of drafts.values())
    if (!draft.threadId) cards.push({ id: draft.id, draft, anchor: draft.anchor });
  function write(draft: DocumentDraft) {
    store.update((current) => ({
      ...current,
      drafts: [...current.drafts.filter((row) => row.id !== draft.id), draft],
    }));
  }
  function discard(id: string) {
    store.update((current) => ({
      ...current,
      drafts: current.drafts.filter((row) => row.id !== id),
    }));
  }
  function toggle(open: boolean) {
    store.update((current) => ({ ...current, open }));
  }
  function start(anchor: DocumentCommentAnchor) {
    const id = uuidv7();
    write({ id, text: "", anchor });
    toggle(true);
    select(id);
  }
  function send(draft: DocumentDraft, body: string) {
    const subject = { kind: "document" as const, id: documentId };
    const { confirmed } = postCommentOptimistically(sync, {
      id: draft.id,
      subject,
      authorId: accountId,
      authorName: name,
      body,
      onQueued: () => discard(draft.id),
      ...(draft.threadId ? { threadId: draft.threadId } : { anchor: draft.anchor }),
    });
    void confirmed.catch(() =>
      write({
        ...draft,
        text: body,
        problem: "Could not post. Check this Document and try again.",
      }),
    );
  }
  return {
    cards,
    count,
    selected,
    select,
    start,
    write,
    discard,
    toggle,
    send,
    open: local.open ?? cards.length > 0,
  };
}

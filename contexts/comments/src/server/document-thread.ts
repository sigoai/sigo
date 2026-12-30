import { WorkspaceStoreError, type WorkspaceQueryContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { getDocumentThreadInputSchema, type DocumentThread } from "../contract/document-thread.ts";
import { readDiscussion } from "./comment-store.ts";
import type { DocumentComments } from "./subject.ts";
import { readSubjectUnread } from "./updates.ts";

/** Resolve a reply to its opening comment without loading the Document body or other threads. */
export function getDocumentThread(
  ctx: WorkspaceQueryContext,
  payload: unknown,
  documents?: DocumentComments,
): DocumentThread | null {
  const parsed = getDocumentThreadInputSchema.safeParse(payload);
  if (!parsed.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document thread.");
  const { documentId, commentId } = parsed.data;
  const document = documents?.describe(ctx.store, documentId);
  if (!documents || !document) return null;
  const row = ctx.store.get("SELECT thread_id FROM comments WHERE id=?", commentId);
  if (!row) return { document, anchor: null, commentThreads: [], unread: null };
  const { thread_id: threadId } = z.object({ thread_id: z.string() }).parse(row);
  const commentThreads = readDiscussion(ctx.store, document, threadId);
  if (!commentThreads.length) return { document, anchor: null, commentThreads, unread: null };
  const anchor = documents.anchor(ctx.store, documentId, threadId);
  return {
    document,
    anchor: anchor && { quote: anchor.quote, state: anchor.state },
    commentThreads,
    unread: readSubjectUnread(ctx.store, ctx.actorAccountId, document, threadId),
  };
}

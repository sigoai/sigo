import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import {
  LIST_DOCUMENT_BACKLINKS_QUERY,
  listDocumentBacklinksInputSchema,
  listDocumentBacklinksResultSchema,
  type DocumentBacklinkItem,
} from "../document-backlinks.ts";

/** Fetches live, non-deleted Backlinks (Documents, Tasks, Projects) mentioning `documentId`. */
export async function listDocumentBacklinks(
  session: WorkspaceSyncSession,
  documentId: string,
): Promise<readonly DocumentBacklinkItem[]> {
  const id = listDocumentBacklinksInputSchema.parse(documentId);
  const raw = await session.query({
    type: LIST_DOCUMENT_BACKLINKS_QUERY,
    payload: id,
  });
  return listDocumentBacklinksResultSchema.parse(raw);
}

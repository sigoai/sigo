import * as Y from "yjs";

import { getDefaultCollabPersistence, type CollabPersistencePort } from "./client-persistence.ts";
import { parseCollabRoomId } from "./schema.ts";
import { deriveCollabBodyStats, yDocReadTitle } from "./title-fragment.ts";

export interface LocalCollabDocumentBody {
  readonly documentId: string;
  readonly title: string;
  readonly plainText: string;
}

/**
 * Reads plain-text title and body for every Document locally cached in `sigo-collab-docs` for a
 * Workspace. Keeps Yjs decoding quarantined inside `@sigo/collab` for offline Document search.
 */
export async function listLocalCollabDocumentBodies(
  workspaceId: string,
  persistence: CollabPersistencePort = getDefaultCollabPersistence(workspaceId),
): Promise<LocalCollabDocumentBody[]> {
  if (!persistence.listWorkspaceDocuments) return [];
  const entries = await persistence.listWorkspaceDocuments(workspaceId);
  const bodies: LocalCollabDocumentBody[] = [];
  for (const entry of entries) {
    const parsed = parseCollabRoomId(entry.roomId);
    if (!parsed || parsed.entityType !== "document" || parsed.bodyKind !== "body") continue;
    if (entry.state.byteLength === 0) continue;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, entry.state);
      bodies.push({
        documentId: parsed.entityId,
        title: yDocReadTitle(doc),
        plainText: deriveCollabBodyStats(doc, "").plainText,
      });
    } catch {
      // Skip unreadable cached Yjs document entries without breaking offline search hydration.
    } finally {
      doc.destroy();
    }
  }
  return bodies;
}

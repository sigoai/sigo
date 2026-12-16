// Historical Description revision restore for BaseCollabRoom (room.ts).
import * as Y from "yjs";

import type { CollabRoomIdentity, RestoreCollabRevisionResult } from "./room-support.ts";
import type { CollabRevisionDetail, CollabRevisionSummary } from "./schema.ts";
import { buildReplaceDocumentUpdate, yDocToMarkdown, type CollabRoomStorage } from "./server.ts";

export interface RevisionRestoreHost {
  readonly document: Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  resolveIdentity(): CollabRoomIdentity | null;
  readRevision(
    identity: CollabRoomIdentity,
    revisionId: string,
  ): Promise<CollabRevisionDetail | null>;
  maxStateBytes(): number;
  reserveWrite?: ((accountId: string) => Promise<boolean>) | undefined;
  now(): number;
  flushMarkdownSnapshotIfDirty(now: number): Promise<void>;
  recordRevision(
    identity: CollabRoomIdentity,
    input: {
      readonly markdown: string;
      readonly editorAccountIds: readonly string[];
      readonly editorNames?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<CollabRevisionSummary>;
}

/**
 * Restores a historical Description revision by applying a new forward Yjs update that replaces the
 * document's rich-text fragment, without rewriting history, and records a new Description revision.
 */
export async function restoreCollabRevision(
  host: RevisionRestoreHost,
  input: {
    readonly revisionId: string;
    readonly actorAccountId: string;
    readonly actorName?: string | null | undefined;
  },
): Promise<RestoreCollabRevisionResult> {
  const identity = host.resolveIdentity();
  if (!identity) {
    return { ok: false, code: "invalid_room", message: "Invalid collaboration room." };
  }

  const target = await host.readRevision(identity, input.revisionId);
  if (!target) {
    return { ok: false, code: "not_found", message: "Description revision not found." };
  }

  const replacement = buildReplaceDocumentUpdate(host.document, target.markdown);
  if (replacement.mergedBytes > host.maxStateBytes()) {
    return {
      ok: false,
      code: "size_limit_exceeded",
      message: "Restored description exceeds the 512 KB limit.",
    };
  }

  if (host.reserveWrite && !(await host.reserveWrite(input.actorAccountId))) {
    return { ok: false, code: "write_unavailable", message: "Description edits cannot sync yet." };
  }
  const now = host.now();
  // Write to SQLite log BEFORE applying/broadcasting to connected clients.
  host.collabStorage.appendUpdate({
    update: replacement.update,
    actorAccountId: input.actorAccountId,
    actorName: input.actorName ?? null,
    now,
  });
  Y.applyUpdate(host.document, replacement.update, "collab-restore");

  host.collabStorage.compact(host.document, now);
  const canonicalMarkdown = yDocToMarkdown(host.document);
  await host.flushMarkdownSnapshotIfDirty(now);
  // Clear pending dirty flag and immediately record a new revision entry (preserving all prior revisions).
  host.collabStorage.consumePendingRevision(now);
  const trimmedActorName = input.actorName?.trim();
  const revision = await host.recordRevision(identity, {
    markdown: canonicalMarkdown,
    editorAccountIds: [input.actorAccountId],
    ...(trimmedActorName ? { editorNames: { [input.actorAccountId]: trimmedActorName } } : {}),
  });
  return { ok: true, revision, markdown: canonicalMarkdown };
}

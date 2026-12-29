// Historical Document revision restore for BaseCollabRoom (room.ts).
import * as Y from "yjs";

import { buildRevisionUpdate, revisionContent } from "./revision-update.ts";
import type { CollabRoomIdentity, RestoreCollabRevisionResult } from "./room-support.ts";
import type { CollabRevisionDetail, CollabRevisionSummary, CollabRevisionInput } from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";

export interface RevisionRestoreHost {
  readonly document: Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  resolveIdentity(): CollabRoomIdentity | null;
  readRevision(
    identity: CollabRoomIdentity,
    revisionId: string,
  ): Promise<CollabRevisionDetail | null>;
  maxStateBytes(): number;
  isPurged(): boolean;
  reserveWrite?: ((accountId: string) => Promise<boolean>) | undefined;
  now(): number;
  flushMarkdownSnapshotIfDirty(now: number): Promise<void>;
  recordRevision(
    identity: CollabRoomIdentity,
    input: CollabRevisionInput,
  ): Promise<CollabRevisionSummary | null>;
}

export interface RestoreRevisionInput {
  readonly revisionId: string;
  readonly actorAccountId: string;
  readonly actorName?: string | null | undefined;
}

export async function restoreCollabRevision(
  host: RevisionRestoreHost,
  input: RestoreRevisionInput,
): Promise<RestoreCollabRevisionResult> {
  const identity = host.resolveIdentity();
  if (!identity) {
    return { ok: false, code: "invalid_room", message: "Invalid collaboration room." };
  }

  const target = await host.readRevision(identity, input.revisionId);
  if (!target) {
    return { ok: false, code: "not_found", message: "Document revision not found." };
  }

  const unavailable = {
    ok: false,
    code: "write_unavailable",
    message: "Edits cannot sync yet. Reconnect and try again.",
  } as const;
  const unchanged = { ok: true, revision: null, undoRevisionId: null } as const;
  const oversized = {
    ok: false,
    code: "size_limit_exceeded",
    message: "The restored content exceeds 512 KB. Shorten the current body and try again.",
  } as const;
  const initial = buildRevisionUpdate(host.document, target);
  if (!initial.changed) return unchanged;
  if (initial.mergedBytes > host.maxStateBytes()) return oversized;
  if (host.isPurged() || (host.reserveWrite && !(await host.reserveWrite(input.actorAccountId))))
    return unavailable;
  const document = identity.entityType === "document";
  const current = () => revisionContent(host.document, document);
  const before = current();
  const pending = host.collabStorage.readPendingState();
  const undo = await host.recordRevision(identity, {
    ...before,
    cause: "edit",
    restoredFromId: null,
    restoredFromCreatedAt: null,
    editorAccountIds: pending.editors,
    editorNames: pending.editorNames,
  });
  // Do not overwrite edits that arrived while closing the pre-restore revision.
  if (!undo || host.isPurged() || JSON.stringify(before) !== JSON.stringify(current()))
    return unavailable;
  const replacement = buildRevisionUpdate(host.document, target);
  if (!replacement.changed) return unchanged;
  if (replacement.mergedBytes > host.maxStateBytes()) return oversized;
  const now = host.now();
  host.collabStorage.consumePendingRevision(now);
  host.collabStorage.appendUpdate({
    update: replacement.update,
    actorAccountId: input.actorAccountId,
    actorName: input.actorName ?? null,
    now,
  });
  Y.applyUpdate(host.document, replacement.update, "collab-restore");
  host.collabStorage.compact(host.document, now);
  const restored = current();
  const revision = await host.recordRevision(identity, {
    ...restored,
    cause: "restore",
    restoredFromId: target.id,
    restoredFromCreatedAt: target.createdAt,
    editorAccountIds: [input.actorAccountId],
    ...(input.actorName && { editorNames: { [input.actorAccountId]: input.actorName } }),
  });
  if (!host.isPurged() && JSON.stringify(restored) === JSON.stringify(current()))
    host.collabStorage.consumePendingRevision(now);
  await host.flushMarkdownSnapshotIfDirty(now);
  return { ok: true, revision, undoRevisionId: undo.id };
}

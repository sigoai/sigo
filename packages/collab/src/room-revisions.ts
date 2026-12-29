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
  scheduleAlarm(now: number): Promise<void>;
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
    ...pending.source,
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
    restore: target,
    actorAccountId: input.actorAccountId,
    actorName: input.actorName ?? null,
    now,
  });
  Y.applyUpdate(host.document, replacement.update, "collab-restore");
  // The journal and live document have committed. Only retry derived work,
  // never the Yjs write. Keep Undo available even if WorkspaceStore is down.
  let revision: CollabRevisionSummary | null = null;
  try {
    const restored = current();
    revision = await host.recordRevision(identity, {
      ...restored,
      cause: "restore",
      restoredFromId: target.id,
      restoredFromCreatedAt: target.createdAt,
      editorAccountIds: [input.actorAccountId],
      ...(input.actorName && { editorNames: { [input.actorAccountId]: input.actorName } }),
    });
    if (revision && !host.isPurged() && JSON.stringify(restored) === JSON.stringify(current()))
      host.collabStorage.consumePendingRevision(now);
  } catch {
    // The next close retries from durable pending state.
  }
  try {
    if (!host.isPurged()) {
      host.collabStorage.compact(host.document, now);
      await host.flushMarkdownSnapshotIfDirty(now);
    }
  } catch {
    // The journal remains authoritative until snapshot back-write succeeds.
  }
  await host.scheduleAlarm(now).catch(() => {
    // Pending work also survives until the next save or room close.
  });
  return { ok: true, revision, undoRevisionId: undo.id };
}

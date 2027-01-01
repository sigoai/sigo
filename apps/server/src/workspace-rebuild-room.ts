import { BaseCollabRoom } from "@sigo/collab/room";
import {
  createDocumentCommentResolver,
  extractMentionReferences,
  deriveCollabBodyStats,
  yDocReadTitle,
  parseCollabRoomId,
  type DocumentCommentPosition,
} from "@sigo/collab/schema";
import {
  COLLAB_ROOM_DO_MIGRATIONS,
  recoverDocument,
  type CollabRoomStorage,
  yDocToMarkdown,
} from "@sigo/collab/server";

import type { CollabRoomBindings } from "./collab-room.ts";
import { hasWriter } from "./workspace-admission.ts";
import { eraseRetired } from "./workspace-branch-erasure.ts";
import { importTables, type ReadPage, type RebuildRoom } from "./workspace-rebuild-tables.ts";
import { candidateFor } from "./workspace-rebuild.ts";
import type { WorkspaceRoute } from "./workspace-recovery.ts";
import { pinRoom, readSlice, type CaptureRequest } from "./workspace-store-capture.ts";

export async function rebuildRoom(
  storage: DurableObjectStorage,
  engine: CollabRoomStorage,
  room: RebuildRoom,
  read: ReadPage,
  anchors: { id: string; anchor: DocumentCommentPosition }[],
) {
  const parsed = parseCollabRoomId(room.roomId);
  if (!parsed) throw new Error("Invalid recovery room");
  engine.ensureMigrated();
  await importTables(storage, [COLLAB_ROOM_DO_MIGRATIONS], room.tables, read, room.roomId);
  const sql = storage.sql;
  const tail = sql.exec("SELECT COUNT(*) n, MIN(seq) first FROM collab_update_log").one();
  const snap = sql.exec("SELECT compacted_seq FROM collab_snapshot WHERE id=1").toArray()[0];
  if (
    (snap?.compacted_seq ?? 0) !== room.snapshotSeq ||
    tail.n !== room.tailSeq - room.snapshotSeq ||
    (tail.n && tail.first !== room.snapshotSeq + 1) ||
    sql
      .exec(
        "SELECT 1 FROM collab_meta WHERE key='prepared_task_edit' UNION ALL SELECT 1 FROM collab_description_conversions WHERE phase='prepared'",
      )
      .toArray().length
  )
    throw new Error("Incomplete recovery room");
  // SQLite does not restore AUTOINCREMENT from an empty tail.
  if (!tail.n && room.snapshotSeq > 0)
    storage.transactionSync(() => {
      sql.exec(
        "INSERT INTO collab_update_log(seq,update_blob,created_at) VALUES(?,X'00',0)",
        room.snapshotSeq,
      );
      sql.exec("DELETE FROM collab_update_log");
    });
  const doc = recoverDocument(engine, room);
  try {
    const markdown = yDocToMarkdown(doc);
    const generation = room.generation;
    const positions = engine.commentRebinds.read();
    const changes = anchors.flatMap(({ id, anchor: before }) => {
      const endpoints = positions.get(id);
      const binding = createDocumentCommentResolver(doc, generation);
      const range = binding.resolve(endpoints ? { ...before, ...endpoints, generation } : before);
      const anchor =
        range.state === "anchored"
          ? binding.capture(range.from, range.to)
          : { ...before, state: range.state };
      if (!anchor) throw new Error("Invalid recovery anchor");
      return [{ id, before, anchor }];
    });
    return {
      markdown,
      ...(parsed.entityType === "document"
        ? { title: yDocReadTitle(doc), ...deriveCollabBodyStats(doc, markdown) }
        : {}),
      mentions: extractMentionReferences(doc).map(({ targetKind, targetId, excerpt }) => ({
        targetKind,
        targetId,
        excerpt,
      })),
      changes,
    };
  } finally {
    doc.destroy();
  }
}

export abstract class RecoverableCollabRoom extends BaseCollabRoom<CollabRoomBindings> {
  hasWriter(ticket: string) {
    return hasWriter(this.ctx, ticket);
  }

  pinRecoverySlice(request: CaptureRequest) {
    return pinRoom(this.ctx.storage, request);
  }
  readRecoverySlice(pointId: string, name: string, offset: number) {
    return readSlice(this.ctx.storage, "collab", pointId, name, offset);
  }
  private importing = false;
  async disposeRetired() {
    if (this.importing) throw new Error("Room import pending");
    await eraseRetired(this.ctx, this.roomEnv.WORKSPACE_GRANTS);
    this.purged = true;
    this.collabStorage.resetMigrationFlag();
    this.resetRoomSeed();
  }
  async importRecoveryRoom(
    frozen: WorkspaceRoute,
    room: RebuildRoom,
    read: ReadPage,
    anchors: { id: string; anchor: DocumentCommentPosition }[],
    temporary = false,
  ) {
    const candidate = await candidateFor(this.roomEnv.WORKSPACE_GRANTS, frozen);
    if (this.ctx.id.name !== candidate.bindingId + "/" + room.roomId)
      throw new Error("Wrong recovery room");
    if (this.importing || !candidate.operationId) throw new Error("Room import pending");
    this.importing = true;
    try {
      const route = await this.roomEnv.WORKSPACE_GRANTS.getByName(frozen.workspaceId).recovery(
        frozen.workspaceId,
        {
          type: "candidate",
          bindingId: frozen.bindingId,
          recoveryGeneration: frozen.recoveryGeneration,
          operationId: candidate.operationId,
          roomId: room.roomId,
        },
      );
      if (route?.bindingId !== candidate.bindingId) throw new Error("Room import revoked");
      const result = await rebuildRoom(this.ctx.storage, this.collabStorage, room, read, anchors);
      if (temporary) {
        await this.ctx.storage.deleteAll();
        this.collabStorage.resetMigrationFlag();
      }
      return result;
    } finally {
      this.importing = false;
    }
  }

  async sealForRecovery(operationId: string) {
    await this.ctx.storage.put("sealed-operation", operationId);
    for (const socket of this.ctx.getWebSockets()) socket.close(1013, "workspace_recovering");
  }
}

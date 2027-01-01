import { parseCollabRoomId, extractWorkspaceAttachmentIds } from "@sigo/collab/schema";
import { writeEntityAttachmentRefs } from "@sigo/collab/server";
import {
  readDocumentCommentAnchors,
  replaceDocumentBacklinksForSource,
  upsertDocumentSearchIndex,
} from "@sigo/documents/server";
import { explainerSearchTerms } from "@sigo/explainers/server";
import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type { GrantNamespace } from "./workspace-admission.ts";
import { importTables, type RebuildPoint, type ReadPage } from "./workspace-rebuild-tables.ts";
import { checkContent, checkFiles } from "./workspace-rebuild-validation.ts";
import type { WorkspaceRoute, RecoveryBindings } from "./workspace-recovery.ts";
import type { WorkspaceStoreBindings } from "./workspace-store-wiring.ts";

export async function candidateFor(grants: GrantNamespace, frozen: WorkspaceRoute) {
  const { workspaceId, bindingId, recoveryGeneration, operationId } = frozen;
  if (frozen.phase !== "frozen" || !operationId) throw new Error("Workspace must be frozen");
  const result = await grants
    .getByName(workspaceId)
    .recovery(workspaceId, { type: "candidate", bindingId, recoveryGeneration, operationId });
  if (
    !result ||
    !("taskNumberLimit" in result) ||
    result.bindingId === bindingId ||
    result.operationId !== operationId
  )
    throw new Error("Recovery candidate unavailable");
  return result;
}

export async function rebuildWorkspaceCandidate(
  env: Pick<RecoveryBindings, "WORKSPACE_STORE"> & { WORKSPACE_GRANTS: GrantNamespace },
  point: RebuildPoint & { read: ReadPage },
  frozen: WorkspaceRoute,
) {
  const candidate = await candidateFor(env.WORKSPACE_GRANTS, frozen);
  const {
    format,
    workspaceId,
    recoveryGeneration,
    pointId,
    environment,
    digest,
    files,
    rooms,
    tables,
    taskNumberLimit,
  } = point;
  return env.WORKSPACE_STORE.getByName(candidate.bindingId).rebuildCandidate(
    frozen,
    {
      format,
      workspaceId,
      recoveryGeneration,
      pointId,
      environment,
      digest,
      files,
      rooms,
      tables,
      taskNumberLimit,
    },
    (name, offset, roomId) => point.read(name, offset, roomId),
  );
}

export async function rebuildStore(
  ctx: DurableObjectState,
  env: WorkspaceStoreBindings,
  store: SqliteStore,
  migrations: readonly NamespaceMigrationSet[],
  frozen: WorkspaceRoute,
  point: RebuildPoint,
  read: ReadPage,
) {
  const candidate = await candidateFor(env.WORKSPACE_GRANTS, frozen);
  if (
    candidate.bindingId !== ctx.id.name ||
    candidate.workspaceId !== point.workspaceId ||
    point.format !== 1 ||
    point.recoveryGeneration > frozen.recoveryGeneration ||
    !env.COLLAB_ROOM ||
    point.taskNumberLimit > candidate.taskNumberLimit ||
    !/^[a-f0-9]{64}$/.test(point.digest)
  )
    throw new Error("Wrong recovery candidate");
  const { bindingId, operationId } = candidate;
  const { digest } = point;
  const previous = await ctx.storage.get<{
    operationId: string;
    digest: string;
    tasks: number;
    rooms: number;
  }>("verified-candidate");
  if (previous) {
    if (previous.operationId !== operationId || previous.digest !== digest)
      throw new Error("Candidate already imported");
    return { ...candidate, ...previous };
  }
  await importTables(ctx.storage, migrations, point.tables, read);
  const sql = ctx.storage.sql;
  if (
    sql.exec("SELECT value FROM ws_meta WHERE key='workspace_id'").one().value !== point.workspaceId
  )
    throw new Error("Invalid Workspace identity");
  const inventory = sql
    .exec(`SELECT 'task-description:'||id room,description_markdown seed FROM tasks
 UNION ALL SELECT 'project-brief:'||id,brief_markdown FROM projects
 UNION ALL SELECT 'document-body:'||id,'' FROM documents`)
    .toArray();
  const rooms = new Map(point.rooms.map((r) => [r.roomId, r]));
  const registry = new Map(
    sql
      .exec("SELECT * FROM ws_rooms")
      .toArray()
      .map((r) => [r.room_id, r]),
  );
  if (inventory.length !== rooms.size || rooms.size !== point.rooms.length)
    throw new Error("Missing recovery room");
  sql.exec("DELETE FROM document_backlinks");
  sql.exec(
    "DELETE FROM collab_attachment_entity_refs WHERE entity_type IN ('task','project','document')",
  );
  for (const row of inventory) {
    const roomId = z.string().parse(row.room);
    const parsed = parseCollabRoomId(roomId);
    const room = rooms.get(roomId);
    const entry = registry.get(roomId);
    if (!parsed || !room) throw new Error("Invalid recovery inventory");
    const { entityType, entityId } = parsed;
    const anchors =
      entityType === "document" ? readDocumentCommentAnchors(store, entityId).items : [];
    let markdown = z.string().parse(row.seed);
    let mentions;
    if (room.state === "uninitialized") {
      if (entry || anchors.length) throw new Error("Missing registered room");
    } else {
      if (
        !entry ||
        entry.entity_type !== entityType ||
        entry.entity_id !== entityId ||
        entry.generation !== room.generation ||
        entry.is_open !== Number(room.state === "open") ||
        !("tables" in room)
      )
        throw new Error("Inconsistent recovery room");
      registry.delete(roomId);
      const body = await env.COLLAB_ROOM.getByName(bindingId + "/" + roomId).importRecoveryRoom(
        frozen,
        room,
        (name, offset, id) => read(name, offset, id),
        anchors,
      );
      markdown = body.markdown;
      mentions = body.mentions;
      if (entityType === "task")
        sql.exec("UPDATE tasks SET description_markdown=? WHERE id=?", markdown, entityId);
      if (entityType === "project")
        sql.exec("UPDATE projects SET brief_markdown=? WHERE id=?", markdown, entityId);
      if (entityType === "document") {
        sql.exec(
          "UPDATE documents SET title=? WHERE id=?",
          body.title?.trim().slice(0, 256) ?? "",
          entityId,
        );
        sql.exec(
          `INSERT INTO document_contents(document_id,markdown,plain_text,block_count,word_count,updated_at)
 VALUES(?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET markdown=excluded.markdown,plain_text=excluded.plain_text,block_count=excluded.block_count,word_count=excluded.word_count`,
          entityId,
          markdown,
          z.string().parse(body.plainText),
          z.int().parse(body.blockCount),
          z.int().parse(body.wordCount),
          Date.now(),
        );
        for (const { id, anchor } of body.changes)
          sql.exec(
            "UPDATE document_comment_anchors SET anchor_json=? WHERE id=?",
            JSON.stringify(anchor),
            id,
          );
      }
    }
    const now = Date.now();
    replaceDocumentBacklinksForSource(store, {
      sourceType: entityType,
      sourceId: entityId,
      markdown,
      mentions,
      now,
    });
    writeEntityAttachmentRefs(store, {
      entityType,
      entityId,
      attachmentIds: extractWorkspaceAttachmentIds(markdown, point.workspaceId),
      now,
    });
  }
  if (registry.size) throw new Error("Unknown recovery room");
  sql.exec("UPDATE ws_rooms SET is_open=0");
  sql.exec("DELETE FROM document_search");
  for (const row of sql
    .exec(
      "SELECT d.id,d.title,coalesce(c.plain_text,'') body FROM documents d LEFT JOIN document_contents c ON c.document_id=d.id",
    )
    .toArray())
    upsertDocumentSearchIndex(store, {
      documentId: z.string().parse(row.id),
      title: z.string().parse(row.title),
      plainText: z.string().parse(row.body),
    });
  sql.exec("DELETE FROM wsx_explainer_copy_index");
  for (const row of sql
    .exec(
      "SELECT c.entry_id id,json_extract(e.payload,'$.title') title,c.body FROM wsx_explainer_copies c JOIN wsx_explainer_entries e USING(entry_id) WHERE c.removed=0",
    )
    .toArray())
    sql.exec(
      "INSERT INTO wsx_explainer_copy_index VALUES(?,?,?)",
      row.id ?? null,
      explainerSearchTerms(z.string().parse(row.title)),
      explainerSearchTerms(z.string().parse(row.body)),
    );
  await checkFiles(sql, point, env);
  checkContent(sql, point, candidate.taskNumberLimit);
  if ((await candidateFor(env.WORKSPACE_GRANTS, frozen)).bindingId !== bindingId)
    throw new Error("Recovery route changed");
  const result = {
    operationId,
    digest,
    tasks: Number(sql.exec("SELECT count(*) n FROM tasks").one().n),
    rooms: rooms.size,
  };
  await ctx.storage.put("verified-candidate", result);
  return { ...candidate, ...result };
}

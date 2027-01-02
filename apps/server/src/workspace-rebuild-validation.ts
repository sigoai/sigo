import {
  COLLAB_SCHEMA_VERSION,
  collabRevisionBodySchema,
  collabRevisionR2Key,
  workspaceAttachmentR2Key,
} from "@sigo/collab/schema";
import { z } from "zod";

import { fileDigest, workspaceFileSchema, type WorkspaceFile } from "./workspace-files.ts";
import type { RebuildPoint } from "./workspace-rebuild-tables.ts";
import type { WorkspaceStoreBindings } from "./workspace-store-wiring.ts";

export function checkContent(sql: SqlStorage, point: RebuildPoint, limit: number) {
  const counter = z
    .int()
    .nonnegative()
    .parse(
      sql.exec("SELECT value FROM ws_counters WHERE name='task_number'").toArray()[0]?.value ?? 0,
    );
  const invalid = (query: string) => sql.exec(query + " LIMIT 1").toArray().length > 0;
  if (
    counter > limit ||
    sql
      .exec(
        `WITH numbers AS (SELECT number,id FROM tasks UNION ALL SELECT number,id FROM task_purged_ids)
 SELECT 1 FROM numbers WHERE number NOT BETWEEN 1 AND ? OR typeof(number)<>'integer'
 UNION ALL SELECT 1 FROM numbers GROUP BY number HAVING COUNT(*)>1
 UNION ALL SELECT 1 FROM numbers GROUP BY id HAVING COUNT(*)>1 LIMIT 1`,
        counter,
      )
      .toArray().length
  )
    throw new Error("Invalid Task number");
  for (const [table, parent] of [
    ["tasks", "parent_task_id"],
    ["documents", "parent_id"],
  ] as const) {
    if (
      invalid(`WITH RECURSIVE rooted(id) AS (
 SELECT id FROM ${table} WHERE ${parent} IS NULL UNION SELECT child.id FROM ${table} child JOIN rooted p ON child.${parent}=p.id)
 SELECT 1 FROM ${table} t LEFT JOIN ${table} p ON t.${parent}=p.id
 LEFT JOIN ${table} r ON t.delete_root_id=r.id
 WHERE t.id NOT IN rooted OR (p.deleted_at IS NOT NULL AND t.deleted_at IS NULL)
 OR (t.deleted_at IS NULL)<>(t.delete_root_id IS NULL)
 OR (t.deleted_at IS NOT NULL AND (r.deleted_at IS NULL OR r.delete_root_id<>r.id))
 OR (t.project_id IS NOT NULL AND t.project_id NOT IN (SELECT id FROM projects))`)
    )
      throw new Error("Invalid recovery tree");
  }
  const seq = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(sql.exec("SELECT value FROM ws_meta WHERE key='seq'").toArray()[0]?.value ?? 0);
  if (
    sql
      .exec(
        "SELECT 1 FROM ws_mutations WHERE recovery_generation>? OR seq>? UNION ALL SELECT 1 FROM ws_changes WHERE seq>? OR seq<=0 LIMIT 1",
        point.recoveryGeneration,
        seq,
        seq,
      )
      .toArray().length ||
    invalid(`SELECT 1 FROM tasks WHERE status_id NOT IN (SELECT id FROM task_statuses)
 UNION ALL SELECT 1 FROM document_contents WHERE document_id NOT IN (SELECT id FROM documents)
 UNION ALL SELECT 1 FROM comment_threads WHERE (subject_kind='document' AND subject_id NOT IN (SELECT id FROM documents))
 OR (subject_kind='task' AND subject_id NOT IN (SELECT id FROM tasks))
 UNION ALL SELECT 1 FROM document_comment_anchors a WHERE NOT EXISTS
 (SELECT 1 FROM comment_threads t WHERE t.id=a.id AND t.subject_kind='document' AND t.subject_id=a.document_id)
 UNION ALL SELECT 1 FROM collab_attachment_entity_refs WHERE attachment_id NOT IN (SELECT attachment_id FROM collab_attachment_refs)`)
  )
    throw new Error("Invalid recovery reference");
}

export async function checkFiles(
  sql: SqlStorage,
  point: RebuildPoint,
  env: WorkspaceStoreBindings,
) {
  const id = point.workspaceId;
  const inventory = new Map<string, WorkspaceFile>();
  for (const raw of point.files) {
    const file = workspaceFileSchema.parse(raw);
    const identity = [file.kind, file.logicalId, file.version, file.variant].join("/");
    if (
      inventory.has(identity) ||
      file.workspaceId !== id ||
      file.environment !== point.environment ||
      env.WORKSPACE_FILE_ENVIRONMENT !== file.environment
    )
      throw new Error("Invalid recovery file scope");
    inventory.set(identity, file);
  }
  async function verify(identity: string, bucket: R2Bucket | undefined, key: string) {
    const file = inventory.get(identity);
    if (!bucket || !file) throw new Error("Missing recovery file");
    const object = await bucket.get(key);
    if (!object || file.byteLength !== object.size) throw new Error("Missing recovery file");
    const bytes = await object.arrayBuffer();
    if (
      (await fileDigest(bytes)) !== file.digest ||
      (await bucket.head(key))?.version !== object.version
    )
      throw new Error("Damaged recovery file");
    inventory.delete(identity);
    return bytes;
  }
  for (const row of sql.exec("SELECT attachment_id,r2_key FROM collab_attachment_refs").toArray()) {
    const attachment = z.string().parse(row.attachment_id);
    const key = workspaceAttachmentR2Key(id, attachment);
    if (row.r2_key !== key) throw new Error("Invalid attachment key");
    await verify("attachment/" + attachment + "/1/file", env.CLOUD_STORAGE, key);
  }
  for (const row of sql.exec("SELECT r2_key FROM collab_revision_deletions").toArray()) {
    const key = z.string().parse(row.r2_key);
    const revision = key
      .split("/")
      .at(-1)
      ?.replace(/\.json$/, "");
    if (
      revision &&
      inventory.has("revision/" + revision + "/1/json") &&
      key === collabRevisionR2Key(id, revision)
    ) {
      await verify("revision/" + revision + "/1/json", env.CLOUD_STORAGE, key);
    }
  }
  for (const { id: revisionId } of sql.exec("SELECT id FROM collab_revisions").toArray()) {
    const revision = z.string().parse(revisionId);
    const r = sql
      .exec(
        `SELECT r.*,coalesce(w.entity_id,d.id) expected,coalesce(w.entity_type,'document') kind
         FROM collab_revisions r LEFT JOIN ws_rooms w USING(room_id)
         LEFT JOIN documents d ON r.room_id='document-body:'||d.id WHERE r.id=?`,
        revision,
      )
      .one();
    if (
      r.expected !== r.entity_id ||
      r.kind !== r.entity_type ||
      !z.int().positive().max(COLLAB_SCHEMA_VERSION).safeParse(r.schema_version).success ||
      !z.int().positive().safeParse(r.revision_number).success
    )
      throw new Error("Invalid revision identity");
    let text;
    if (r.r2_key !== null) {
      const key = collabRevisionR2Key(id, revision);
      if (key !== r.r2_key) throw new Error("Invalid revision key");
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        await verify("revision/" + revision + "/1/json", env.CLOUD_STORAGE, key),
      );
    } else text = z.string().parse(r.body_json);
    if (
      new TextEncoder().encode(text).byteLength !== r.byte_length ||
      !collabRevisionBodySchema.safeParse(JSON.parse(text)).success
    )
      throw new Error("Invalid revision body");
  }
  for (const copy of sql
    .exec(
      `SELECT c.*,json_extract(e.payload,'$.version') version FROM wsx_explainer_copies c LEFT JOIN wsx_explainer_entries e USING(entry_id) WHERE c.removed=0`,
    )
    .toArray()) {
    const entry = z.string().parse(copy.entry_id);
    const version = z.int().positive().parse(copy.version);
    if (copy.legacy_version !== null && copy.legacy_version !== version)
      throw new Error("Invalid Explainer version");
    for (const variant of [
      "body.html",
      ...(copy.desktop ? ["desktop.png"] : []),
      ...(copy.phone ? ["phone.png"] : []),
    ]) {
      await verify(
        ["explainer", entry, version, variant].join("/"),
        env.EXPLAINER_CONTENT,
        "workspace-copies/" +
          id +
          "/" +
          entry +
          "/" +
          (copy.legacy_version === null ? "v" + version + "/" : "") +
          variant,
      );
    }
  }
  if (inventory.size) throw new Error("Unknown recovery files");
}

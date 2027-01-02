import { formatDocumentBodyRoomId } from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { appendChange } from "@sigo/sync-store";
import { z } from "zod";

import {
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  projectEventSchema,
} from "../project-contract.ts";
import { projectColumns, readStoredProject } from "./workspace-project-rows.ts";

/** Migration 7 rewrote status values in place. Old cursors still need the corrected rows. */
export function publishPlannedProjects(tx: SqliteExecutor): string {
  const tables = { meta: "ws_meta", changes: "ws_changes" };
  const now = Date.now();
  for (const row of tx.all(`SELECT ${projectColumns} FROM projects WHERE status = 'planned'`)) {
    const project = readStoredProject(row);
    appendChange(
      tx,
      tables,
      { collection: PROJECTS_COLLECTION, op: "upsert", entityId: project.id, payload: project },
      null,
      now,
    );
  }
  // Migration 8 runs before the event details column exists.
  for (const row of tx.all(`SELECT id, project_id AS projectId, kind, actor_account_id AS actorAccountId,
    actor_name AS actorName, from_value AS fromValue, to_value AS toValue, created_at AS createdAt, ordinal
    FROM project_events WHERE kind = 'status' AND (from_value = 'planned' OR to_value = 'planned')
    ORDER BY project_id, created_at DESC, ordinal DESC, id DESC`)) {
    const event = projectEventSchema.parse(row);
    appendChange(
      tx,
      tables,
      { collection: PROJECT_EVENTS_COLLECTION, op: "upsert", entityId: event.id, payload: event },
      null,
      now,
    );
  }
  return "";
}

export type ImportDocument = (
  tx: SqliteExecutor,
  project: { id: string; name: string; markdown: string },
  now: number,
) => { id: string };

const projectBody = z.object({ id: z.string(), name: z.string(), markdown: z.string() });

function moveReferences(tx: SqliteExecutor, projectId: string, documentId: string, title: string) {
  tx.run(
    "UPDATE collab_attachment_entity_refs SET entity_type = 'document', entity_id = ? WHERE entity_type = 'project' AND entity_id = ?",
    documentId,
    projectId,
  );
  tx.run(
    "UPDATE collab_revisions SET room_id = ?, entity_type = 'document', entity_id = ?, title = ? WHERE entity_type = 'project' AND entity_id = ?",
    formatDocumentBodyRoomId(documentId),
    documentId,
    title,
    projectId,
  );
}

/** The source and the migration marker commit with the new roots and their changes. */
export function moveProjectBodies(tx: SqliteExecutor, importDocument?: ImportDocument): string {
  const now = Date.now();
  const collab = tx.get("SELECT 1 FROM sqlite_master WHERE name = 'collab_revisions'");
  for (const raw of tx.all(
    "SELECT id, name, brief_markdown AS markdown FROM projects WHERE brief_markdown <> '' ORDER BY id",
  )) {
    const project = projectBody.parse(raw);
    if (!importDocument) throw new Error("Project migration requires the Documents module.");
    const document = importDocument(tx, project, now);
    if (collab) moveReferences(tx, project.id, document.id, project.name);
    appendChange(
      tx,
      { meta: "ws_meta", changes: "ws_changes" },
      {
        collection: "documents",
        op: "upsert",
        entityId: document.id,
        payload: document,
      },
      null,
      now,
    );
  }
  if (collab) {
    // A cleared body has no destination. Retire its archived blobs through the usual sweep.
    tx.exec(`
      DELETE FROM collab_attachment_entity_refs WHERE entity_type = 'project';
      INSERT OR IGNORE INTO collab_revision_deletions
        SELECT r2_key, entity_type, entity_id FROM collab_revisions
        WHERE entity_type = 'project' AND r2_key IS NOT NULL;
      DELETE FROM collab_revisions WHERE entity_type = 'project';
    `);
  }
  if (tx.get("SELECT 1 FROM sqlite_master WHERE name = 'document_backlinks'")) {
    tx.run("DELETE FROM document_backlinks WHERE source_type = 'project'");
  }
  // A first v9 store has already run the versioned history migration.
  return `
    UPDATE ws_changes SET payload = json_remove(payload, '$.briefMarkdown')
      WHERE collection = 'projects' AND op = 'upsert';
    UPDATE ws_mutations
      SET result_json = json_remove(result_json, '$.project.briefMarkdown'),
          changes_json = CASE WHEN json_type(changes_json) = 'array' THEN '[]' ELSE changes_json END
      WHERE mutation_type IN ('projects.create', 'projects.update', 'projects.delete', 'projects.restore');
    INSERT OR IGNORE INTO ws_alarms(owner, scheduled_at)
      SELECT 'collab:retire:' || room_id, 0 FROM ws_rooms WHERE entity_type = 'project';
    DELETE FROM ws_rooms WHERE entity_type = 'project';
    ALTER TABLE projects DROP COLUMN brief_markdown;
  `;
}

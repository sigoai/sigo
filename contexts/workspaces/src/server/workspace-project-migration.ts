import type { SqliteExecutor } from "@sigo/sqlite-store";
import { appendChange } from "@sigo/sync-store";

import { PROJECTS_COLLECTION, PROJECT_EVENTS_COLLECTION } from "../project-contract.ts";
import { projectColumns, readProjectEvents, readStoredProject } from "./workspace-project-rows.ts";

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
  for (const event of readProjectEvents(tx)) {
    if (event.kind !== "status" || (event.fromValue !== "planned" && event.toValue !== "planned"))
      continue;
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

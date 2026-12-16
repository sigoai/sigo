import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import type { SyncWriteContext } from "@sigo/sync-store";
import { z } from "zod";

import type { ExplainerSummary } from "./contract.ts";
import { explainerShareSchema, type ExplainerShare } from "./share-contract.ts";

export const SHARE_PROJECTION_ALARM = "workspace-sharing";

export const explainerSharingMigrations: NamespaceMigrationSet = {
  namespace: "explainer-sharing",
  prefix: "sharing_",
  migrations: [
    {
      version: 1,
      name: "create_shares",
      sql: `
        CREATE TABLE sharing_entries (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL UNIQUE,
          workspace_id TEXT NOT NULL,
          project_id TEXT
        );
        CREATE TABLE sharing_outbox (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id TEXT NOT NULL UNIQUE,
          workspace_id TEXT NOT NULL,
          payload TEXT
        );
      `,
    },
  ],
};

interface ShareProjectionPayload extends ExplainerShare {
  id: string;
  title: string;
  version: number;
  updatedAt: number;
}

const projectionPayloadSchema: z.ZodType<ShareProjectionPayload> = z.object({
  entryId: z.uuid(),
  workspaceId: z.string(),
  projectId: z.uuid().nullable(),
  id: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
});

const projectionRowSchema = z.object({
  sequence: z.number().int().positive(),
  entryId: z.uuid(),
  workspaceId: z.string(),
  payload: z.string().nullable(),
});

export interface ExplainerShareProjection {
  sequence: number;
  entryId: string;
  workspaceId: string;
  payload: ShareProjectionPayload | null;
}

export function readExplainerShare(tx: SqliteExecutor, id: string): ExplainerShare | null {
  const row = tx.get(
    "SELECT entry_id AS entryId, workspace_id AS workspaceId, project_id AS projectId FROM sharing_entries WHERE id = ?",
    id,
  );
  return row ? explainerShareSchema.parse(row) : null;
}

export function readExplainerShareTargets(
  tx: SqliteExecutor,
): { id: string; workspaceId: string }[] {
  return tx
    .all("SELECT id, workspace_id AS workspaceId FROM sharing_entries")
    .map((row) => z.object({ id: z.uuid(), workspaceId: z.string() }).parse(row));
}

export function saveExplainerShare(
  context: SyncWriteContext,
  summary: ExplainerSummary,
  share: ExplainerShare,
): void {
  context.tx.run(
    `INSERT INTO sharing_entries VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id`,
    summary.id,
    share.entryId,
    share.workspaceId,
    share.projectId,
  );
  enqueueProjection(context, share, { ...summary, ...share });
}

export function refreshExplainerShare(context: SyncWriteContext, summary: ExplainerSummary): void {
  const share = readExplainerShare(context.tx, summary.id);
  if (share) enqueueProjection(context, share, { ...summary, ...share });
}

export function stopExplainerShare(
  context: SyncWriteContext,
  id: string,
  share: ExplainerShare,
): void {
  context.tx.run("DELETE FROM sharing_entries WHERE id = ?", id);
  enqueueProjection(context, share, null);
}

function enqueueProjection(
  context: SyncWriteContext,
  share: ExplainerShare,
  payload: ExplainerShareProjection["payload"],
): void {
  context.tx.run("DELETE FROM sharing_outbox WHERE entry_id = ?", share.entryId);
  context.tx.run(
    "INSERT INTO sharing_outbox (entry_id, workspace_id, payload) VALUES (?, ?, ?)",
    share.entryId,
    share.workspaceId,
    payload === null ? null : JSON.stringify(payload),
  );
  context.scheduleAlarm(SHARE_PROJECTION_ALARM, context.now + 30_000);
}

export async function flushExplainerShareProjections(
  tx: SqliteExecutor,
  project: (projection: ExplainerShareProjection) => Promise<void>,
): Promise<boolean> {
  const rows = tx.all(
    "SELECT sequence, entry_id AS entryId, workspace_id AS workspaceId, payload FROM sharing_outbox ORDER BY sequence LIMIT 32",
  );
  for (const raw of rows) {
    const row = projectionRowSchema.parse(raw);
    try {
      await project({
        ...row,
        payload:
          row.payload === null
            ? null
            : projectionPayloadSchema.parse(JSON.parse(row.payload) as unknown),
      });
      tx.run("DELETE FROM sharing_outbox WHERE sequence = ?", row.sequence);
    } catch {
      // The authoritative transaction has committed. Its durable alarm retries the projection.
    }
  }
  return tx.get("SELECT sequence FROM sharing_outbox LIMIT 1") !== undefined;
}

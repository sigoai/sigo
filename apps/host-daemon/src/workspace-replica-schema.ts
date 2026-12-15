import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import { workspaceSchema, type Workspace, type WorkspaceRole } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { WorkspaceReplicaRead, WorkspaceReplicaReply } from "./workspace-replica-contract.ts";
import { outboxMigration, upgradeTaskOutbox } from "./workspace-replica-outbox.ts";
import { workspaceScopeKey, type WorkspaceReplicaScope } from "./workspace-replica-scope.ts";
import { taskProjectionMigration } from "./workspace-replica-tasks.ts";

export type WorkspaceCatalog = Extract<WorkspaceReplicaReply, { type: "catalog" }>;
export type ContentRead = Exclude<WorkspaceReplicaRead, { action: "catalog" | "select" }>;
export type SyncResult = "ok" | "unavailable" | "gap";
export type WorkspaceSyncMetadata = { key: string; role: WorkspaceRole };

export const replicaSchema: NamespaceMigrationSet = {
  namespace: "workspace_replica",
  prefix: "replica_",
  migrations: [
    {
      version: 1,
      name: "create_replica",
      sql: `
        CREATE TABLE replica_scopes (
          id TEXT PRIMARY KEY,
          service TEXT NOT NULL,
          synced_at INTEGER NOT NULL,
          default_id TEXT
        );
        CREATE TABLE replica_workspaces (
          scope_id TEXT NOT NULL REFERENCES replica_scopes(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, id)
        );
        CREATE TABLE replica_revoked_receipts (
          scope_id TEXT NOT NULL,
          receipt_id TEXT NOT NULL,
          PRIMARY KEY (scope_id, receipt_id)
        );
      `,
    },
    taskProjectionMigration,
    outboxMigration,
    {
      version: 4,
      name: "refresh_workspace_content_snapshot",
      sql: `
        ALTER TABLE replica_sync ADD COLUMN needs_content_snapshot INTEGER NOT NULL DEFAULT 0;
        UPDATE replica_sync SET needs_content_snapshot = 1;
      `,
    },
    {
      version: 5,
      name: "refresh_ordered_task_snapshot",
      sql: (tx) => {
        tx.run("ALTER TABLE replica_outbox ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
        upgradeTaskOutbox(tx);
        return `
          UPDATE replica_entities
          SET data = json_set(data, '$.sortKey',
            CASE WHEN json_extract(data, '$.parentTaskId') IS NOT NULL
              THEN printf('a%020dV', json_extract(data, '$.number')) END)
          WHERE collection = 'tasks';
          UPDATE replica_sync SET needs_content_snapshot = 1;
        `;
      },
    },
  ],
};

const jsonRow = z.string().transform((value, ctx): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid replica row." });
    return z.NEVER;
  }
});
const checkpointRow = z.object({ seq: z.number().int() });
const catalogRow = z.object({
  synced_at: z.number().int(),
  default_id: z.string().nullable(),
});
const workspaceRow = z.object({ data: jsonRow.pipe(workspaceSchema) });

export function parseCheckpointSeq(raw: unknown): number {
  return checkpointRow.parse(raw).seq;
}

export function parseCatalogRow(raw: unknown): {
  syncedAt: number;
  defaultId: string | null;
} {
  const { synced_at: syncedAt, default_id: defaultId } = catalogRow.parse(raw);
  return { syncedAt, defaultId };
}

export function parseWorkspaceData(raw: unknown): Workspace {
  return workspaceRow.parse(raw).data;
}

export function receiptRevoked(db: SqliteExecutor, scope: WorkspaceReplicaScope): boolean {
  return (
    scope.receiptId !== undefined &&
    db.get(
      "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ? AND receipt_id = ?",
      workspaceScopeKey(scope),
      scope.receiptId,
    ) !== undefined
  );
}

export function removeWorkspace(tx: SqliteExecutor, scope: string, workspaceId: string): boolean {
  const removed = tx.run(
    "DELETE FROM replica_workspaces WHERE scope_id = ? AND id = ?",
    scope,
    workspaceId,
  );
  tx.run(
    "UPDATE replica_scopes SET default_id = NULL WHERE id = ? AND default_id = ?",
    scope,
    workspaceId,
  );
  return removed.changes > 0;
}

export function readWorkspace(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
): Workspace | undefined {
  const raw = tx.get(
    "SELECT data FROM replica_workspaces WHERE scope_id = ? AND id = ?",
    scope,
    workspaceId,
  );
  return raw && workspaceRow.parse(raw).data;
}

export function updateWorkspace(
  tx: SqliteExecutor,
  scope: string,
  workspace: Workspace,
  { key, role }: WorkspaceSyncMetadata,
): void {
  const canInvite = role === "owner" || (role === "member" && workspace.membersCanInvite);
  tx.run(
    "UPDATE replica_workspaces SET data = ? WHERE scope_id = ? AND id = ?",
    JSON.stringify({ ...workspace, key, role, canInvite }),
    scope,
    workspace.id,
  );
}

import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  openNodeSqliteStore,
  runNamespaceMigrations,
  type SqliteExecutor,
} from "@sigo/sqlite-store";
import { workspaceSchema, type Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { WorkspaceReplicaReply } from "./workspace-replica-contract.ts";

export type OpenReplicaStore = typeof openNodeSqliteStore;
type WorkspaceCatalog = Extract<WorkspaceReplicaReply, { type: "catalog" }>;

export interface WorkspaceReplicaScope {
  readonly service: string;
  readonly accountId: string;
  readonly receiptId?: string;
}

export function workspaceScopeKey({ service, accountId }: WorkspaceReplicaScope): string {
  return JSON.stringify([service, accountId]);
}

const dbFileName = "workspace-replica.sqlite";

const schema = {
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
const catalogRow = z.object({ synced_at: z.number().int(), default_id: z.string().nullable() });
const workspaceRow = z.object({ data: jsonRow.pipe(workspaceSchema) });

function receiptRevoked(db: SqliteExecutor, scope: WorkspaceReplicaScope) {
  return (
    scope.receiptId !== undefined &&
    db.get(
      "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ? AND receipt_id = ?",
      workspaceScopeKey(scope),
      scope.receiptId,
    ) !== undefined
  );
}

export interface WorkspaceReplicaStore {
  close(): void;
  services(): string[];
  receiptRevoked(scope: WorkspaceReplicaScope): boolean;
  catalog(scope: WorkspaceReplicaScope): WorkspaceCatalog | undefined;
  saveCatalog(scope: WorkspaceReplicaScope, rows: readonly Workspace[]): boolean;
  select(scope: WorkspaceReplicaScope, entryId: string): boolean;
  forget(scope: WorkspaceReplicaScope): void;
}

export function openWorkspaceReplicaStore(
  stateDirectory: string,
  openStore: OpenReplicaStore = openNodeSqliteStore,
): WorkspaceReplicaStore {
  const db = openStore(join(stateDirectory, dbFileName), { privateDir: true });
  try {
    db.exec("PRAGMA secure_delete = ON");
    db.transaction(() => runNamespaceMigrations(db, [schema]));
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    close: () => db.close(),
    services(): string[] {
      const row = z.object({ service: z.string() });
      return db
        .all("SELECT DISTINCT service FROM replica_scopes")
        .map((raw) => row.parse(raw).service);
    },
    receiptRevoked: (scope: WorkspaceReplicaScope) => receiptRevoked(db, scope),
    catalog(scope: WorkspaceReplicaScope): WorkspaceCatalog | undefined {
      const id = workspaceScopeKey(scope);
      const raw = db.get("SELECT synced_at, default_id FROM replica_scopes WHERE id = ?", id);
      if (!raw || receiptRevoked(db, scope)) return undefined;
      const { synced_at: syncedAt, default_id: defaultId } = catalogRow.parse(raw);
      const workspaces = db
        .all("SELECT data FROM replica_workspaces WHERE scope_id = ? ORDER BY id", id)
        .map((item) => workspaceRow.parse(item).data);
      return {
        type: "catalog",
        workspaces,
        defaultId,
        cache: { syncedAt, ageMs: Math.max(0, Date.now() - syncedAt) },
      };
    },
    saveCatalog(scope: WorkspaceReplicaScope, rows: readonly Workspace[]) {
      const id = workspaceScopeKey(scope);
      return db.transaction((tx) => {
        if (receiptRevoked(tx, scope)) return false;
        tx.run(
          `INSERT INTO replica_scopes (id, service, synced_at) VALUES (?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET synced_at = excluded.synced_at`,
          id,
          scope.service,
          Date.now(),
        );
        const retained = new Set(rows.map((row) => row.id));
        const rowId = z.object({ id: z.string() });
        for (const row of tx.all("SELECT id FROM replica_workspaces WHERE scope_id = ?", id)) {
          const current = rowId.parse(row).id;
          if (!retained.has(current)) {
            tx.run("DELETE FROM replica_workspaces WHERE scope_id = ? AND id = ?", id, current);
            tx.run(
              "UPDATE replica_scopes SET default_id = NULL WHERE id = ? AND default_id = ?",
              id,
              current,
            );
          }
        }
        for (const row of rows) {
          tx.run(
            `INSERT INTO replica_workspaces (scope_id, id, data) VALUES (?, ?, ?)
             ON CONFLICT (scope_id, id) DO UPDATE SET data = excluded.data`,
            id,
            row.id,
            JSON.stringify(row),
          );
        }
        return true;
      });
    },
    select(scope: WorkspaceReplicaScope, entryId: string) {
      const id = workspaceScopeKey(scope);
      return db.transaction((tx) => {
        if (receiptRevoked(tx, scope)) return false;
        return (
          tx.run(
            `UPDATE replica_scopes SET default_id = ? WHERE id = ?
           AND EXISTS (SELECT 1 FROM replica_workspaces WHERE scope_id = ? AND id = ?)`,
            entryId,
            id,
            id,
            entryId,
          ).changes === 1
        );
      });
    },
    forget(scope: WorkspaceReplicaScope) {
      const id = workspaceScopeKey(scope);
      db.transaction((tx) => {
        if (scope.receiptId !== undefined) {
          tx.run(
            "INSERT OR IGNORE INTO replica_revoked_receipts (scope_id, receipt_id) VALUES (?, ?)",
            id,
            scope.receiptId,
          );
        }
        tx.run("DELETE FROM replica_scopes WHERE id = ?", id);
      });
      // Reclaim prior journal frames containing the purged scope.
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    },
  };
}

export function forgetStoppedWorkspaceReplica(
  stateDirectory: string,
  scope: WorkspaceReplicaScope,
  openStore?: OpenReplicaStore,
): void {
  if (!existsSync(join(stateDirectory, dbFileName))) return;
  const store = openWorkspaceReplicaStore(stateDirectory, openStore);
  try {
    store.forget(scope);
  } finally {
    store.close();
  }
}

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  openNodeSqliteStore,
  runNamespaceMigrations,
  type SqliteExecutor,
} from "@sigo/sqlite-store";
import { taskProjectProgress } from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { z } from "zod";

import type { ReplicaMutation, WorkspaceReplicaReply } from "./workspace-replica-contract.ts";
import { readProjectedDocuments } from "./workspace-replica-documents.ts";
import {
  applyReplicaChange,
  upsertReplicaEntity,
  type ReplicaChange,
  type ReplicaEntity,
} from "./workspace-replica-entities.ts";
import {
  beginMutationAttempt,
  enqueueMutation,
  finishMutation,
  mutationOutcome,
  nextMutation,
  pruneMutations,
  type MutationOutcome,
  type OutboxEntry,
} from "./workspace-replica-outbox.ts";
import { readProjectedProjects } from "./workspace-replica-projects.ts";
import {
  parseCatalogRow,
  parseCheckpointSeq,
  parseWorkspaceData,
  readWorkspace,
  receiptRevoked,
  removeWorkspace,
  replicaSchema as schema,
  updateWorkspace,
  type ContentRead,
  type SyncResult,
  type WorkspaceCatalog,
  type WorkspaceSyncMetadata,
} from "./workspace-replica-schema.ts";
import {
  replicaDatabaseFile,
  workspaceScopeKey,
  type WorkspaceReplicaScope,
} from "./workspace-replica-scope.ts";
import {
  readProjectedTasks,
  readTaskCheckpoint,
  writeTaskCheckpoint,
} from "./workspace-replica-tasks.ts";

export { workspaceScopeKey, type WorkspaceReplicaScope } from "./workspace-replica-scope.ts";

export type OpenReplicaStore = typeof openNodeSqliteStore;

export interface WorkspaceReplicaStore {
  close(): void;
  services(): string[];
  pendingServices(): string[];
  receiptRevoked(scope: WorkspaceReplicaScope): boolean;
  catalog(scope: WorkspaceReplicaScope): WorkspaceCatalog | undefined;
  saveCatalog(scope: WorkspaceReplicaScope, rows: readonly Workspace[]): boolean;
  select(scope: WorkspaceReplicaScope, entryId: string): boolean;
  removeWorkspace(scope: WorkspaceReplicaScope, workspaceId: string): void;
  checkpoint(scope: WorkspaceReplicaScope, workspaceId: string): number | undefined;
  applySnapshot(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    seq: number,
    entries: readonly ReplicaEntity[],
    metadata: WorkspaceSyncMetadata,
  ): SyncResult;
  applyDelta(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    seq: number,
    change: ReplicaChange | undefined,
  ): SyncResult;
  confirmSync(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    metadata: WorkspaceSyncMetadata,
    seq?: number,
  ): SyncResult;
  readContent(scope: WorkspaceReplicaScope, input: ContentRead): WorkspaceReplicaReply;
  enqueue(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    mutation: ReplicaMutation,
  ): "ok" | "unavailable" | "guest";
  nextMutation(scope: WorkspaceReplicaScope): OutboxEntry | undefined;
  beginAttempt(scope: WorkspaceReplicaScope, entry: OutboxEntry): boolean;
  finishMutation(
    scope: WorkspaceReplicaScope,
    entry: OutboxEntry,
    result: Exclude<MutationOutcome, { status: "pending" }>,
  ): void;
  outcome(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    mutationId: string,
  ): MutationOutcome | undefined;
  forget(scope: WorkspaceReplicaScope): void;
}

export function checkReplicaStorage(openStore: OpenReplicaStore = openNodeSqliteStore): string {
  const db = openStore(":memory:");
  try {
    runNamespaceMigrations(db, [schema]);
    return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
  } finally {
    db.close();
  }
}

export function openWorkspaceReplicaStore(
  stateDirectory: string,
  openStore: OpenReplicaStore = openNodeSqliteStore,
): WorkspaceReplicaStore {
  const db = openStore(join(stateDirectory, replicaDatabaseFile), { privateDir: true });
  try {
    db.exec("PRAGMA secure_delete = ON");
    db.transaction(() => runNamespaceMigrations(db, [schema]));
  } catch (error) {
    db.close();
    throw error;
  }

  function update<T>(
    scope: WorkspaceReplicaScope,
    workspaceId: string,
    apply: (tx: SqliteExecutor, scopeId: string, workspace: Workspace) => T,
  ): T | "unavailable" {
    return db.transaction((tx) => {
      if (receiptRevoked(tx, scope)) return "unavailable";
      const id = workspaceScopeKey(scope);
      const workspace = readWorkspace(tx, id, workspaceId);
      return workspace ? apply(tx, id, workspace) : "unavailable";
    });
  }

  return {
    close: () => db.close(),
    services(): string[] {
      const row = z.object({ service: z.string() });
      return db
        .all("SELECT DISTINCT service FROM replica_scopes")
        .map((raw) => row.parse(raw).service);
    },
    pendingServices(): string[] {
      const row = z.object({ service: z.string() });
      return db
        .all(
          `SELECT DISTINCT scope.service
           FROM replica_scopes AS scope
           WHERE EXISTS (
             SELECT 1
             FROM replica_outbox AS item
             WHERE item.scope_id = scope.id AND item.finished_at IS NULL
           )`,
        )
        .map((raw) => row.parse(raw).service);
    },
    receiptRevoked: (scope: WorkspaceReplicaScope) => receiptRevoked(db, scope),
    catalog(scope: WorkspaceReplicaScope): WorkspaceCatalog | undefined {
      const id = workspaceScopeKey(scope);
      const raw = db.get("SELECT synced_at, default_id FROM replica_scopes WHERE id = ?", id);
      if (!raw || receiptRevoked(db, scope)) return undefined;
      const { syncedAt, defaultId } = parseCatalogRow(raw);
      const workspaces = db
        .all("SELECT data FROM replica_workspaces WHERE scope_id = ? ORDER BY id", id)
        .map((item) => parseWorkspaceData(item));
      return {
        type: "catalog",
        workspaces,
        defaultId,
        cache: { syncedAt, ageMs: Math.max(0, Date.now() - syncedAt) },
      };
    },
    saveCatalog(scope: WorkspaceReplicaScope, rows: readonly Workspace[]) {
      const id = workspaceScopeKey(scope);
      let removed = false;
      const saved = db.transaction((tx) => {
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
            removeWorkspace(tx, id, current);
            removed = true;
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
      if (removed) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      return saved;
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
    removeWorkspace(scope, workspaceId) {
      const removed = db.transaction(
        (tx) =>
          !receiptRevoked(tx, scope) && removeWorkspace(tx, workspaceScopeKey(scope), workspaceId),
      );
      if (removed) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    },
    checkpoint(scope, workspaceId) {
      if (receiptRevoked(db, scope)) return;
      const checkpoint = db.get(
        `SELECT seq FROM replica_sync
         WHERE scope_id = ? AND workspace_id = ? AND needs_content_snapshot = 0`,
        workspaceScopeKey(scope),
        workspaceId,
      );
      return checkpoint && parseCheckpointSeq(checkpoint);
    },
    applySnapshot(scope, workspaceId, seq, entries, metadata) {
      return update(scope, workspaceId, (tx, id, workspace) => {
        writeTaskCheckpoint(tx, id, workspaceId, seq);
        tx.run(
          "UPDATE replica_sync SET needs_content_snapshot = 0 WHERE scope_id = ? AND workspace_id = ?",
          id,
          workspaceId,
        );
        tx.run(
          "DELETE FROM replica_entities WHERE scope_id = ? AND workspace_id = ?",
          id,
          workspaceId,
        );
        for (const entry of entries) upsertReplicaEntity(tx, id, workspaceId, entry);
        updateWorkspace(tx, id, workspace, metadata);
        return "ok";
      });
    },
    applyDelta(scope, workspaceId, seq, change) {
      return update(scope, workspaceId, (tx, id) => {
        const previous = readTaskCheckpoint(tx, id, workspaceId);
        if (!previous || seq > previous.seq + 1) return "gap";
        if (seq <= previous.seq) return "ok";
        applyReplicaChange(tx, id, workspaceId, change);
        writeTaskCheckpoint(tx, id, workspaceId, seq);
        return "ok";
      });
    },
    confirmSync(scope, workspaceId, metadata, seq) {
      return update(scope, workspaceId, (tx, id, workspace) => {
        if (seq !== undefined) {
          if (readTaskCheckpoint(tx, id, workspaceId)?.seq !== seq) return "gap";
          writeTaskCheckpoint(tx, id, workspaceId, seq);
        }
        updateWorkspace(tx, id, workspace, metadata);
        return "ok";
      });
    },
    readContent(scope, input) {
      const id = workspaceScopeKey(scope);
      const workspace = !receiptRevoked(db, scope) && readWorkspace(db, id, input.id);
      if (!workspace)
        return {
          type: "error",
          code: "usage",
          message: "That Workspace is unavailable in the replica.",
        };
      const checkpoint = readTaskCheckpoint(db, id, workspace.id);
      if (!checkpoint)
        return {
          type: "error",
          code: "sync_pending",
          message: "The Workspace replica is waiting for its first synchronization.",
        };
      if (input.action === "document_list" || input.action === "document_view") {
        return (
          readProjectedDocuments(db, id, workspace, checkpoint, input) ?? {
            type: "error",
            code: "usage",
            message: "No Document matches that reference.",
          }
        );
      }
      if (input.action === "project_list" || input.action === "project_view") {
        const result = readProjectedProjects(db, id, scope.accountId, workspace, checkpoint, input);
        if (!result)
          return {
            type: "error",
            code: "usage",
            message: "No unique Project matches that reference. Use a Project ID from the list.",
          };
        if (result.type === "project_list") return result;
        const detail = readProjectedTasks(db, id, scope.accountId, workspace, checkpoint, {
          action: "task_list",
          id: workspace.id,
          filters: {},
        });
        return detail?.type === "task_list"
          ? {
              ...result,
              progress: taskProjectProgress(result.project.id, detail.tasks, detail.statuses),
            }
          : result;
      }
      return (
        readProjectedTasks(db, id, scope.accountId, workspace, checkpoint, input) ?? {
          type: "error",
          code: "usage",
          message: "No Task matches that reference.",
        }
      );
    },
    enqueue(scope, workspaceId, mutation) {
      return update(scope, workspaceId, (tx, id, workspace) => {
        if (workspace.role === "guest") return "guest";
        pruneMutations(tx, id);
        enqueueMutation(tx, id, workspaceId, mutation);
        return "ok";
      });
    },
    nextMutation(scope) {
      if (receiptRevoked(db, scope)) return;
      return nextMutation(db, workspaceScopeKey(scope));
    },
    beginAttempt(scope, entry) {
      return (
        update(scope, entry.workspace_id, (tx, id, workspace) => {
          if (workspace.role === "guest") {
            finishMutation(tx, id, entry, { status: "rejected", code: "usage" });
            return false;
          }
          return beginMutationAttempt(tx, id, entry);
        }) === true
      );
    },
    finishMutation(scope, entry, result) {
      update(scope, entry.workspace_id, (tx, id) => {
        finishMutation(tx, id, entry, result);
      });
    },
    outcome(scope, workspaceId, mutationId) {
      if (receiptRevoked(db, scope)) return;
      return mutationOutcome(db, workspaceScopeKey(scope), workspaceId, mutationId);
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
  if (!existsSync(join(stateDirectory, replicaDatabaseFile))) return;
  const store = openWorkspaceReplicaStore(stateDirectory, openStore);
  try {
    store.forget(scope);
  } finally {
    store.close();
  }
}

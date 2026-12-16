//! SQLite WAL store for the Workspace replica (`workspace-replica.sqlite`), built on `sigo-store`
//! with a single dedicated writer thread, `query_only` reader pool, explicit `cache_size`,
//! `PRAGMA secure_delete = ON`, and chunked snapshot staging for low peak memory.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};
use sigo_store::{
    Migration, SchemaPlan, SqliteStore, StoreConfig, StoreError, open_query_only_existing,
};

use super::projects::{
    CREATE_PROJECT_MUTATION, DELETE_PROJECT_MUTATION, ProjectOverlay, ProjectProgress,
    RESTORE_PROJECT_MUTATION, UPDATE_PROJECT_MUTATION, WorkspaceProject, apply_project_overlay,
    can_restore_project, create_workspace_project_from_payload, matching_workspace_projects,
    sort_workspace_projects, task_project_progress, update_fields_from_payload,
};
use super::sort_key::{
    LEGACY_TASK_MOVE_MESSAGE, UpgradedOutboxMutation, upgrade_workspace_outbox_mutation,
};
use super::types::{
    CREATE_TASK_MUTATION, CacheInfo, DOCUMENTS_COLLECTION, MOVE_TASK_MUTATION, MutationOutcome,
    OutboxEntry, PROJECTS_COLLECTION, REPLICA_DATABASE_FILE, ReplicaChange, ReplicaEntity,
    ReplicaMutation, TASK_COMMENTS_COLLECTION, TASK_STATUSES_COLLECTION, TASKS_COLLECTION,
    TaskComment, TaskFilters, TaskProjectContext, TaskRow, TaskStatusCategory, TaskStatusRow,
    UPDATE_TASK_MUTATION, WorkspaceDocument, WorkspaceDocumentListItem, WorkspaceReplicaScope,
    WorkspaceSyncMetadata, effective_task_project_id, format_task_identifier,
    optimistic_task_comments, optimistic_task_rows, queued_documents, select_task_rows,
};

fn invalid_data(msg: String) -> StoreError {
    StoreError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, msg))
}

const MIG_1_CREATE_REPLICA: Migration = Migration {
    version: 1,
    name: "create_replica",
    sql: "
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
    ",
};

const MIG_2_REPLICATE_TASKS: Migration = Migration {
    version: 2,
    name: "replicate_tasks",
    sql: "
        CREATE TABLE replica_sync (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          synced_at INTEGER NOT NULL,
          PRIMARY KEY (scope_id, workspace_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
        CREATE TABLE replica_entities (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_sync(scope_id, workspace_id)
            ON DELETE CASCADE
        );
        CREATE INDEX replica_entity_number
          ON replica_entities(scope_id, workspace_id, collection, number);
    ",
};

const MIG_3_QUEUE_MUTATIONS: Migration = Migration {
    version: 3,
    name: "queue_workspace_mutations",
    sql: "
        CREATE TABLE replica_outbox (
          position INTEGER PRIMARY KEY AUTOINCREMENT,
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          mutation_id TEXT NOT NULL,
          mutation TEXT NOT NULL,
          queued_at INTEGER NOT NULL,
          first_attempt_at INTEGER,
          ack_seq INTEGER,
          result TEXT,
          error_code TEXT,
          finished_at INTEGER,
          UNIQUE (scope_id, workspace_id, mutation_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
        CREATE INDEX replica_outbox_pending ON replica_outbox(scope_id, position)
          WHERE finished_at IS NULL;
    ",
};

const MIG_4_REFRESH_CONTENT_SNAPSHOT: Migration = Migration {
    version: 4,
    name: "refresh_workspace_content_snapshot",
    sql: "
        ALTER TABLE replica_sync ADD COLUMN needs_content_snapshot INTEGER NOT NULL DEFAULT 0;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

const MIG_5_STAGE_SNAPSHOTS: Migration = Migration {
    version: 5,
    name: "stage_workspace_snapshots",
    sql: "
        CREATE TABLE replica_snapshot_staging (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
    ",
};

const MIG_6_REFRESH_ORDERED_TASK_SNAPSHOT: Migration = Migration {
    version: 6,
    name: "refresh_ordered_task_snapshot",
    sql: "
        ALTER TABLE replica_outbox ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
        UPDATE replica_entities
        SET data = json_set(data, '$.sortKey',
          CASE WHEN json_extract(data, '$.parentTaskId') IS NOT NULL
            THEN printf('a%020dV', COALESCE(json_extract(data, '$.number'), 0)) END)
        WHERE collection = 'tasks' AND json_extract(data, '$.sortKey') IS NULL;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

pub const REPLICA_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "workspace_replica",
    migrations: &[
        MIG_1_CREATE_REPLICA,
        MIG_2_REPLICATE_TASKS,
        MIG_3_QUEUE_MUTATIONS,
        MIG_4_REFRESH_CONTENT_SNAPSHOT,
        MIG_5_STAGE_SNAPSHOTS,
        MIG_6_REFRESH_ORDERED_TASK_SNAPSHOT,
    ],
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncResult {
    Ok,
    Unavailable,
    Gap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueResult {
    Ok,
    Unavailable,
    Guest,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSnapshot {
    pub workspaces: Vec<Workspace>,
    pub default_id: Option<String>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskListSnapshot {
    pub workspace: Workspace,
    pub tasks: Vec<TaskRow>,
    pub statuses: Vec<TaskStatusRow>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskViewSnapshot {
    pub workspace: Workspace,
    pub task: TaskRow,
    pub status: Option<TaskStatusRow>,
    pub comments: Vec<TaskComment>,
    pub project: Option<TaskProjectContext>,
    pub content_trust: String,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentListSnapshot {
    pub workspace: Workspace,
    pub documents: Vec<WorkspaceDocumentListItem>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentViewSnapshot {
    pub workspace: Workspace,
    pub document: WorkspaceDocument,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectListSnapshot {
    pub workspace: Workspace,
    pub projects: Vec<WorkspaceProject>,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProjectViewSnapshot {
    pub workspace: Workspace,
    pub project: WorkspaceProject,
    pub progress: ProjectProgress,
    pub cache: CacheInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadContentError {
    WorkspaceUnavailable,
    SyncPending,
    TaskNotFound,
    DocumentNotFound,
    ProjectNotFound,
}

pub fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Checks whether `workspace-replica.sqlite` already exists and has pending outbox services
/// without creating the database or spawning a writer thread.
pub fn pending_services_if_exists(state_dir: &Path) -> Vec<String> {
    let db_path = state_dir.join(REPLICA_DATABASE_FILE);
    if !db_path.exists() {
        return Vec::new();
    }
    let Ok(conn) = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)) else {
        return Vec::new();
    };
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'replica_outbox'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return Vec::new();
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT DISTINCT scope.service
         FROM replica_scopes AS scope
         WHERE EXISTS (
           SELECT 1
           FROM replica_outbox AS item
           WHERE item.scope_id = scope.id AND item.finished_at IS NULL
         )",
    ) else {
        return Vec::new();
    };
    stmt.query_map([], |row| row.get::<_, String>(0))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
}

/// Thread-safe handle to `workspace-replica.sqlite` backed by `sigo_store::SqliteStore`.
#[derive(Clone)]
pub struct WorkspaceReplicaStore {
    store: SqliteStore,
}

impl WorkspaceReplicaStore {
    pub fn open(state_dir: &Path) -> Result<Self, StoreError> {
        let db_path = state_dir.join(REPLICA_DATABASE_FILE);
        let config = StoreConfig {
            writer_cache_size_kib: -2048,
            reader_cache_size_kib: -1024,
            reader_pool_size: 2,
            busy_timeout: Duration::from_secs(5),
            writer_stack_size: 256 * 1024,
        };
        let store = SqliteStore::open(&db_path, Some(&REPLICA_SCHEMA_PLAN), config)?;
        store.write(|conn| {
            conn.execute_batch("PRAGMA secure_delete = ON;")?;
            upgrade_task_outbox_tx(conn)?;
            Ok(())
        })?;
        Ok(Self { store })
    }

    pub fn close(&self) {
        self.store.close();
    }

    pub fn pending_services(&self) -> Result<Vec<String>, StoreError> {
        self.store.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT DISTINCT scope.service
                 FROM replica_scopes AS scope
                 WHERE EXISTS (
                   SELECT 1
                   FROM replica_outbox AS item
                   WHERE item.scope_id = scope.id AND item.finished_at IS NULL
                 )",
            )?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn receipt_revoked(&self, scope: &WorkspaceReplicaScope) -> Result<bool, StoreError> {
        let Some(ref receipt_id) = scope.receipt_id else {
            return Ok(false);
        };
        let scope_id = scope.scope_key();
        let receipt_id = receipt_id.clone();
        self.store
            .read(|conn| is_receipt_revoked(conn, &scope_id, Some(&receipt_id)))
    }

    pub fn catalog(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Option<CatalogSnapshot>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let row: Option<(i64, Option<String>)> = conn
                .query_row(
                    "SELECT synced_at, default_id FROM replica_scopes WHERE id = ?1",
                    params![scope_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((synced_at, default_id)) = row else {
                return Ok(None);
            };
            let mut stmt = conn
                .prepare("SELECT data FROM replica_workspaces WHERE scope_id = ?1 ORDER BY id")?;
            let rows = stmt.query_map(params![scope_id], |r| r.get::<_, String>(0))?;
            let mut workspaces = Vec::new();
            for raw in rows {
                let text = raw?;
                let ws: Workspace = serde_json::from_str(&text)
                    .map_err(|err| invalid_data(format!("invalid workspace row: {err}")))?;
                workspaces.push(ws);
            }
            let age_ms = (now_unix_ms() - synced_at).max(0);
            Ok(Some(CatalogSnapshot {
                workspaces,
                default_id,
                cache: CacheInfo { synced_at, age_ms },
            }))
        })
    }

    pub fn save_catalog(
        &self,
        scope: &WorkspaceReplicaScope,
        rows: Vec<Workspace>,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let service = scope.service.clone();
        let receipt_id = scope.receipt_id.clone();
        self.store.write(move |conn| {
            let mut removed = false;
            let saved = {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                    false
                } else {
                    tx.execute(
                        "INSERT INTO replica_scopes (id, service, synced_at) VALUES (?1, ?2, ?3)
                         ON CONFLICT (id) DO UPDATE SET synced_at = excluded.synced_at",
                        params![scope_id, service, now_unix_ms()],
                    )?;
                    let retained: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect();
                    let existing_ids: Vec<String> = {
                        let mut stmt =
                            tx.prepare("SELECT id FROM replica_workspaces WHERE scope_id = ?1")?;
                        let mapped =
                            stmt.query_map(params![scope_id], |r| r.get::<_, String>(0))?;
                        let mut ids = Vec::new();
                        for id in mapped {
                            ids.push(id?);
                        }
                        ids
                    };
                    for current in existing_ids {
                        if !retained.contains(current.as_str())
                            && remove_workspace_tx(&tx, &scope_id, &current)?
                        {
                            removed = true;
                        }
                    }
                    let mut upsert_stmt = tx.prepare(
                        "INSERT INTO replica_workspaces (scope_id, id, data) VALUES (?1, ?2, ?3)
                         ON CONFLICT (scope_id, id) DO UPDATE SET data = excluded.data",
                    )?;
                    for row in &rows {
                        let data = serde_json::to_string(row)
                            .map_err(|err| invalid_data(format!("serialize workspace: {err}")))?;
                        upsert_stmt.execute(params![scope_id, row.id, data])?;
                    }
                    drop(upsert_stmt);
                    tx.commit()?;
                    true
                }
            };
            if removed {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            }
            Ok(saved)
        })
    }

    pub fn select(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(false);
            }
            let changed = tx.execute(
                "UPDATE replica_scopes SET default_id = ?1 WHERE id = ?2
                 AND EXISTS (SELECT 1 FROM replica_workspaces WHERE scope_id = ?2 AND id = ?1)",
                params![workspace_id, scope_id],
            )?;
            tx.commit()?;
            Ok(changed == 1)
        })
    }

    pub fn remove_workspace(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let removed = {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                    false
                } else {
                    let changed = remove_workspace_tx(&tx, &scope_id, &workspace_id)?;
                    tx.commit()?;
                    changed
                }
            };
            if removed {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            }
            Ok(())
        })
    }

    pub fn checkpoint(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<Option<i64>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let seq: Option<i64> = conn
                .query_row(
                    "SELECT seq FROM replica_sync
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND needs_content_snapshot = 0",
                    params![scope_id, workspace_id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(seq)
        })
    }

    /// Clears any prior staged rows for `(scope, workspace_id)` before streaming snapshot chunks.
    pub fn begin_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.commit()?;
            Ok(SyncResult::Ok)
        })
    }

    /// Writes a bounded chunk of snapshot entities into `replica_snapshot_staging` so large
    /// snapshots never accumulate in Rust heap memory.
    pub fn stage_snapshot_chunk(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        entries: Vec<ReplicaEntity>,
    ) -> Result<SyncResult, StoreError> {
        if entries.is_empty() {
            return Ok(SyncResult::Ok);
        }
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            let mut stmt = tx.prepare(
                "INSERT INTO replica_snapshot_staging (scope_id, workspace_id, collection, id, number, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
                   SET number = excluded.number, data = excluded.data",
            )?;
            for entry in entries {
                stmt.execute(params![
                    scope_id,
                    workspace_id,
                    entry.collection,
                    entry.id,
                    entry.number,
                    entry.data_json,
                ])?;
            }
            drop(stmt);
            tx.commit()?;
            Ok(SyncResult::Ok)
        })
    }

    /// Atomically swaps staged snapshot rows into `replica_entities` and advances the checkpoint.
    pub fn commit_staged_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(SyncResult::Unavailable);
            };
            write_task_checkpoint(&tx, &scope_id, &workspace_id, seq)?;
            tx.execute(
                "UPDATE replica_sync SET needs_content_snapshot = 0
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "DELETE FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
                 SELECT scope_id, workspace_id, collection, id, number, data
                 FROM replica_snapshot_staging
                 WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            tx.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
            tx.commit()?;
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
            Ok(SyncResult::Ok)
        })
    }

    /// Cleans up aborted snapshot staging rows.
    pub fn abort_snapshot_staging(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            conn.execute(
                "DELETE FROM replica_snapshot_staging WHERE scope_id = ?1 AND workspace_id = ?2",
                params![scope_id, workspace_id],
            )?;
            Ok(())
        })
    }

    /// Applies an entire snapshot in bounded chunks (for tests and HTTP snapshot pulls).
    pub fn apply_snapshot(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        entries: Vec<ReplicaEntity>,
        metadata: WorkspaceSyncMetadata,
    ) -> Result<SyncResult, StoreError> {
        const CHUNK_SIZE: usize = 250;
        let begin = self.begin_snapshot_staging(scope, workspace_id)?;
        if begin != SyncResult::Ok {
            return Ok(begin);
        }
        let mut iter = entries.into_iter();
        loop {
            let chunk: Vec<ReplicaEntity> = iter.by_ref().take(CHUNK_SIZE).collect();
            if chunk.is_empty() {
                break;
            }
            let staged = self.stage_snapshot_chunk(scope, workspace_id, chunk)?;
            if staged != SyncResult::Ok {
                let _ = self.abort_snapshot_staging(scope, workspace_id);
                return Ok(staged);
            }
        }
        self.commit_staged_snapshot(scope, workspace_id, seq, metadata)
    }

    pub fn apply_delta(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        seq: i64,
        change: Option<ReplicaChange>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(SyncResult::Unavailable);
            }
            let Some((prev_seq, _)) = read_task_checkpoint(&tx, &scope_id, &workspace_id)? else {
                return Ok(SyncResult::Gap);
            };
            if seq > prev_seq + 1 {
                return Ok(SyncResult::Gap);
            }
            if seq <= prev_seq {
                return Ok(SyncResult::Ok);
            }
            if let Some(ch) = change {
                apply_replica_change_tx(&tx, &scope_id, &workspace_id, &ch)?;
            }
            write_task_checkpoint(&tx, &scope_id, &workspace_id, seq)?;
            tx.commit()?;
            Ok(SyncResult::Ok)
        })
    }

    pub fn confirm_sync(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        metadata: WorkspaceSyncMetadata,
        seq: Option<i64>,
    ) -> Result<SyncResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(SyncResult::Unavailable);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(SyncResult::Unavailable);
            };
            if let Some(expected_seq) = seq {
                let current = read_task_checkpoint(&tx, &scope_id, &workspace_id)?;
                if current.map(|(s, _)| s) != Some(expected_seq) {
                    return Ok(SyncResult::Gap);
                }
                write_task_checkpoint(&tx, &scope_id, &workspace_id, expected_seq)?;
            }
            update_workspace_metadata(&tx, &scope_id, &workspace, &metadata)?;
            tx.commit()?;
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
            Ok(SyncResult::Ok)
        })
    }

    pub fn read_task_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        filters: &TaskFilters,
    ) -> Result<Result<TaskListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let filters = filters.clone();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let overlay = if workspace.role == WorkspaceRole::Guest {
                Vec::new()
            } else {
                read_mutation_overlay(conn, &scope_id, &workspace.id, seq)?
            };
            let statuses = read_task_statuses(conn, &scope_id, &workspace.id)?;
            let raw_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
            let projected = optimistic_task_rows(raw_tasks, &statuses, &overlay, &account_id);
            let effective_rows = if projected.iter().any(|t| t.parent_task_id.is_some()) {
                let by_id: HashMap<String, TaskRow> = projected
                    .iter()
                    .map(|t| (t.id.clone(), t.clone()))
                    .collect();
                let mut rows = Vec::with_capacity(projected.len());
                for mut task in projected {
                    if task.parent_task_id.is_some() {
                        task.project_id =
                            effective_task_project_id(&task, |id| by_id.get(id).cloned());
                    }
                    rows.push(task);
                }
                rows
            } else {
                projected
            };
            let selected = select_task_rows(effective_rows, &statuses, &filters, &account_id);
            Ok(Ok(TaskListSnapshot {
                workspace,
                tasks: selected,
                statuses,
                cache,
            }))
        })
    }

    pub fn read_task_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        number: Option<i64>,
        task_id: Option<&str>,
    ) -> Result<Result<TaskViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let task_id = task_id.map(ToOwned::to_owned);
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let overlay = if workspace.role == WorkspaceRole::Guest {
                Vec::new()
            } else {
                read_mutation_overlay(conn, &scope_id, &workspace.id, seq)?
            };
            let statuses = read_task_statuses(conn, &scope_id, &workspace.id)?;

            let base_raw: Option<String> = if let Some(ref id) = task_id {
                conn.query_row(
                    "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                    params![scope_id, workspace.id, TASKS_COLLECTION, id],
                    |r| r.get(0),
                )
                .optional()?
            } else if let Some(num) = number {
                conn.query_row(
                    "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND number = ?4",
                    params![scope_id, workspace.id, TASKS_COLLECTION, num],
                    |r| r.get(0),
                )
                .optional()?
            } else {
                None
            };
            let base = match base_raw {
                Some(raw) => Some(parse_replica_task(&workspace, &raw)?),
                None => None,
            };

            let target_id = base
                .as_ref()
                .map(|t| t.id.clone())
                .or_else(|| task_id.clone())
                .or_else(|| {
                    let target_num = number?;
                    overlay.iter().find_map(|entry| {
                        let res = entry.result.as_ref()?;
                        let confirmed_num = res.pointer("/task/number").and_then(Value::as_i64)?;
                        if confirmed_num == target_num {
                            res.pointer("/task/id")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned)
                        } else {
                            None
                        }
                    })
                });
            let Some(target_id) = target_id else {
                return Ok(Err(ReadContentError::TaskNotFound));
            };

            let needs_tree = overlay.iter().any(|entry| {
                entry.mutation.mutation_type == MOVE_TASK_MUTATION
                    || (entry.mutation.mutation_type == CREATE_TASK_MUTATION
                        && entry
                            .mutation
                            .payload
                            .get("parentTaskId")
                            .and_then(Value::as_str)
                            .is_some())
            });
            let tree: Option<HashMap<String, TaskRow>> = if needs_tree {
                let all_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                let projected = optimistic_task_rows(all_tasks, &statuses, &overlay, &account_id);
                Some(projected.into_iter().map(|t| (t.id.clone(), t)).collect())
            } else {
                None
            };

            let project_one = |id: &str, current: Option<TaskRow>| -> Option<TaskRow> {
                if let Some(ref map) = tree {
                    return map.get(id).cloned();
                }
                let matching: Vec<OutboxEntry> = overlay
                    .iter()
                    .filter(|entry| {
                        entry.mutation.payload.get("id").and_then(Value::as_str) == Some(id)
                    })
                    .cloned()
                    .collect();
                let seed = current.into_iter().collect();
                optimistic_task_rows(seed, &statuses, &matching, &account_id)
                    .into_iter()
                    .next()
            };

            let Some(mut task) = project_one(&target_id, base) else {
                return Ok(Err(ReadContentError::TaskNotFound));
            };
            if task.deleted_at.is_some() {
                return Ok(Err(ReadContentError::TaskNotFound));
            }

            let project_id = effective_task_project_id(&task, |parent_id| {
                let raw: Option<String> = conn
                    .query_row(
                        "SELECT data FROM replica_entities
                         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                        params![scope_id, workspace.id, TASKS_COLLECTION, parent_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten();
                let parent = raw.and_then(|r| parse_replica_task(&workspace, &r).ok());
                project_one(parent_id, parent)
            });
            task.project_id = project_id.clone();

            let project = match project_id {
                Some(ref pid) => read_projected_project_rows(
                    conn,
                    &scope_id,
                    &account_id,
                    &workspace,
                    seq,
                    Some(pid),
                )?
                .into_iter()
                .next()
                .and_then(WorkspaceProject::into_task_context),
                None => None,
            };

            let base_comments = read_task_comments(conn, &scope_id, &workspace.id, &task.id)?;
            let comments = optimistic_task_comments(base_comments, &overlay, &task.id, &account_id);
            let status = statuses.into_iter().find(|s| s.id == task.status_id);

            Ok(Ok(TaskViewSnapshot {
                workspace,
                task,
                status,
                comments,
                project,
                content_trust: "untrusted".to_owned(),
                cache,
            }))
        })
    }

    pub fn read_document_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<Result<DocumentListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let overlay = if workspace.role == WorkspaceRole::Guest {
                Vec::new()
            } else {
                read_mutation_overlay(conn, &scope_id, &workspace.id, seq)?
            };
            let queued = queued_documents(&overlay, workspace.role);
            let mut documents: HashMap<String, WorkspaceDocumentListItem> = HashMap::new();
            for item in queued.into_values() {
                if item.deleted_at.is_none() {
                    documents.insert(item.id.clone(), item);
                }
            }
            let mut stmt = conn.prepare(
                "SELECT data
                 FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
            )?;
            let rows = stmt
                .query_map(params![scope_id, workspace.id, DOCUMENTS_COLLECTION], |r| {
                    r.get::<_, String>(0)
                })?;
            for raw in rows {
                let text = raw?;
                let item: WorkspaceDocumentListItem =
                    serde_json::from_str::<WorkspaceDocumentListItem>(&text)
                        .map_err(|err| invalid_data(format!("invalid document list item: {err}")))?
                        .with_defaults();
                if item.deleted_at.is_none() {
                    documents.insert(item.id.clone(), item);
                } else {
                    documents.remove(&item.id);
                }
            }
            Ok(Ok(DocumentListSnapshot {
                workspace,
                documents: documents.into_values().collect(),
                cache,
            }))
        })
    }

    pub fn read_document_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        document_id: &str,
    ) -> Result<Result<DocumentViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let document_id = document_id.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let raw: Option<String> = conn
                .query_row(
                    "SELECT data FROM replica_entities
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                    params![scope_id, workspace.id, DOCUMENTS_COLLECTION, document_id],
                    |r| r.get(0),
                )
                .optional()?;
            let meta = match raw {
                Some(text) => Some(
                    serde_json::from_str::<WorkspaceDocumentListItem>(&text)
                        .map_err(|err| invalid_data(format!("invalid document row: {err}")))?
                        .with_defaults(),
                ),
                None => {
                    let overlay = if workspace.role == WorkspaceRole::Guest {
                        Vec::new()
                    } else {
                        read_mutation_overlay(conn, &scope_id, &workspace.id, seq)?
                    };
                    queued_documents(&overlay, workspace.role).remove(&document_id)
                }
            };
            let Some(meta) = meta else {
                return Ok(Err(ReadContentError::DocumentNotFound));
            };
            if meta.deleted_at.is_some() {
                return Ok(Err(ReadContentError::DocumentNotFound));
            }
            Ok(Ok(DocumentViewSnapshot {
                workspace,
                document: WorkspaceDocument::from_empty_content(meta),
                cache,
            }))
        })
    }

    pub fn read_project_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
    ) -> Result<Result<ProjectListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let mut projects: Vec<WorkspaceProject> =
                read_projected_project_rows(conn, &scope_id, &account_id, &workspace, seq, None)?
                    .into_iter()
                    .filter(|p| p.deleted_at.is_none())
                    .collect();
            sort_workspace_projects(&mut projects);
            Ok(Ok(ProjectListSnapshot {
                workspace,
                projects,
                cache,
            }))
        })
    }

    pub fn read_project_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        reference: &str,
    ) -> Result<Result<ProjectViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let reference = reference.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            }
            let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                return Ok(Err(ReadContentError::WorkspaceUnavailable));
            };
            let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace.id)?
            else {
                return Ok(Err(ReadContentError::SyncPending));
            };
            let cache = CacheInfo {
                synced_at,
                age_ms: (now_unix_ms() - synced_at).max(0),
            };
            let projects =
                read_projected_project_rows(conn, &scope_id, &account_id, &workspace, seq, None)?;
            let matches = matching_workspace_projects(&projects, &reference);
            if matches.len() != 1 {
                return Ok(Err(ReadContentError::ProjectNotFound));
            }
            let project = matches[0].clone();

            let overlay = if workspace.role == WorkspaceRole::Guest {
                Vec::new()
            } else {
                read_mutation_overlay(conn, &scope_id, &workspace.id, seq)?
            };
            let statuses = read_task_statuses(conn, &scope_id, &workspace.id)?;
            let raw_tasks = read_all_tasks(conn, &scope_id, &workspace)?;
            let projected_tasks = optimistic_task_rows(raw_tasks, &statuses, &overlay, &account_id);
            let effective_tasks = if projected_tasks.iter().any(|t| t.parent_task_id.is_some()) {
                let by_id: HashMap<String, TaskRow> = projected_tasks
                    .iter()
                    .map(|t| (t.id.clone(), t.clone()))
                    .collect();
                let mut rows = Vec::with_capacity(projected_tasks.len());
                for mut task in projected_tasks {
                    if task.parent_task_id.is_some() {
                        task.project_id =
                            effective_task_project_id(&task, |id| by_id.get(id).cloned());
                    }
                    rows.push(task);
                }
                rows
            } else {
                projected_tasks
            };
            let progress = task_project_progress(&project.id, &effective_tasks, &statuses);

            Ok(Ok(ProjectViewSnapshot {
                workspace,
                project,
                progress,
                cache,
            }))
        })
    }

    pub fn enqueue(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        mutation: ReplicaMutation,
    ) -> Result<EnqueueResult, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(EnqueueResult::Unavailable);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(EnqueueResult::Unavailable);
            };
            if workspace.role == WorkspaceRole::Guest {
                return Ok(EnqueueResult::Guest);
            }
            prune_mutations_tx(&tx, &scope_id)?;
            let serialized = serde_json::to_string(&mutation)
                .map_err(|err| invalid_data(format!("serialize mutation: {err}")))?;
            let existing: Option<String> = tx
                .query_row(
                    "SELECT mutation FROM replica_outbox
                     WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
                    params![scope_id, workspace_id, mutation.mutation_id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(existing_json) = existing {
                if existing_json != serialized {
                    return Ok(EnqueueResult::Conflict);
                }
                tx.commit()?;
                return Ok(EnqueueResult::Ok);
            }
            tx.execute(
                "INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    scope_id,
                    workspace_id,
                    mutation.mutation_id,
                    serialized,
                    now_unix_ms()
                ],
            )?;
            tx.commit()?;
            Ok(EnqueueResult::Ok)
        })
    }

    pub fn next_mutation(
        &self,
        scope: &WorkspaceReplicaScope,
    ) -> Result<Option<OutboxEntry>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE scope_id = ?1 AND finished_at IS NULL
                 ORDER BY position LIMIT 1",
            )?;
            let mut rows = stmt.query(params![scope_id])?;
            match rows.next()? {
                Some(row) => Ok(Some(parse_outbox_row(row)?)),
                None => Ok(None),
            }
        })
    }

    pub fn begin_attempt(
        &self,
        scope: &WorkspaceReplicaScope,
        entry: &OutboxEntry,
    ) -> Result<bool, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = entry.workspace_id.clone();
        let mutation_id = entry.mutation.mutation_id.clone();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(false);
            }
            let Some(workspace) = read_workspace_tx(&tx, &scope_id, &workspace_id)? else {
                return Ok(false);
            };
            if workspace.role == WorkspaceRole::Guest {
                finish_mutation_tx(
                    &tx,
                    &scope_id,
                    &workspace_id,
                    &mutation_id,
                    &MutationOutcome::Rejected {
                        code: "usage".to_owned(),
                        message: None,
                    },
                )?;
                tx.commit()?;
                return Ok(false);
            }
            let changed = tx.execute(
                "UPDATE replica_outbox SET first_attempt_at = coalesce(first_attempt_at, ?1)
                 WHERE scope_id = ?2 AND workspace_id = ?3 AND mutation_id = ?4 AND finished_at IS NULL",
                params![now_unix_ms(), scope_id, workspace_id, mutation_id],
            )?;
            tx.commit()?;
            Ok(changed == 1)
        })
    }

    pub fn finish_mutation(
        &self,
        scope: &WorkspaceReplicaScope,
        entry: &OutboxEntry,
        outcome: MutationOutcome,
    ) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = entry.workspace_id.clone();
        let mutation_id = entry.mutation.mutation_id.clone();
        self.store.write(move |conn| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if is_receipt_revoked(&tx, &scope_id, receipt_id.as_deref())? {
                return Ok(());
            }
            if read_workspace_tx(&tx, &scope_id, &workspace_id)?.is_none() {
                return Ok(());
            }
            finish_mutation_tx(&tx, &scope_id, &workspace_id, &mutation_id, &outcome)?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn outcome(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &str,
        mutation_id: &str,
    ) -> Result<Option<MutationOutcome>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let workspace_id = workspace_id.to_owned();
        let mutation_id = mutation_id.to_owned();
        self.store.read(|conn| {
            if is_receipt_revoked(conn, &scope_id, receipt_id.as_deref())? {
                return Ok(None);
            }
            let mut stmt = conn.prepare(
                "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
                 FROM replica_outbox
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND mutation_id = ?3",
            )?;
            let mut rows = stmt.query(params![scope_id, workspace_id, mutation_id])?;
            let Some(row) = rows.next()? else {
                return Ok(None);
            };
            let entry = parse_outbox_row(row)?;
            if let Some(code) = entry.error_code {
                let message = entry
                    .result
                    .as_ref()
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                return Ok(Some(MutationOutcome::Rejected { code, message }));
            }
            if let Some(seq) = entry.ack_seq {
                return Ok(Some(MutationOutcome::Confirmed {
                    seq,
                    result: entry.result.unwrap_or(Value::Null),
                }));
            }
            Ok(Some(MutationOutcome::Pending))
        })
    }

    pub fn forget(&self, scope: &WorkspaceReplicaScope) -> Result<(), StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        self.store.write(move |conn| {
            {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if let Some(ref receipt) = receipt_id {
                    tx.execute(
                        "INSERT OR IGNORE INTO replica_revoked_receipts (scope_id, receipt_id)
                         VALUES (?1, ?2)",
                        params![scope_id, receipt],
                    )?;
                }
                tx.execute(
                    "DELETE FROM replica_scopes WHERE id = ?1",
                    params![scope_id],
                )?;
                tx.commit()?;
            }
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            Ok(())
        })
    }
}

/// Forgets a replica scope directly when the Host daemon is stopped (preserving revocation fence
/// and secure-delete + WAL truncation so purged titles never remain on disk).
pub fn forget_stopped_workspace_replica(
    state_dir: &Path,
    scope: &WorkspaceReplicaScope,
) -> Result<(), StoreError> {
    let db_path = state_dir.join(REPLICA_DATABASE_FILE);
    if !db_path.exists() {
        return Ok(());
    }
    let store = WorkspaceReplicaStore::open(state_dir)?;
    let result = store.forget(scope);
    store.close();
    result
}

// ---- Internal SQL helpers ----

fn is_receipt_revoked(
    conn: &Connection,
    scope_id: &str,
    receipt_id: Option<&str>,
) -> Result<bool, StoreError> {
    let Some(receipt) = receipt_id else {
        return Ok(false);
    };
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2",
            params![scope_id, receipt],
            |r| r.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn read_workspace_tx(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
) -> Result<Option<Workspace>, StoreError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2",
            params![scope_id, workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        Some(text) => {
            let ws: Workspace = serde_json::from_str(&text)
                .map_err(|err| invalid_data(format!("invalid workspace row: {err}")))?;
            Ok(Some(ws))
        }
        None => Ok(None),
    }
}

fn remove_workspace_tx(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
) -> Result<bool, StoreError> {
    let removed = conn.execute(
        "DELETE FROM replica_workspaces WHERE scope_id = ?1 AND id = ?2",
        params![scope_id, workspace_id],
    )?;
    conn.execute(
        "UPDATE replica_scopes SET default_id = NULL WHERE id = ?1 AND default_id = ?2",
        params![scope_id, workspace_id],
    )?;
    Ok(removed > 0)
}

fn update_workspace_metadata(
    conn: &Connection,
    scope_id: &str,
    workspace: &Workspace,
    metadata: &WorkspaceSyncMetadata,
) -> Result<(), StoreError> {
    let mut updated = workspace.clone();
    updated.key = metadata.key.clone();
    updated.role = metadata.role;
    updated.can_invite = metadata.role == WorkspaceRole::Owner
        || (metadata.role == WorkspaceRole::Member && updated.members_can_invite);
    let data = serde_json::to_string(&updated)
        .map_err(|err| invalid_data(format!("serialize workspace: {err}")))?;
    conn.execute(
        "UPDATE replica_workspaces SET data = ?1 WHERE scope_id = ?2 AND id = ?3",
        params![data, scope_id, workspace.id],
    )?;
    Ok(())
}

fn read_task_checkpoint(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
) -> Result<Option<(i64, i64)>, StoreError> {
    conn.query_row(
        "SELECT seq, synced_at FROM replica_sync WHERE scope_id = ?1 AND workspace_id = ?2",
        params![scope_id, workspace_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(StoreError::from)
}

fn write_task_checkpoint(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    seq: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO replica_sync (scope_id, workspace_id, seq, synced_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (scope_id, workspace_id) DO UPDATE
           SET seq = excluded.seq, synced_at = excluded.synced_at",
        params![scope_id, workspace_id, seq, now_unix_ms()],
    )?;
    Ok(())
}

fn apply_replica_change_tx(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    change: &ReplicaChange,
) -> Result<(), StoreError> {
    match change {
        ReplicaChange::Upsert(entity) => {
            conn.execute(
                "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (scope_id, workspace_id, collection, id) DO UPDATE
                   SET number = excluded.number, data = excluded.data",
                params![
                    scope_id,
                    workspace_id,
                    entity.collection,
                    entity.id,
                    entity.number,
                    entity.data_json,
                ],
            )?;
        }
        ReplicaChange::Delete { collection, id } => {
            conn.execute(
                "DELETE FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                params![scope_id, workspace_id, collection, id],
            )?;
        }
    }
    Ok(())
}

fn parse_replica_task(workspace: &Workspace, raw: &str) -> Result<TaskRow, StoreError> {
    let mut task: TaskRow = serde_json::from_str(raw)
        .map_err(|err| invalid_data(format!("invalid task row: {err}")))?;
    task.identifier = task
        .number
        .map(|num| format_task_identifier(&workspace.key, num));
    Ok(task)
}

fn read_task_statuses(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
) -> Result<Vec<TaskStatusRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id, TASK_STATUSES_COLLECTION],
        |r| r.get::<_, String>(0),
    )?;
    let mut statuses = Vec::new();
    for raw in rows {
        let text = raw?;
        let status: TaskStatusRow = serde_json::from_str(&text)
            .map_err(|err| invalid_data(format!("invalid status row: {err}")))?;
        statuses.push(status);
    }
    Ok(statuses)
}

fn read_all_tasks(
    conn: &Connection,
    scope_id: &str,
    workspace: &Workspace,
) -> Result<Vec<TaskRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
    )?;
    let rows = stmt.query_map(params![scope_id, workspace.id, TASKS_COLLECTION], |r| {
        r.get::<_, String>(0)
    })?;
    let mut tasks = Vec::new();
    for raw in rows {
        let text = raw?;
        tasks.push(parse_replica_task(workspace, &text)?);
    }
    Ok(tasks)
}

fn read_task_comments(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    task_id: &str,
) -> Result<Vec<TaskComment>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT data FROM replica_entities
         WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3
           AND json_extract(data, '$.taskId') = ?4
         ORDER BY json_extract(data, '$.createdAt'), id",
    )?;
    let rows = stmt.query_map(
        params![scope_id, workspace_id, TASK_COMMENTS_COLLECTION, task_id],
        |r| r.get::<_, String>(0),
    )?;
    let mut comments = Vec::new();
    for raw in rows {
        let text = raw?;
        let comment: TaskComment = serde_json::from_str(&text)
            .map_err(|err| invalid_data(format!("invalid comment row: {err}")))?;
        comments.push(comment);
    }
    Ok(comments)
}

fn read_projected_project_rows(
    conn: &Connection,
    scope_id: &str,
    account_id: &str,
    workspace: &Workspace,
    seq: i64,
    project_id: Option<&str>,
) -> Result<Vec<WorkspaceProject>, StoreError> {
    let mut projected: HashMap<String, WorkspaceProject> = HashMap::new();
    if let Some(pid) = project_id {
        let raw: Option<String> = conn
            .query_row(
                "SELECT data FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                params![scope_id, workspace.id, PROJECTS_COLLECTION, pid],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(text) = raw {
            let project = serde_json::from_str::<WorkspaceProject>(&text)
                .map_err(|err| invalid_data(format!("invalid project row: {err}")))?
                .with_default_short_id();
            projected.insert(project.id.clone(), project);
        }
    } else {
        let mut stmt = conn.prepare(
            "SELECT data FROM replica_entities
             WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
        )?;
        let rows = stmt.query_map(params![scope_id, workspace.id, PROJECTS_COLLECTION], |r| {
            r.get::<_, String>(0)
        })?;
        for raw in rows {
            let text = raw?;
            let project = serde_json::from_str::<WorkspaceProject>(&text)
                .map_err(|err| invalid_data(format!("invalid project row: {err}")))?
                .with_default_short_id();
            projected.insert(project.id.clone(), project);
        }
    }

    if workspace.role == WorkspaceRole::Guest {
        return Ok(projected.into_values().collect());
    }

    let overlay = read_mutation_overlay(conn, scope_id, &workspace.id, seq)?;
    if overlay.is_empty() {
        return Ok(projected.into_values().collect());
    }

    let mut statuses: Option<Vec<TaskStatusRow>> = None;
    let mut task_rows: HashMap<String, Option<TaskRow>> = HashMap::new();

    for entry in &overlay {
        let mtype = entry.mutation.mutation_type.as_str();
        if mtype == CREATE_TASK_MUTATION || mtype == UPDATE_TASK_MUTATION {
            if statuses.is_none() {
                statuses = Some(read_task_statuses(conn, scope_id, &workspace.id)?);
            }
            let status_list = statuses.as_deref().unwrap_or(&[]);
            let Some(tid) = entry.mutation.payload.get("id").and_then(Value::as_str) else {
                continue;
            };
            let previous = load_cached_task(conn, scope_id, workspace, &mut task_rows, tid);
            let seed = previous.clone().into_iter().collect();
            let Some(next) =
                optimistic_task_rows(seed, status_list, std::slice::from_ref(entry), account_id)
                    .into_iter()
                    .next()
            else {
                continue;
            };
            let prev_started = previous.as_ref().is_some_and(|p| {
                status_list
                    .iter()
                    .find(|s| s.id == p.status_id)
                    .is_some_and(|s| s.category == TaskStatusCategory::Started)
            });
            let next_started = status_list
                .iter()
                .find(|s| s.id == next.status_id)
                .is_some_and(|s| s.category == TaskStatusCategory::Started);
            task_rows.insert(next.id.clone(), Some(next.clone()));

            if next.deleted_at.is_none() && !prev_started && next_started {
                let target_pid = effective_task_project_id(&next, |parent_id| {
                    load_cached_task(conn, scope_id, workspace, &mut task_rows, parent_id)
                });
                if let Some(pid) = target_pid
                    && let Some(project) = projected.get(&pid).cloned()
                {
                    let updated = apply_project_overlay(
                        &project,
                        ProjectOverlay::AutoStart {
                            now: next.updated_at,
                        },
                    );
                    projected.insert(pid, updated);
                }
            }
            continue;
        }

        if !matches!(
            mtype,
            CREATE_PROJECT_MUTATION
                | UPDATE_PROJECT_MUTATION
                | DELETE_PROJECT_MUTATION
                | RESTORE_PROJECT_MUTATION
        ) {
            continue;
        }
        let Some(id) = entry.mutation.payload.get("id").and_then(Value::as_str) else {
            continue;
        };
        if let Some(filter_id) = project_id
            && filter_id != id
        {
            continue;
        }
        let accepted: Option<WorkspaceProject> = entry
            .result
            .as_ref()
            .and_then(|r| r.get("project"))
            .and_then(|v| serde_json::from_value::<WorkspaceProject>(v.clone()).ok())
            .map(WorkspaceProject::with_default_short_id);
        let now = accepted
            .as_ref()
            .map(|p| p.updated_at)
            .unwrap_or(entry.queued_at);
        let existing = projected.get(id).cloned();

        match mtype {
            CREATE_PROJECT_MUTATION if existing.is_none() => {
                if let Some(proj) = accepted.or_else(|| {
                    create_workspace_project_from_payload(
                        &entry.mutation.payload,
                        Some(account_id),
                        now,
                    )
                }) {
                    projected.insert(id.to_owned(), proj);
                }
            }
            UPDATE_PROJECT_MUTATION => {
                if let Some(current) = existing
                    && let Some(fields) = update_fields_from_payload(&entry.mutation.payload)
                {
                    projected.insert(
                        id.to_owned(),
                        apply_project_overlay(&current, ProjectOverlay::Update { now, fields }),
                    );
                }
            }
            DELETE_PROJECT_MUTATION => {
                if let Some(current) = existing {
                    let actor_id = accepted
                        .as_ref()
                        .and_then(|p| p.deleted_by.clone())
                        .or_else(|| Some(account_id.to_owned()));
                    let actor_name = accepted.as_ref().and_then(|p| p.deleted_by_name.clone());
                    projected.insert(
                        id.to_owned(),
                        apply_project_overlay(
                            &current,
                            ProjectOverlay::Delete {
                                now,
                                actor_id,
                                actor_name,
                            },
                        ),
                    );
                }
            }
            RESTORE_PROJECT_MUTATION => {
                if let Some(current) = existing
                    && (accepted.is_some()
                        || can_restore_project(&current, Some(account_id), workspace.role, now))
                {
                    projected.insert(
                        id.to_owned(),
                        apply_project_overlay(&current, ProjectOverlay::Restore { now }),
                    );
                }
            }
            _ => {}
        }
    }

    Ok(projected.into_values().collect())
}

fn load_cached_task(
    conn: &Connection,
    scope_id: &str,
    workspace: &Workspace,
    cache: &mut HashMap<String, Option<TaskRow>>,
    task_id: &str,
) -> Option<TaskRow> {
    if let Some(cached) = cache.get(task_id) {
        return cached.clone();
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM replica_entities
             WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
            params![scope_id, workspace.id, TASKS_COLLECTION, task_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let parsed = raw.and_then(|text| parse_replica_task(workspace, &text).ok());
    cache.insert(task_id.to_owned(), parsed.clone());
    parsed
}

fn parse_outbox_row(row: &rusqlite::Row<'_>) -> Result<OutboxEntry, StoreError> {
    let workspace_id: String = row.get(0)?;
    let mutation_json: String = row.get(1)?;
    let queued_at: i64 = row.get(2)?;
    let first_attempt_at: Option<i64> = row.get(3)?;
    let ack_seq: Option<i64> = row.get(4)?;
    let result_json: Option<String> = row.get(5)?;
    let error_code: Option<String> = row.get(6)?;
    let finished_at: Option<i64> = row.get(7)?;
    let mutation: ReplicaMutation = serde_json::from_str(&mutation_json)
        .map_err(|err| invalid_data(format!("invalid outbox mutation: {err}")))?;
    let result = match result_json {
        Some(text) => Some(
            serde_json::from_str(&text)
                .map_err(|err| invalid_data(format!("invalid outbox result: {err}")))?,
        ),
        None => None,
    };
    Ok(OutboxEntry {
        workspace_id,
        mutation,
        queued_at,
        first_attempt_at,
        ack_seq,
        result,
        error_code,
        finished_at,
    })
}

fn upgrade_task_outbox_tx(conn: &Connection) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "SELECT position, mutation FROM replica_outbox
         WHERE finished_at IS NULL AND json_extract(mutation, '$.type') = 'tasks.update'",
    )?;
    let pending: Vec<(i64, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    if pending.is_empty() {
        return Ok(());
    }
    let archived_result = serde_json::to_string(LEGACY_TASK_MOVE_MESSAGE)
        .map_err(|err| invalid_data(format!("serialize legacy task move message: {err}")))?;
    let now = now_unix_ms();
    for (position, raw_mutation) in pending {
        let Ok(mutation) = serde_json::from_str::<ReplicaMutation>(&raw_mutation) else {
            continue;
        };
        match upgrade_workspace_outbox_mutation(&mutation) {
            UpgradedOutboxMutation::Keep => {}
            UpgradedOutboxMutation::Replace(upgraded) => {
                let encoded = serde_json::to_string(&upgraded)
                    .map_err(|err| invalid_data(format!("serialize upgraded mutation: {err}")))?;
                conn.execute(
                    "UPDATE replica_outbox SET mutation = ?1 WHERE position = ?2",
                    params![encoded, position],
                )?;
            }
            UpgradedOutboxMutation::Archive => {
                conn.execute(
                    "UPDATE replica_outbox
                     SET error_code = 'usage', result = ?1, finished_at = ?2, archived = 1
                     WHERE position = ?3",
                    params![archived_result, now, position],
                )?;
            }
        }
    }
    Ok(())
}

fn read_mutation_overlay(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    seq: i64,
) -> Result<Vec<OutboxEntry>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT workspace_id, mutation, queued_at, first_attempt_at, ack_seq, result, error_code, finished_at
         FROM replica_outbox
         WHERE scope_id = ?1 AND workspace_id = ?2
           AND (finished_at IS NULL OR ack_seq > ?3)
         ORDER BY position",
    )?;
    let mut rows = stmt.query(params![scope_id, workspace_id, seq])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        if let Ok(entry) = parse_outbox_row(row) {
            out.push(entry);
        }
    }
    Ok(out)
}

fn finish_mutation_tx(
    conn: &Connection,
    scope_id: &str,
    workspace_id: &str,
    mutation_id: &str,
    outcome: &MutationOutcome,
) -> Result<(), StoreError> {
    let (ack_seq, result_json, error_code) = match outcome {
        MutationOutcome::Confirmed { seq, result } => {
            let encoded = serde_json::to_string(result)
                .map_err(|err| invalid_data(format!("serialize mutation result: {err}")))?;
            (Some(*seq), Some(encoded), None)
        }
        MutationOutcome::Rejected { code, message } => {
            let encoded =
                match message {
                    Some(msg) => Some(serde_json::to_string(msg).map_err(|err| {
                        invalid_data(format!("serialize rejection message: {err}"))
                    })?),
                    None => None,
                };
            (None, encoded, Some(code.as_str()))
        }
        MutationOutcome::Pending => return Ok(()),
    };
    conn.execute(
        "UPDATE replica_outbox
         SET finished_at = ?1, ack_seq = ?2, result = ?3, error_code = ?4
         WHERE scope_id = ?5 AND workspace_id = ?6 AND mutation_id = ?7 AND finished_at IS NULL",
        params![
            now_unix_ms(),
            ack_seq,
            result_json,
            error_code,
            scope_id,
            workspace_id,
            mutation_id
        ],
    )?;
    Ok(())
}

fn prune_mutations_tx(conn: &Connection, scope_id: &str) -> Result<(), StoreError> {
    let cutoff = now_unix_ms() - 24 * 60 * 60 * 1000;
    conn.execute(
        "DELETE FROM replica_outbox AS item
         WHERE scope_id = ?1 AND finished_at < ?2 AND archived = 0
           AND (error_code IS NOT NULL OR ack_seq <= (
             SELECT seq FROM replica_sync
             WHERE scope_id = item.scope_id AND workspace_id = item.workspace_id
           ))",
        params![scope_id, cutoff],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    use rusqlite::Connection;
    use serde_json::json;
    use sigo_service_client::workspaces::WorkspaceRole;
    use sigo_store::ensure_private_dir;
    use uuid::Uuid;

    use super::*;
    use crate::workspace_replica::types::{
        COMMENT_TASK_MUTATION, CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION, default_task_statuses,
        parse_replica_entity,
    };

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_dir(&dir).unwrap();
        dir
    }

    fn sample_workspace(id: &str, key: &str, name: &str, role: WorkspaceRole) -> Workspace {
        Workspace {
            id: id.to_owned(),
            name: name.to_owned(),
            key: key.to_owned(),
            color: "tile-1".to_owned(),
            version: 1,
            role,
            member_count: 1,
            members_can_invite: true,
            can_invite: role == WorkspaceRole::Owner,
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
        }
    }

    fn sample_task_entity(id: &str, number: i64, title: &str, priority: &str) -> ReplicaEntity {
        parse_replica_entity(
            TASKS_COLLECTION,
            json!({
                "id": id,
                "number": number,
                "identifier": format!("PAY-{number}"),
                "title": title,
                "statusId": "status_planned",
                "priority": priority,
                "ownerId": null,
                "dueDate": null,
                "descriptionMarkdown": format!("Details for {title}"),
                "descriptionSource": "client",
                "projectId": null,
                "parentTaskId": null,
                "createdBy": "acct-1",
                "createdAt": 1_700_000_000_000_i64 + number,
                "updatedAt": 1_700_000_000_000_i64 + number,
                "deletedAt": null,
                "deletedBy": null,
            }),
        )
        .unwrap()
        .unwrap()
    }

    fn status_entities() -> Vec<ReplicaEntity> {
        default_task_statuses()
            .into_iter()
            .map(|s| {
                parse_replica_entity(TASK_STATUSES_COLLECTION, serde_json::to_value(s).unwrap())
                    .unwrap()
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn optimistic_overlay_and_forget_secure_delete_and_completion_schema_parity() {
        let dir = temp_state_dir("sigo-replica-store");
        let store = WorkspaceReplicaStore::open(&dir).unwrap();
        let scope_a = WorkspaceReplicaScope {
            service: "http://127.0.0.1:4000".to_owned(),
            account_id: "acct-a".to_owned(),
            receipt_id: Some("receipt-a".to_owned()),
        };
        let scope_b = WorkspaceReplicaScope {
            service: "http://127.0.0.1:4000".to_owned(),
            account_id: "acct-b".to_owned(),
            receipt_id: Some("receipt-b".to_owned()),
        };

        assert!(
            store
                .save_catalog(
                    &scope_a,
                    vec![sample_workspace(
                        "ws-pay",
                        "PAY",
                        "Payments",
                        WorkspaceRole::Owner
                    )]
                )
                .unwrap()
        );
        assert!(
            store
                .save_catalog(
                    &scope_b,
                    vec![sample_workspace(
                        "ws-ops",
                        "OPS",
                        "Operations",
                        WorkspaceRole::Owner
                    )]
                )
                .unwrap()
        );

        let mut entries_a = status_entities();
        entries_a.push(sample_task_entity(
            "task-1",
            1,
            "Secret Payment Settlement",
            "high",
        ));
        assert_eq!(
            store
                .apply_snapshot(
                    &scope_a,
                    "ws-pay",
                    5,
                    entries_a,
                    WorkspaceSyncMetadata {
                        key: "PAY".to_owned(),
                        role: WorkspaceRole::Owner,
                    }
                )
                .unwrap(),
            SyncResult::Ok
        );

        let mut entries_b = status_entities();
        entries_b.push(sample_task_entity(
            "task-b",
            1,
            "Operations Retained",
            "low",
        ));
        assert_eq!(
            store
                .apply_snapshot(
                    &scope_b,
                    "ws-ops",
                    2,
                    entries_b,
                    WorkspaceSyncMetadata {
                        key: "OPS".to_owned(),
                        role: WorkspaceRole::Owner,
                    }
                )
                .unwrap(),
            SyncResult::Ok
        );

        // Enqueue optimistic create, update, and comment.
        let m1 = Uuid::new_v4().to_string();
        let new_task_id = Uuid::new_v4().to_string();
        assert_eq!(
            store
                .enqueue(
                    &scope_a,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: m1,
                        mutation_type: CREATE_TASK_MUTATION.to_owned(),
                        payload: json!({ "id": new_task_id, "title": "Queued offline task" }),
                    }
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let m2 = Uuid::new_v4().to_string();
        assert_eq!(
            store
                .enqueue(
                    &scope_a,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: m2,
                        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
                        payload: json!({ "id": "task-1", "title": "Updated offline title" }),
                    }
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let c1 = Uuid::new_v4().to_string();
        let m3 = Uuid::new_v4().to_string();
        assert_eq!(
            store
                .enqueue(
                    &scope_a,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: m3,
                        mutation_type: COMMENT_TASK_MUTATION.to_owned(),
                        payload: json!({ "id": c1, "taskId": "task-1", "body": "Offline comment" }),
                    }
                )
                .unwrap(),
            EnqueueResult::Ok
        );

        let viewed = store
            .read_task_view(&scope_a, "ws-pay", Some(1), None)
            .unwrap()
            .unwrap();
        assert_eq!(viewed.task.title, "Updated offline title");
        assert_eq!(viewed.comments.len(), 1);
        assert_eq!(viewed.comments[0].body, "Offline comment");

        let queued_view = store
            .read_task_view(&scope_a, "ws-pay", None, Some(&new_task_id))
            .unwrap()
            .unwrap();
        assert_eq!(queued_view.task.title, "Queued offline task");
        assert_eq!(queued_view.task.number, None);

        // Verify offline completion SQL query matches `crates/sigo/src/completion.rs` verbatim.
        let db_path = dir.join(REPLICA_DATABASE_FILE);
        let ro_conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(1)).unwrap();
        let found: Vec<(String, i64, String)> = ro_conn
            .prepare(
                "SELECT key, number, title FROM (
                    SELECT json_extract(workspace.data, '$.key') AS key,
                      entity.number, json_extract(entity.data, '$.title') AS title
                    FROM replica_workspaces AS workspace
                    JOIN replica_entities AS entity ON entity.scope_id = workspace.scope_id
                      AND entity.workspace_id = workspace.id AND entity.collection = 'tasks'
                    WHERE workspace.scope_id = ?1 AND entity.number > 0
                      AND json_type(entity.data, '$.deletedAt') = 'null'
                  )",
            )
            .unwrap()
            .query_map(params![scope_a.scope_key()], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(
            found,
            vec![("PAY".to_owned(), 1, "Secret Payment Settlement".to_owned())]
        );
        drop(ro_conn);

        // Forget scope A -> revoked receipt fence recorded, scope A scrubbed from raw bytes, scope B intact.
        store.forget(&scope_a).unwrap();
        assert!(store.receipt_revoked(&scope_a).unwrap());
        assert!(!store.receipt_revoked(&scope_b).unwrap());
        store.close();

        let bytes = fs::read(&db_path).unwrap();
        let raw_str = String::from_utf8_lossy(&bytes);
        assert!(!raw_str.contains("Secret Payment Settlement"));
        assert!(!raw_str.contains("Payments"));
        assert!(raw_str.contains("Operations Retained"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn query_only_cli_and_access_reads_are_never_blocked_by_large_replica_batch_writes() {
        let dir = temp_state_dir("sigo-replica-concurrency");
        let store = WorkspaceReplicaStore::open(&dir).unwrap();

        // Seed Access `environment.sqlite` (separate SQLite WAL DB, simulating Access auth lookups).
        let env_db_path = dir.join("environment.sqlite");
        {
            let env_conn = Connection::open(&env_db_path).unwrap();
            env_conn
                .execute_batch(
                    "PRAGMA journal_mode = WAL;
                     CREATE TABLE account_link (
                       singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                       service TEXT NOT NULL,
                       account_id TEXT NOT NULL,
                       linked_at INTEGER NOT NULL,
                       unlinked_at INTEGER
                     );
                     INSERT INTO account_link VALUES (1, 'http://127.0.0.1:4000', 'acct-1', 1700000000000, NULL);",
                )
                .unwrap();
        }

        let scope = WorkspaceReplicaScope {
            service: "http://127.0.0.1:4000".to_owned(),
            account_id: "acct-1".to_owned(),
            receipt_id: None,
        };
        store
            .save_catalog(
                &scope,
                vec![sample_workspace(
                    "ws-pay",
                    "PAY",
                    "Payments",
                    WorkspaceRole::Owner,
                )],
            )
            .unwrap();
        let mut initial = status_entities();
        initial.push(sample_task_entity("seed-1", 1, "Initial task", "high"));
        store
            .apply_snapshot(
                &scope,
                "ws-pay",
                1,
                initial,
                WorkspaceSyncMetadata {
                    key: "PAY".to_owned(),
                    role: WorkspaceRole::Owner,
                },
            )
            .unwrap();

        // Prepare a 5,000-row snapshot batch written in chunks concurrently with CLI + Access reads.
        let mut big_batch = status_entities();
        for i in 1..=5_000_i64 {
            big_batch.push(sample_task_entity(
                &format!("big-task-{i}"),
                i,
                &format!("Batch task {i}"),
                if i % 2 == 0 { "high" } else { "low" },
            ));
        }

        let writer_done = Arc::new(AtomicBool::new(false));
        let writer_store = store.clone();
        let writer_scope = scope.clone();
        let writer_flag = Arc::clone(&writer_done);
        let writer_handle = std::thread::spawn(move || {
            let res = writer_store
                .apply_snapshot(
                    &writer_scope,
                    "ws-pay",
                    2,
                    big_batch,
                    WorkspaceSyncMetadata {
                        key: "PAY".to_owned(),
                        role: WorkspaceRole::Owner,
                    },
                )
                .unwrap();
            assert_eq!(res, SyncResult::Ok);
            writer_flag.store(true, Ordering::Release);
        });

        let mut cli_read_us = Vec::new();
        let mut access_read_us = Vec::new();
        let access_conn =
            open_query_only_existing(&env_db_path, -1024, Duration::from_secs(2)).unwrap();

        while !writer_done.load(Ordering::Acquire) || cli_read_us.len() < 40 {
            let t0 = Instant::now();
            let view = store
                .read_task_view(&scope, "ws-pay", Some(1), None)
                .unwrap()
                .unwrap();
            cli_read_us.push(t0.elapsed().as_micros());
            assert_eq!(view.task.number, Some(1));

            let t1 = Instant::now();
            let acct: String = access_conn
                .query_row(
                    "SELECT account_id FROM account_link WHERE singleton = 1",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            access_read_us.push(t1.elapsed().as_micros());
            assert_eq!(acct, "acct-1");

            if writer_done.load(Ordering::Acquire) && cli_read_us.len() >= 40 {
                break;
            }
        }

        writer_handle.join().unwrap();
        cli_read_us.sort_unstable();
        access_read_us.sort_unstable();
        let cli_p50_ms = cli_read_us[cli_read_us.len() / 2] as f64 / 1000.0;
        let cli_p99_ms = cli_read_us[(cli_read_us.len() * 99) / 100] as f64 / 1000.0;
        let access_p50_ms = access_read_us[access_read_us.len() / 2] as f64 / 1000.0;
        let access_p99_ms = access_read_us[(access_read_us.len() * 99) / 100] as f64 / 1000.0;

        eprintln!(
            "Concurrent batch-write latency (5000 rows, {} samples): CLI read p50={cli_p50_ms:.2}ms p99={cli_p99_ms:.2}ms | Access read p50={access_p50_ms:.2}ms p99={access_p99_ms:.2}ms",
            cli_read_us.len()
        );
        assert!(
            cli_p99_ms < 50.0,
            "CLI query_only read p99 was blocked by batch write: {cli_p99_ms:.2}ms"
        );
        assert!(
            access_p99_ms < 20.0,
            "Access read p99 was blocked by batch write: {access_p99_ms:.2}ms"
        );

        drop(access_conn);
        store.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn document_projection_merges_synced_entities_and_offline_outbox_overlay() {
        use crate::workspace_replica::types::CREATE_DOCUMENT_MUTATION;

        let dir = temp_state_dir("sigo-replica-docs");
        let store = WorkspaceReplicaStore::open(&dir).unwrap();
        let scope = WorkspaceReplicaScope {
            service: "http://127.0.0.1:4000".to_owned(),
            account_id: "acct-doc".to_owned(),
            receipt_id: Some("receipt-doc".to_owned()),
        };

        store
            .save_catalog(
                &scope,
                vec![sample_workspace(
                    "ws-han",
                    "HAN",
                    "Handbook",
                    WorkspaceRole::Owner,
                )],
            )
            .unwrap();

        let synced_id = Uuid::new_v4().to_string();
        let synced_doc = parse_replica_entity(
            DOCUMENTS_COLLECTION,
            json!({
                "id": synced_id,
                "title": "Field guide",
                "parentId": null,
                "projectId": null,
                "createdAt": 1_700_000_000_100_i64,
                "updatedAt": 1_700_000_000_200_i64,
                "markdown": "## Recovery\n\nStart with a backup."
            }),
        )
        .unwrap()
        .unwrap();

        assert_eq!(
            store
                .apply_snapshot(
                    &scope,
                    "ws-han",
                    3,
                    vec![synced_doc],
                    WorkspaceSyncMetadata {
                        key: "HAN".to_owned(),
                        role: WorkspaceRole::Owner,
                    }
                )
                .unwrap(),
            SyncResult::Ok
        );

        // Enqueue an offline child document creation while disconnected.
        let offline_id = Uuid::new_v4().to_string();
        let mutation_id = Uuid::new_v4().to_string();
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-han",
                    ReplicaMutation {
                        mutation_id,
                        mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
                        payload: json!({
                            "id": offline_id,
                            "title": "Offline draft",
                            "parentId": synced_id
                        }),
                    }
                )
                .unwrap(),
            EnqueueResult::Ok
        );

        // List returns both synced and queued documents without markdown bodies.
        let list = store.read_document_list(&scope, "ws-han").unwrap().unwrap();
        assert_eq!(list.documents.len(), 2);
        let offline_item = list
            .documents
            .iter()
            .find(|d| d.id == offline_id)
            .expect("offline document visible in list");
        assert_eq!(offline_item.title, "Offline draft");
        assert_eq!(offline_item.parent_id.as_deref(), Some(synced_id.as_str()));

        // View returns empty content locally (metadata-only replica, ADR-0069; live content is fetched online).
        let synced_view = store
            .read_document_view(&scope, "ws-han", &synced_id)
            .unwrap()
            .unwrap();
        assert_eq!(synced_view.document.title, "Field guide");
        assert_eq!(synced_view.document.markdown, "");

        let offline_view = store
            .read_document_view(&scope, "ws-han", &offline_id)
            .unwrap()
            .unwrap();
        assert_eq!(offline_view.document.title, "Offline draft");
        assert_eq!(offline_view.document.markdown, "");

        // Unknown document returns DocumentNotFound.
        let missing = store
            .read_document_view(&scope, "ws-han", &Uuid::new_v4().to_string())
            .unwrap();
        assert_eq!(missing, Err(ReadContentError::DocumentNotFound));

        store.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn project_optimistic_lifecycle_progress_and_task_auto_start() {
        let dir = temp_state_dir("project-optimistic");
        let store = WorkspaceReplicaStore::open(&dir).expect("open store");
        let scope = WorkspaceReplicaScope {
            service: "https://api.sigo.test".to_owned(),
            account_id: "acct_1".to_owned(),
            receipt_id: Some("rcpt_1".to_owned()),
        };
        let ws = sample_workspace("ws-pay", "PAY", "Payments", WorkspaceRole::Owner);
        assert!(store.save_catalog(&scope, vec![ws]).unwrap());

        let synced_pid = Uuid::new_v4().to_string();
        let parent_tid = Uuid::new_v4().to_string();
        let child_tid = Uuid::new_v4().to_string();
        let dup_tid = Uuid::new_v4().to_string();

        let mut entities: Vec<ReplicaEntity> =
            crate::workspace_replica::types::default_task_statuses()
                .into_iter()
                .map(|s| ReplicaEntity {
                    collection: TASK_STATUSES_COLLECTION.to_owned(),
                    id: s.id.clone(),
                    number: None,
                    data_json: serde_json::to_string(&s).unwrap(),
                })
                .collect();
        entities.push(ReplicaEntity {
            collection: PROJECTS_COLLECTION.to_owned(),
            id: synced_pid.clone(),
            number: None,
            data_json: json!({
                "id": synced_pid,
                "name": "Settlement",
                "summary": "Core settlement",
                "icon": null,
                "color": "tile-4",
                "briefMarkdown": "# Brief",
                "status": "backlog",
                "leadAccountId": "acct_1",
                "targetDate": null,
                "repositories": ["github.com/acme/pay"],
                "createdBy": "acct_1",
                "createdAt": 1000,
                "updatedAt": 1000,
                "startedAt": null,
                "closedAt": null,
                "deletedAt": null,
                "deletedBy": null,
                "deletedByName": null
            })
            .to_string(),
        });
        entities.push(ReplicaEntity {
            collection: TASKS_COLLECTION.to_owned(),
            id: parent_tid.clone(),
            number: Some(1),
            data_json: json!({
                "id": parent_tid,
                "number": 1,
                "identifier": "PAY-1",
                "title": "Parent",
                "statusId": "status_accepted",
                "priority": "none",
                "ownerId": null,
                "dueDate": null,
                "descriptionMarkdown": "",
                "descriptionSource": "client",
                "projectId": synced_pid,
                "parentTaskId": null,
                "createdBy": "acct_1",
                "createdAt": 1000,
                "updatedAt": 1000,
                "deletedAt": null,
                "deletedBy": null
            })
            .to_string(),
        });
        entities.push(ReplicaEntity {
            collection: TASKS_COLLECTION.to_owned(),
            id: child_tid.clone(),
            number: Some(2),
            data_json: json!({
                "id": child_tid,
                "number": 2,
                "identifier": "PAY-2",
                "title": "Child",
                "statusId": "status_planned",
                "priority": "none",
                "ownerId": null,
                "dueDate": null,
                "descriptionMarkdown": "",
                "descriptionSource": "client",
                "projectId": null,
                "parentTaskId": parent_tid,
                "createdBy": "acct_1",
                "createdAt": 1000,
                "updatedAt": 1000,
                "deletedAt": null,
                "deletedBy": null
            })
            .to_string(),
        });
        entities.push(ReplicaEntity {
            collection: TASKS_COLLECTION.to_owned(),
            id: dup_tid.clone(),
            number: Some(3),
            data_json: json!({
                "id": dup_tid,
                "number": 3,
                "identifier": "PAY-3",
                "title": "Duplicate",
                "statusId": "status_duplicate",
                "priority": "none",
                "ownerId": null,
                "dueDate": null,
                "descriptionMarkdown": "",
                "descriptionSource": "client",
                "projectId": synced_pid,
                "parentTaskId": null,
                "createdBy": "acct_1",
                "createdAt": 1000,
                "updatedAt": 1000,
                "deletedAt": null,
                "deletedBy": null
            })
            .to_string(),
        });

        assert_eq!(
            store
                .apply_snapshot(
                    &scope,
                    "ws-pay",
                    1,
                    entities,
                    WorkspaceSyncMetadata {
                        key: "PAY".to_owned(),
                        role: WorkspaceRole::Owner,
                    },
                )
                .unwrap(),
            SyncResult::Ok
        );

        let view = store
            .read_project_view(&scope, "ws-pay", &synced_pid)
            .unwrap()
            .unwrap();
        assert_eq!(
            view.project.status,
            crate::workspace_replica::projects::ProjectStatus::Backlog
        );
        assert_eq!(view.progress.completed, 1);
        assert_eq!(view.progress.total, 2);
        assert_eq!(view.progress.ratio, Some(0.5));

        // Starting the child task offline auto-starts the inherited Project!
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
                        payload: json!({ "id": child_tid, "statusId": "status_in_progress" }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let auto_started = store
            .read_project_view(&scope, "ws-pay", &synced_pid)
            .unwrap()
            .unwrap();
        assert_eq!(
            auto_started.project.status,
            crate::workspace_replica::projects::ProjectStatus::InProgress
        );

        // Offline create -> update -> delete -> restore lifecycle.
        let offline_pid = Uuid::new_v4().to_string();
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: CREATE_PROJECT_MUTATION.to_owned(),
                        payload: json!({ "id": offline_pid, "name": "Offline Project" }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: UPDATE_PROJECT_MUTATION.to_owned(),
                        payload: json!({ "id": offline_pid, "status": "paused" }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let list = store.read_project_list(&scope, "ws-pay").unwrap().unwrap();
        assert_eq!(list.projects.len(), 2);

        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: DELETE_PROJECT_MUTATION.to_owned(),
                        payload: json!({ "id": offline_pid }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let hidden = store.read_project_list(&scope, "ws-pay").unwrap().unwrap();
        assert_eq!(hidden.projects.len(), 1);
        let tombstone = store
            .read_project_view(&scope, "ws-pay", &offline_pid)
            .unwrap()
            .unwrap();
        assert!(tombstone.project.deleted_at.is_some());
        assert_eq!(tombstone.project.deleted_by.as_deref(), Some("acct_1"));

        assert_eq!(
            store
                .enqueue(
                    &scope,
                    "ws-pay",
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: RESTORE_PROJECT_MUTATION.to_owned(),
                        payload: json!({ "id": offline_pid }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let restored_list = store.read_project_list(&scope, "ws-pay").unwrap().unwrap();
        assert_eq!(restored_list.projects.len(), 2);

        // Downgrade DB to v3 and reopen: migration 4..6 invalidate checkpoint while preserving offline view.
        store.close();
        {
            let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
            conn.execute_batch(
                "DELETE FROM replica_entities WHERE collection = 'project_events';
                 ALTER TABLE replica_sync DROP COLUMN needs_content_snapshot;
                 ALTER TABLE replica_outbox DROP COLUMN archived;
                 DROP TABLE IF EXISTS replica_snapshot_staging;
                 DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 4;",
            )
            .unwrap();
        }
        let upgraded = WorkspaceReplicaStore::open(&dir).expect("reopen upgraded store");
        assert_eq!(upgraded.checkpoint(&scope, "ws-pay").unwrap(), None);
        let offline_after_upgrade = upgraded
            .read_project_view(&scope, "ws-pay", &offline_pid)
            .unwrap()
            .unwrap();
        assert_eq!(offline_after_upgrade.project.name, "Offline Project");
        assert_eq!(
            offline_after_upgrade.project.status,
            crate::workspace_replica::projects::ProjectStatus::Paused
        );

        upgraded.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn documents_v4_metadata_only_soft_delete_and_offline_create_projection() {
        use crate::workspace_replica::sort_key::create_document_id_at;
        use crate::workspace_replica::types::{
            CREATE_DOCUMENT_MUTATION, create_workspace_document_list_item,
        };

        let dir = temp_state_dir("docs-v4");
        let store = WorkspaceReplicaStore::open(&dir).expect("open store");
        let scope = WorkspaceReplicaScope {
            service: "https://api.example.test".to_owned(),
            account_id: "acct-1".to_owned(),
            receipt_id: Some("rcpt-1".to_owned()),
        };
        let ws = Workspace {
            id: "019b0000-0000-7000-8000-000000000001".to_owned(),
            name: "Payments".to_owned(),
            key: "PAY".to_owned(),
            color: "tile-1".to_owned(),
            version: 1,
            role: WorkspaceRole::Owner,
            member_count: 2,
            members_can_invite: true,
            can_invite: true,
            created_at: 100,
            updated_at: 100,
        };
        store.save_catalog(&scope, vec![ws.clone()]).unwrap();

        let active_id = create_document_id_at(1_765_700_000_000);
        let deleted_id = create_document_id_at(1_765_700_000_001);
        let active_meta = create_workspace_document_list_item(
            active_id.clone(),
            "Checkout runbook".to_owned(),
            None,
            None,
            None,
            None,
            1_000,
            Some("acct-1".to_owned()),
        );
        let mut deleted_meta = create_workspace_document_list_item(
            deleted_id.clone(),
            "Old runbook".to_owned(),
            None,
            None,
            None,
            None,
            1_000,
            Some("acct-1".to_owned()),
        );
        deleted_meta.deleted_at = Some(2_000);

        let active_entity = parse_replica_entity(
            DOCUMENTS_COLLECTION,
            serde_json::to_value(&active_meta).unwrap(),
        )
        .unwrap()
        .unwrap();
        assert!(!active_entity.data_json.contains("\"markdown\""));
        let deleted_entity = parse_replica_entity(
            DOCUMENTS_COLLECTION,
            serde_json::to_value(&deleted_meta).unwrap(),
        )
        .unwrap()
        .unwrap();

        store
            .apply_snapshot(
                &scope,
                &ws.id,
                1,
                vec![active_entity, deleted_entity],
                WorkspaceSyncMetadata {
                    key: ws.key.clone(),
                    role: ws.role,
                },
            )
            .unwrap();

        let listed = store.read_document_list(&scope, &ws.id).unwrap().unwrap();
        assert_eq!(listed.documents.len(), 1);
        assert_eq!(listed.documents[0].id, active_id);
        assert_eq!(listed.documents[0].short_id, active_meta.short_id);

        let viewed = store
            .read_document_view(&scope, &ws.id, &active_id)
            .unwrap()
            .unwrap();
        assert_eq!(viewed.document.id, active_id);
        assert_eq!(viewed.document.markdown, "");
        assert_eq!(viewed.document.plain_text, "");
        assert_eq!(viewed.document.revision_number, 0);

        assert_eq!(
            store
                .read_document_view(&scope, &ws.id, &deleted_id)
                .unwrap(),
            Err(ReadContentError::DocumentNotFound)
        );

        // Offline document.create projects into document_list and document_view.
        let offline_id = create_document_id_at(1_765_700_000_050);
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    &ws.id,
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
                        payload: json!({ "id": offline_id, "title": "Offline draft" }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let listed_after = store.read_document_list(&scope, &ws.id).unwrap().unwrap();
        assert!(
            listed_after
                .documents
                .iter()
                .any(|d| d.id == offline_id && d.title == "Offline draft")
        );

        store.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn subtasks_move_optimistic_tree_and_legacy_outbox_migration() {
        let dir = temp_state_dir("subtasks-upgrade");
        let store = WorkspaceReplicaStore::open(&dir).expect("open store");
        let scope = WorkspaceReplicaScope {
            service: "https://api.example.test".to_owned(),
            account_id: "acct_owner".to_owned(),
            receipt_id: Some("rcpt_1".to_owned()),
        };
        let ws = Workspace {
            id: "019b0000-0000-7000-8000-000000000002".to_owned(),
            name: "Payments".to_owned(),
            key: "PAY".to_owned(),
            color: "tile-1".to_owned(),
            version: 1,
            role: WorkspaceRole::Owner,
            member_count: 1,
            members_can_invite: true,
            can_invite: true,
            created_at: 100,
            updated_at: 100,
        };
        store.save_catalog(&scope, vec![ws.clone()]).unwrap();

        let make_task_json = |id: &str, num: i64, parent: Option<&str>, project: Option<&str>| {
            json!({
                "id": id,
                "number": num,
                "identifier": format!("PAY-{num}"),
                "title": id,
                "statusId": "status_planned",
                "priority": "none",
                "ownerId": null,
                "dueDate": null,
                "descriptionMarkdown": "",
                "descriptionSource": "client",
                "projectId": project,
                "parentTaskId": parent,
                "createdBy": "acct_owner",
                "createdAt": 100,
                "updatedAt": 100,
                "deletedAt": null,
                "deletedBy": null
            })
        };

        let entities: Vec<ReplicaEntity> = [
            make_task_json("parent", 1, None, Some("proj_1")),
            make_task_json("first", 2, Some("parent"), Some("proj_1")),
            make_task_json("second", 3, Some("parent"), Some("proj_1")),
            make_task_json("third", 4, Some("parent"), Some("proj_1")),
        ]
        .into_iter()
        .map(|v| parse_replica_entity(TASKS_COLLECTION, v).unwrap().unwrap())
        .collect();

        store
            .apply_snapshot(
                &scope,
                &ws.id,
                5,
                entities,
                WorkspaceSyncMetadata {
                    key: ws.key.clone(),
                    role: ws.role,
                },
            )
            .unwrap();

        // Simulate legacy v5 database without sortKey and with legacy tasks.update(parentTaskId) outbox entries.
        let converted_id = Uuid::new_v4().to_string();
        let unsafe_id = Uuid::new_v4().to_string();
        let scope_id = scope.scope_key();
        store.close();
        {
            let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
            conn.execute_batch(
                "UPDATE replica_entities SET data = json_remove(data, '$.sortKey') WHERE collection = 'tasks';
                 ALTER TABLE replica_outbox DROP COLUMN archived;
                 DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 6;",
            )
            .unwrap();
            let now = now_unix_ms();
            conn.execute(
                "INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    scope_id,
                    ws.id,
                    converted_id,
                    serde_json::to_string(&json!({
                        "mutationId": converted_id,
                        "type": "tasks.update",
                        "payload": { "id": "third", "parentTaskId": null }
                    }))
                    .unwrap(),
                    now,
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    scope_id,
                    ws.id,
                    unsafe_id,
                    serde_json::to_string(&json!({
                        "mutationId": unsafe_id,
                        "type": "tasks.update",
                        "payload": { "id": "first", "parentTaskId": null, "title": "Keep this title" }
                    }))
                    .unwrap(),
                    now,
                ],
            )
            .unwrap();
        }

        // Reopen triggers MIG_6 (backfills sortKey + sets needs_content_snapshot) and upgrades outbox.
        let upgraded = WorkspaceReplicaStore::open(&dir).expect("reopen upgraded store");
        assert_eq!(upgraded.checkpoint(&scope, &ws.id).unwrap(), None);

        // Pending lossless parent edit was converted to tasks.move and projects cleanly in read_task_view!
        let next = upgraded
            .next_mutation(&scope)
            .unwrap()
            .expect("pending mutation");
        assert_eq!(next.mutation.mutation_id, converted_id);
        assert_eq!(next.mutation.mutation_type, MOVE_TASK_MUTATION);

        let third_view = upgraded
            .read_task_view(&scope, &ws.id, None, Some("third"))
            .unwrap()
            .unwrap();
        assert_eq!(third_view.task.parent_task_id, None);
        assert_eq!(third_view.task.sort_key, None);

        // First & second got provisional sortKey from MIG_6.
        let first_view = upgraded
            .read_task_view(&scope, &ws.id, None, Some("first"))
            .unwrap()
            .unwrap();
        assert_eq!(
            first_view.task.sort_key.as_deref(),
            Some("a00000000000000000002V")
        );

        // Offline tasks.move reparenting "third" back under "parent" before "second" shows up in read_task_view!
        assert_eq!(
            upgraded
                .enqueue(
                    &scope,
                    &ws.id,
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: MOVE_TASK_MUTATION.to_owned(),
                        payload: json!({
                            "ids": ["third"],
                            "parentTaskId": "parent",
                            "beforeTaskId": "second"
                        }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let moved_view = upgraded
            .read_task_view(&scope, &ws.id, None, Some("third"))
            .unwrap()
            .unwrap();
        assert_eq!(moved_view.task.parent_task_id.as_deref(), Some("parent"));
        assert!(moved_view.task.sort_key.is_some());
        assert_eq!(moved_view.task.project_id.as_deref(), Some("proj_1"));

        // Child tasks.create inherits parent's projectId and computes a sortKey.
        let child_id = Uuid::new_v4().to_string();
        assert_eq!(
            upgraded
                .enqueue(
                    &scope,
                    &ws.id,
                    ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string(),
                        mutation_type: CREATE_TASK_MUTATION.to_owned(),
                        payload: json!({
                            "id": child_id,
                            "title": "Subtask child",
                            "parentTaskId": "parent"
                        }),
                    },
                )
                .unwrap(),
            EnqueueResult::Ok
        );
        let child_view = upgraded
            .read_task_view(&scope, &ws.id, None, Some(&child_id))
            .unwrap()
            .unwrap();
        assert_eq!(child_view.task.project_id.as_deref(), Some("proj_1"));
        assert!(child_view.task.sort_key.is_some());

        // Unsafe multi-field edit was archived and survives prune_mutations_tx.
        upgraded.close();
        {
            let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
            conn.execute(
                "UPDATE replica_outbox SET finished_at = 1 WHERE mutation_id = ?1",
                params![unsafe_id],
            )
            .unwrap();
            prune_mutations_tx(&conn, &scope_id).unwrap();
            let (result, archived): (String, i64) = conn
                .query_row(
                    "SELECT result, archived FROM replica_outbox WHERE mutation_id = ?1",
                    params![unsafe_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(archived, 1);
            assert!(result.contains("reapply"));
        }

        let _ = fs::remove_dir_all(&dir);
    }
}

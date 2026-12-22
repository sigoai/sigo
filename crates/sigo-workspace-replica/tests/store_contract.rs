//! Black-box storage contract tests for the Workspace replica facade and workspace-replica.sqlite.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde_json::json;
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};
use sigo_store::{ensure_private_dir, open_query_only_existing};
use sigo_types::id::AccountId;
use sigo_types::time::{FakeClock, UnixMs};
use sigo_workspace_replica::*;
use uuid::Uuid;

fn acct(raw: &str) -> AccountId {
    AccountId::try_from(raw.to_owned()).unwrap()
}

fn test_clock() -> Arc<FakeClock> {
    Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)))
}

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
            "subTaskOrderKey": null,
            "manualOrderKey": "aV",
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
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).unwrap();
    let scope_a = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-a"),
        receipt_id: Some("receipt-a".to_owned()),
    };
    let scope_b = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-b"),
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

    // Verify offline completion SQL query matches `crates/sigo-cli/src/completion.rs` verbatim.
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
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).unwrap();

    // A separate SQLite WAL database simulating concurrent Access auth reads.
    let access_db = dir.join("access.sqlite");
    {
        let conn = Connection::open(&access_db).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE account_link (id INTEGER PRIMARY KEY, service TEXT NOT NULL, account_id TEXT NOT NULL);
             INSERT INTO account_link (id, service, account_id) VALUES (1, 'http://127.0.0.1:4000', 'acct-1');",
        )
        .unwrap();
    }

    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-1"),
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

    while !writer_done.load(Ordering::Acquire) || cli_read_us.len() < 40 {
        let t0 = Instant::now();
        let view = store
            .read_task_view(&scope, "ws-pay", Some(1), None)
            .unwrap()
            .unwrap();
        cli_read_us.push(t0.elapsed().as_micros());
        assert_eq!(view.task.number, Some(1));

        let t1 = Instant::now();
        let conn =
            Connection::open_with_flags(&access_db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        let access_acct: String = conn
            .query_row(
                "SELECT account_id FROM account_link WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        access_read_us.push(t1.elapsed().as_micros());
        assert_eq!(access_acct, "acct-1");

        if writer_done.load(Ordering::Acquire) && cli_read_us.len() >= 40 {
            break;
        }
    }

    writer_handle.join().unwrap();
    cli_read_us.sort_unstable();
    access_read_us.sort_unstable();
    let cli_p50_ms = f64::from(u32::try_from(cli_read_us[cli_read_us.len() / 2]).unwrap()) / 1000.0;
    let cli_p99_ms =
        f64::from(u32::try_from(cli_read_us[(cli_read_us.len() * 99) / 100]).unwrap()) / 1000.0;
    let access_p50_ms =
        f64::from(u32::try_from(access_read_us[access_read_us.len() / 2]).unwrap()) / 1000.0;
    let access_p99_ms =
        f64::from(u32::try_from(access_read_us[(access_read_us.len() * 99) / 100]).unwrap())
            / 1000.0;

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

    store.close();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn document_projection_merges_synced_entities_and_offline_outbox_overlay() {
    use CREATE_DOCUMENT_MUTATION;

    let dir = temp_state_dir("sigo-replica-docs");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).unwrap();
    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-doc"),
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
            "shortId": document_short_id_from_id(&synced_id),
            "sortKey": "aV",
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
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.sigo.test".to_owned(),
        account_id: acct("acct_1"),
        receipt_id: Some("rcpt_1".to_owned()),
    };
    let ws = sample_workspace("ws-pay", "PAY", "Payments", WorkspaceRole::Owner);
    assert!(store.save_catalog(&scope, vec![ws]).unwrap());

    let synced_pid = Uuid::new_v4().to_string();
    let parent_tid = Uuid::new_v4().to_string();
    let child_tid = Uuid::new_v4().to_string();
    let dup_tid = Uuid::new_v4().to_string();

    let mut entities: Vec<ReplicaEntity> = default_task_statuses()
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
            "subTaskOrderKey": null,
            "manualOrderKey": "aV",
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
            "subTaskOrderKey": null,
            "manualOrderKey": "aV",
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
            "subTaskOrderKey": null,
            "manualOrderKey": "aV",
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
    assert_eq!(view.project.status, ProjectStatus::Backlog);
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
    assert_eq!(auto_started.project.status, ProjectStatus::InProgress);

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
    let upgraded =
        WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).expect("reopen upgraded store");
    assert_eq!(upgraded.checkpoint(&scope, "ws-pay").unwrap(), None);
    let offline_after_upgrade = upgraded
        .read_project_view(&scope, "ws-pay", &offline_pid)
        .unwrap()
        .unwrap();
    assert_eq!(offline_after_upgrade.project.name, "Offline Project");
    assert_eq!(offline_after_upgrade.project.status, ProjectStatus::Paused);

    upgraded.close();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn documents_v4_metadata_only_soft_delete_and_offline_create_projection() {
    use create_document_id_at;
    use {CREATE_DOCUMENT_MUTATION, create_workspace_document_list_item};

    let dir = temp_state_dir("docs-v4");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct-1"),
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
    verify_subtasks_migration(false);
}

#[test]
fn sub_task_order_rename_preserves_existing_replica_keys() {
    verify_subtasks_migration(true);
}

#[test]
fn sub_task_order_rename_upgrades_retained_mutation_receipts() {
    let dir = temp_state_dir("sub-task-order-receipts");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).unwrap();
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct_owner"),
        receipt_id: Some("rcpt_1".to_owned()),
    };
    let ws = sample_workspace("ws-1", "PAY", "Payments", WorkspaceRole::Owner);
    store.save_catalog(&scope, vec![ws.clone()]).unwrap();
    store.close();
    let old_task = json!({"id": "task-1", "parentTaskId": "parent", "sortKey": "a1"});
    let old_root = json!({"id": "root", "parentTaskId": null, "sortKey": null});
    let document = json!({"id": "doc", "parentDocumentId": null, "sortKey": "a0"});
    let receipts = [
        ("move", "tasks.move", json!({"tasks": [old_task, old_root]})),
        (
            "batch",
            "tasks.createBatch",
            json!({"tasks": [{"task": old_task}]}),
        ),
        ("edit", "tasks.update", json!({"task": old_root})),
        ("document", "documents.move", json!({"document": document})),
        ("empty", "tasks.delete", json!(null)),
    ];
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        conn.execute_batch(
            "DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 7;",
        )
        .unwrap();
        for (id, kind, result) in receipts {
            conn.execute(
                "INSERT INTO replica_outbox
                   (scope_id, workspace_id, mutation_id, mutation, queued_at, ack_seq, result, finished_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 5, ?6, ?5)",
                params![
                    scope.scope_key(), ws.id, id,
                    json!({"mutationId": id, "type": kind, "payload": {}}).to_string(),
                    1_700_000_000_000_i64, result.to_string(),
                ],
            ).unwrap();
        }
        conn.execute(
            "INSERT INTO replica_outbox
               (scope_id, workspace_id, mutation_id, mutation, queued_at, result, error_code, finished_at)
             VALUES (?1, ?2, 'rejected', ?3, ?4, ?5, 'invalid', ?4)",
            params![scope.scope_key(), ws.id,
                json!({"mutationId": "rejected", "type": "tasks.update", "payload": {}}).to_string(),
                1_700_000_000_000_i64, json!("sortKey was invalid").to_string()],
        ).unwrap();
    }
    let upgraded = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).unwrap();
    let task = json!({"id": "task-1", "parentTaskId": "parent", "subTaskOrderKey": "a1"});
    let root = json!({"id": "root", "parentTaskId": null, "subTaskOrderKey": null});
    for (id, expected) in [
        ("move", json!({"tasks": [task, root]})),
        ("batch", json!({"tasks": [{"task": task}]})),
        ("edit", json!({"task": root})),
        ("document", json!({"document": document})),
        ("empty", json!(null)),
    ] {
        assert_eq!(
            upgraded.outcome(&scope, &ws.id, id).unwrap(),
            Some(MutationOutcome::Confirmed {
                seq: 5,
                result: expected
            })
        );
    }
    assert_eq!(
        upgraded.outcome(&scope, &ws.id, "rejected").unwrap(),
        Some(MutationOutcome::Rejected {
            code: "invalid".to_owned(),
            message: Some("sortKey was invalid".to_owned())
        })
    );
    upgraded.close();
    let _ = fs::remove_dir_all(&dir);
}

fn verify_subtasks_migration(pre_rename: bool) {
    let dir = temp_state_dir("subtasks-upgrade");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct_owner"),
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
            "subTaskOrderKey": parent.map(|_| format!("b{num:020}V")),
            "manualOrderKey": "aV",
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

    // Simulate either a legacy v5 database or a v6 database before the field rename.
    let converted_id = Uuid::new_v4().to_string();
    let unsafe_id = Uuid::new_v4().to_string();
    let scope_id = scope.scope_key();
    store.close();
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        if pre_rename {
            conn.execute_batch(
                "UPDATE replica_entities SET data = json_remove(json_set(data, '$.sortKey',
                   json_extract(data, '$.subTaskOrderKey')), '$.subTaskOrderKey') WHERE collection = 'tasks';
                 DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 7;",
            ).unwrap();
        } else {
            conn.execute_batch(
                "UPDATE replica_entities SET data = json_remove(data, '$.subTaskOrderKey') WHERE collection = 'tasks';
                 ALTER TABLE replica_outbox DROP COLUMN archived;
                 DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 6;",
            ).unwrap();
        }
        let now = 1_700_000_000_000_i64;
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

    // Reopen refreshes the snapshot and upgrades outbox mutations.
    let upgraded =
        WorkspaceReplicaStore::open_with_clock(&dir, test_clock()).expect("reopen upgraded store");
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
    assert_eq!(third_view.task.sub_task_order_key, None);

    // The rename preserves a v6 key; v5 receives a provisional key.
    let first_view = upgraded
        .read_task_view(&scope, &ws.id, None, Some("first"))
        .unwrap()
        .unwrap();
    assert_eq!(
        first_view.task.sub_task_order_key.as_deref(),
        Some(if pre_rename {
            "b00000000000000000002V"
        } else {
            "a00000000000000000002V"
        })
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
    assert!(moved_view.task.sub_task_order_key.is_some());
    assert_eq!(moved_view.task.project_id.as_deref(), Some("proj_1"));

    // Child tasks.create inherits parent's projectId and computes a subTaskOrderKey.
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
    assert!(child_view.task.sub_task_order_key.is_some());

    // Unsafe multi-field edit was archived and survives outbox pruning after one day.
    upgraded.close();
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        conn.execute(
            "UPDATE replica_outbox SET finished_at = 1 WHERE mutation_id = ?1",
            params![unsafe_id],
        )
        .unwrap();
    }
    let future_clock = Arc::new(FakeClock::new(UnixMs(
        1_700_000_000_000 + 2 * 24 * 60 * 60 * 1000,
    )));
    let pruner = WorkspaceReplicaStore::open_with_clock(&dir, future_clock).unwrap();
    assert_eq!(
        pruner
            .enqueue(
                &scope,
                &ws.id,
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string(),
                    mutation_type: UPDATE_TASK_MUTATION.to_owned(),
                    payload: json!({ "id": "first", "title": "Prune trigger" }),
                },
            )
            .unwrap(),
        EnqueueResult::Ok
    );
    pruner.close();
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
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

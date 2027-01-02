//! Black-box storage contract tests for the Workspace replica facade and workspace-replica.sqlite.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde_json::json;
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_store::{ensure_private_dir, open_query_only_existing};
use sigo_types::id::{AccountId, WorkspaceId};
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
        id: id.parse().unwrap(),
        address: None,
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
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": format!("Details for {title}"),
            "descriptionSource": "client",
            "projectId": null,
            "outcomeId": null,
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
fn task_writes_reject_unknown_fields_and_invalid_values_before_queueing() {
    for (kind, payload, field) in [
        (
            CREATE_TASK_MUTATION,
            json!({"id":"a","title":"Test","titel":"wrong"}),
            "titel",
        ),
        (
            CREATE_TASK_MUTATION,
            json!({"id":"a","title":"Test","descriptionMarkdown":"Text"}),
            "descriptionMarkdown",
        ),
        (
            CREATE_TASK_MUTATION,
            json!({"id":"a","title":"Test","parentTaskId":42}),
            "parentTaskId",
        ),
        (
            CREATE_TASK_MUTATION,
            json!({"id":"a","title":"Test","labelIds":[""]}),
            "labelIds",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","projectId":false}),
            "projectId",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","parentTaskId":"a"}),
            "parentTaskId",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","descriptionMarkdown":null}),
            "descriptionMarkdown",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","addLabelIds":"bug"}),
            "addLabelIds",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","removeLabelIds":[null]}),
            "removeLabelIds",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","labelIds":["bug"]}),
            "labelIds",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"  ", "title":"Title"}),
            "id",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","parentTaskId":"  "}),
            "parentTaskId",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","projectId":"\t"}),
            "projectId",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","statusId":" "}),
            "statusId",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","dueDate":"0099-01-01"}),
            "dueDate",
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({"id":"a","dueDate":"+100-01-01"}),
            "dueDate",
        ),
        (UPDATE_TASK_MUTATION, json!({"id":"a"}), "field"),
        (
            POST_COMMENT_MUTATION,
            json!({"id":"a","subject":{"kind":"task","id":"b"},"body":"test","title":"bad"}),
            "title",
        ),
    ] {
        let mutation = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
            mutation_type: kind.to_owned(),
            payload,
        };
        let error = validate_replica_mutation(&mutation)
            .unwrap_err()
            .to_string();
        assert!(error.contains(field), "{error} should identify {field}");
    }
}

#[test]
fn invalid_assignees_are_rejected_before_queueing() {
    for payload in [
        json!({"id": "task-1", "ownerId": "acct-a"}),
        json!({"id": "task-1", "assignee": "acct-a"}),
        json!({"id": "task-1", "assignee": {"kind": "member", "accountId": ""}}),
        json!({"id": "task-1", "assignee": {"kind": "member", "accountId": "acct-a", "botId": "bot-a"}}),
        json!({"id": "task-1", "assignee": {"kind": "bot", "botId": "bot-a"}}),
    ] {
        let mutation = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
            mutation_type: UPDATE_TASK_MUTATION.to_owned(),
            payload,
        };
        assert!(validate_replica_mutation(&mutation).is_err());
    }
}

#[tokio::test]
async fn optimistic_overlay_and_forget_secure_delete_and_completion_schema_parity() {
    let dir = temp_state_dir("sigo-replica-store");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    let scope_a = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-a"),
        receipt_id: Some("receipt-a".parse().unwrap()),
    };
    let scope_b = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-b"),
        receipt_id: Some("receipt-b".parse().unwrap()),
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
            .await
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
            .await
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
                &"ws-pay".parse().unwrap(),
                5,
                entries_a,
                WorkspaceSyncMetadata {
                    key: "PAY".to_owned(),
                    role: WorkspaceRole::Owner,
                }
            )
            .await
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
                &"ws-ops".parse().unwrap(),
                2,
                entries_b,
                WorkspaceSyncMetadata {
                    key: "OPS".to_owned(),
                    role: WorkspaceRole::Owner,
                }
            )
            .await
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
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: m1.parse().unwrap(),
                    mutation_type: CREATE_TASK_MUTATION.to_owned(),
                    payload: json!({ "id": new_task_id, "title": "Queued offline task", "assignee": {"kind": "member", "accountId": "acct-b"} }),
                }
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let m2 = Uuid::new_v4().to_string();
    assert_eq!(
        store
            .enqueue(
                &scope_a,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: m2.parse().unwrap(),
                    mutation_type: UPDATE_TASK_MUTATION.to_owned(),
                    payload: json!({ "id": "task-1", "title": "Updated offline title", "assignee": {"kind": "member", "accountId": "acct-a"} }),
                }
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let c1 = Uuid::new_v4().to_string();
    let m3 = Uuid::new_v4().to_string();
    assert_eq!(
        store
            .enqueue(
                &scope_a,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: m3.parse().unwrap(),
                    mutation_type: POST_COMMENT_MUTATION.to_owned(),
                    payload: json!({ "id": c1, "subject":{"kind":"task","id":"task-1"}, "body": "Offline comment" }),
                }
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );

    let viewed = store
        .read_task_view(&scope_a, &"ws-pay".parse().unwrap(), Some(1), None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(viewed.task.title, "Updated offline title");
    assert_eq!(
        serde_json::to_value(&viewed.task).unwrap()["assignee"],
        json!({"kind": "member", "accountId": "acct-a"})
    );
    assert_eq!(viewed.comment_threads.len(), 1);
    assert_eq!(
        viewed.comment_threads[0].comments[0].body.as_deref(),
        Some("Offline comment")
    );

    let queued_view = store
        .read_task_view(
            &scope_a,
            &"ws-pay".parse().unwrap(),
            None,
            Some(&new_task_id.parse().unwrap()),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(queued_view.task.title, "Queued offline task");
    assert_eq!(queued_view.task.number, None);
    assert_eq!(
        serde_json::to_value(&queued_view.task).unwrap()["assignee"],
        json!({"kind": "member", "accountId": "acct-b"})
    );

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
    store.forget(&scope_a).await.unwrap();
    assert!(store.receipt_revoked(&scope_a).await.unwrap());
    assert!(!store.receipt_revoked(&scope_b).await.unwrap());
    store.close().await;

    let bytes = fs::read(&db_path).unwrap();
    let raw_str = String::from_utf8_lossy(&bytes);
    assert!(!raw_str.contains("Secret Payment Settlement"));
    assert!(!raw_str.contains("Payments"));
    assert!(raw_str.contains("Operations Retained"));

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn query_only_cli_and_access_reads_are_never_blocked_by_large_replica_batch_writes() {
    let dir = temp_state_dir("sigo-replica-concurrency");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();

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
        .await
        .unwrap();
    let mut initial = status_entities();
    initial.push(sample_task_entity("seed-1", 1, "Initial task", "high"));
    store
        .apply_snapshot(
            &scope,
            &"ws-pay".parse().unwrap(),
            1,
            initial,
            WorkspaceSyncMetadata {
                key: "PAY".to_owned(),
                role: WorkspaceRole::Owner,
            },
        )
        .await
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
    let writer_handle = tokio::spawn(async move {
        let started = Instant::now();
        let res = writer_store
            .apply_snapshot(
                &writer_scope,
                &"ws-pay".parse().unwrap(),
                2,
                big_batch,
                WorkspaceSyncMetadata {
                    key: "PAY".to_owned(),
                    role: WorkspaceRole::Owner,
                },
            )
            .await
            .unwrap();
        assert_eq!(res, SyncResult::Ok);
        writer_flag.store(true, Ordering::Release);
        started.elapsed()
    });

    let mut cli_read_us = Vec::new();
    let mut access_read_us = Vec::new();

    while !writer_done.load(Ordering::Acquire) || cli_read_us.len() < 40 {
        let t0 = Instant::now();
        let view = store
            .read_task_view(&scope, &"ws-pay".parse().unwrap(), Some(1), None)
            .await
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

    let write_ms = writer_handle.await.unwrap().as_secs_f64() * 1000.0;
    cli_read_us.sort_unstable();
    access_read_us.sort_unstable();
    let cli_p50_ms = f64::from(u32::try_from(cli_read_us[cli_read_us.len() / 2]).unwrap()) / 1000.0;
    let cli_max_ms = f64::from(u32::try_from(*cli_read_us.last().unwrap()).unwrap()) / 1000.0;
    let access_p50_ms =
        f64::from(u32::try_from(access_read_us[access_read_us.len() / 2]).unwrap()) / 1000.0;
    let access_max_ms = f64::from(u32::try_from(*access_read_us.last().unwrap()).unwrap()) / 1000.0;

    eprintln!(
        "Concurrent batch write of 5000 rows in {write_ms:.0}ms, {} samples: CLI read p50={cli_p50_ms:.2}ms max={cli_max_ms:.2}ms | Access read p50={access_p50_ms:.2}ms max={access_max_ms:.2}ms",
        cli_read_us.len()
    );
    // The snapshot is one transaction, so a blocked read takes about as long as the whole write. Comparing with the
    // write holds on a busy computer, where a fixed limit for the slowest read measures the scheduler.
    assert!(
        cli_max_ms < write_ms / 2.0,
        "a CLI query_only read waited for the batch write: {cli_max_ms:.2}ms of {write_ms:.0}ms"
    );
    assert!(
        access_max_ms < write_ms / 2.0,
        "an Access read waited for the batch write: {access_max_ms:.2}ms of {write_ms:.0}ms"
    );
    assert!(
        cli_p50_ms < 10.0,
        "CLI query_only reads are slow during a batch write: p50={cli_p50_ms:.2}ms"
    );
    assert!(
        access_p50_ms < 10.0,
        "Access reads are slow during a batch write: p50={access_p50_ms:.2}ms"
    );

    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn document_projection_merges_synced_entities_and_offline_outbox_overlay() {
    use CREATE_DOCUMENT_MUTATION;

    let dir = temp_state_dir("sigo-replica-docs");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-doc"),
        receipt_id: Some("receipt-doc".parse().unwrap()),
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
        .await
        .unwrap();

    let synced_id = Uuid::new_v4().to_string();
    let synced_doc = parse_replica_entity(
        DOCUMENTS_COLLECTION,
        json!({
            "id": synced_id,
            "shortId": document_short_id_from_id(&synced_id.parse().unwrap()),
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
                &"ws-han".parse().unwrap(),
                3,
                vec![synced_doc],
                WorkspaceSyncMetadata {
                    key: "HAN".to_owned(),
                    role: WorkspaceRole::Owner,
                }
            )
            .await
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
                &"ws-han".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: mutation_id.parse().unwrap(),
                    mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
                    payload: json!({
                        "id": offline_id,
                        "title": "Offline draft",
                        "parentId": synced_id
                    }),
                }
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );

    // List returns both synced and queued documents without markdown bodies.
    let list = store
        .read_document_list(&scope, &"ws-han".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(list.documents.len(), 2);
    let offline_item = list
        .documents
        .iter()
        .find(|d| d.id.as_str() == offline_id)
        .expect("offline document visible in list");
    assert_eq!(offline_item.title, "Offline draft");
    assert_eq!(
        offline_item
            .parent_id
            .as_ref()
            .map(sigo_types::id::DocumentId::as_str),
        Some(synced_id.as_str())
    );

    // View returns empty content locally (metadata-only replica, ADR-0069; live content is fetched online).
    let synced_view = store
        .read_document_view(
            &scope,
            &"ws-han".parse().unwrap(),
            &synced_id.parse().unwrap(),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(synced_view.document.title, "Field guide");
    assert_eq!(synced_view.document.markdown, "");

    let offline_view = store
        .read_document_view(
            &scope,
            &"ws-han".parse().unwrap(),
            &offline_id.parse().unwrap(),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(offline_view.document.title, "Offline draft");
    assert_eq!(offline_view.document.markdown, "");

    // Unknown document returns DocumentNotFound.
    let missing = store
        .read_document_view(
            &scope,
            &"ws-han".parse().unwrap(),
            &Uuid::new_v4().to_string().parse().unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing, Err(ReadContentError::DocumentNotFound));

    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn project_optimistic_lifecycle_progress_and_task_auto_start() {
    let dir = temp_state_dir("project-optimistic");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.sigo.test".to_owned(),
        account_id: acct("acct_1"),
        receipt_id: Some("rcpt_1".parse().unwrap()),
    };
    let ws = sample_workspace("ws-pay", "PAY", "Payments", WorkspaceRole::Member);
    assert!(store.save_catalog(&scope, vec![ws]).await.unwrap());

    let synced_pid = Uuid::new_v4().to_string();
    let parent_tid = Uuid::new_v4().to_string();
    let child_tid = Uuid::new_v4().to_string();
    let dup_tid = Uuid::new_v4().to_string();

    let mut entities: Vec<ReplicaEntity> = default_task_statuses()
        .into_iter()
        .map(|s| ReplicaEntity {
            collection: TASK_STATUSES_COLLECTION.to_owned(),
            id: s.id.to_string(),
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
            "status": "planned",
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
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": "",
            "descriptionSource": "client",
            "projectId": synced_pid,
            "outcomeId": null,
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
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": "",
            "descriptionSource": "client",
            "projectId": null,
            "outcomeId": null,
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
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": "",
            "descriptionSource": "client",
            "projectId": synced_pid,
            "outcomeId": null,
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
                &"ws-pay".parse().unwrap(),
                1,
                entities,
                WorkspaceSyncMetadata {
                    key: "PAY".to_owned(),
                    role: WorkspaceRole::Member,
                },
            )
            .await
            .unwrap(),
        SyncResult::Ok
    );

    let view = store
        .read_project_view(&scope, &"ws-pay".parse().unwrap(), &synced_pid)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(view.project.status, ProjectStatus::Planned);
    assert_eq!(view.outcomes, []);
    assert_eq!(view.progress.completed, 0);
    assert_eq!(view.progress.total, 0);
    assert_eq!(view.progress.ratio, None);

    let wid = "ws-pay".parse().unwrap();
    for (index, (mutation_type, payload)) in [
        (
            UPDATE_PROJECT_MUTATION,
            json!({"id":synced_pid,"via":"Codex","status":"completed"}),
        ),
        (
            UPDATE_PROJECT_MUTATION,
            json!({"id":synced_pid,"via":"Codex","leadAccountId":"acct_2"}),
        ),
        (
            DELETE_PROJECT_MUTATION,
            json!({"id":synced_pid,"via":"Codex"}),
        ),
        (
            UPDATE_PROJECT_MUTATION,
            json!({"id":synced_pid,"leadAccountId":"acct_2"}),
        ),
        (
            UPDATE_PROJECT_MUTATION,
            json!({"id":synced_pid,"name":"Taken","status":"paused"}),
        ),
        (DELETE_PROJECT_MUTATION, json!({"id":synced_pid})),
    ]
    .into_iter()
    .enumerate()
    {
        let mutation = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
            mutation_type: mutation_type.to_owned(),
            payload,
        };
        assert_eq!(
            store.enqueue(&scope, &wid, mutation).await.unwrap(),
            EnqueueResult::Ok
        );
        let current = store
            .read_project_view(&scope, &wid, &synced_pid)
            .await
            .unwrap()
            .unwrap()
            .project;
        assert_eq!(current.status, ProjectStatus::Planned);
        assert_eq!(current.name, "Settlement");
        assert_eq!(
            current.lead_account_id,
            Some(acct(if index < 3 { "acct_1" } else { "acct_2" }))
        );
        assert_eq!(current.deleted_at, None);
    }
    // Starting the child task offline auto-starts the inherited Project!
    assert_eq!(
        store
            .enqueue(
                &scope,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: UPDATE_TASK_MUTATION.to_owned(),
                    payload: json!({ "id": child_tid, "statusId": "status_in_progress" }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let auto_started = store
        .read_project_view(&scope, &"ws-pay".parse().unwrap(), &synced_pid)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(auto_started.project.status, ProjectStatus::InProgress);

    // Offline create -> update -> delete -> restore lifecycle.
    let offline_pid = Uuid::new_v4().to_string();
    assert_eq!(
        store
            .enqueue(
                &scope,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: CREATE_PROJECT_MUTATION.to_owned(),
                    payload: json!({ "id": offline_pid, "name": "Offline Project" }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    assert_eq!(
        store
            .enqueue(
                &scope,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: UPDATE_PROJECT_MUTATION.to_owned(),
                    payload: json!({ "id": offline_pid, "status": "paused" }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let list = store
        .read_project_list(&scope, &"ws-pay".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(list.projects.len(), 2);

    assert_eq!(
        store
            .enqueue(
                &scope,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: DELETE_PROJECT_MUTATION.to_owned(),
                    payload: json!({ "id": offline_pid }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let hidden = store
        .read_project_list(&scope, &"ws-pay".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(hidden.projects.len(), 1);
    let tombstone = store
        .read_project_view(&scope, &"ws-pay".parse().unwrap(), &offline_pid)
        .await
        .unwrap()
        .unwrap();
    assert!(tombstone.project.deleted_at.is_some());
    assert_eq!(
        tombstone.project.deleted_by.as_ref().map(AccountId::as_str),
        Some("acct_1")
    );

    assert_eq!(
        store
            .enqueue(
                &scope,
                &"ws-pay".parse().unwrap(),
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: RESTORE_PROJECT_MUTATION.to_owned(),
                    payload: json!({ "id": offline_pid }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let restored_list = store
        .read_project_list(&scope, &"ws-pay".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored_list.projects.len(), 2);

    // A v3 database predates contract versions: it opens, takes a new snapshot, and never replays its
    // queued changes.
    store.close().await;
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        conn.execute_batch(
            "DELETE FROM replica_entities WHERE collection = 'project_events';
             ALTER TABLE replica_sync DROP COLUMN needs_content_snapshot;
             DROP TRIGGER retire_workspace_write;
             DROP TABLE replica_retired_writes;
             ALTER TABLE replica_outbox DROP COLUMN recovery_generation;
             ALTER TABLE replica_workspaces DROP COLUMN recovery_generation;
             ALTER TABLE replica_workspaces DROP COLUMN resetting;
             ALTER TABLE replica_outbox DROP COLUMN archived;
             ALTER TABLE replica_outbox DROP COLUMN contract_version;
             ALTER TABLE replica_outbox DROP COLUMN told_at;
             DROP TABLE replica_contract;
             DROP TABLE replica_rejected_starts;
             DROP TABLE IF EXISTS replica_snapshot_staging;
             DROP INDEX replica_comment_threads_by_subject;
             DROP INDEX replica_comments_by_thread;
             DROP INDEX replica_deliveries_by_task;
             DELETE FROM schema_migrations WHERE namespace = 'workspace_replica' AND version >= 4;",
        )
        .unwrap();
    }
    let upgraded = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .expect("reopen upgraded store");
    assert_eq!(
        upgraded
            .checkpoint(&scope, &"ws-pay".parse().unwrap())
            .await
            .unwrap(),
        None
    );
    assert_eq!(upgraded.next_mutation(&scope).await.unwrap(), None);

    upgraded.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn documents_v4_metadata_only_soft_delete_and_offline_create_projection() {
    use create_document_id_at;
    use {CREATE_DOCUMENT_MUTATION, create_workspace_document_list_item};

    let dir = temp_state_dir("docs-v4");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct-1"),
        receipt_id: Some("rcpt-1".parse().unwrap()),
    };
    let ws = Workspace {
        id: "019b0000-0000-7000-8000-000000000001".parse().unwrap(),
        address: None,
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
    store.save_catalog(&scope, vec![ws.clone()]).await.unwrap();

    let active_id = create_document_id_at(1_765_700_000_000);
    let deleted_id = create_document_id_at(1_765_700_000_001);
    let active_meta = create_workspace_document_list_item(
        active_id.clone().parse().unwrap(),
        "Checkout runbook".to_owned(),
        None,
        None,
        None,
        None,
        1_000,
        Some("acct-1".parse().unwrap()),
    );
    let mut deleted_meta = create_workspace_document_list_item(
        deleted_id.clone().parse().unwrap(),
        "Old runbook".to_owned(),
        None,
        None,
        None,
        None,
        1_000,
        Some("acct-1".parse().unwrap()),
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
        .await
        .unwrap();

    let listed = store
        .read_document_list(&scope, &ws.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(listed.documents.len(), 1);
    assert_eq!(listed.documents[0].id, active_id.parse().unwrap());
    assert_eq!(listed.documents[0].short_id, active_meta.short_id);

    let viewed = store
        .read_document_view(&scope, &ws.id, &active_id.parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(viewed.document.id, active_id.parse().unwrap());
    assert_eq!(viewed.document.markdown, "");
    assert_eq!(viewed.document.plain_text, "");
    assert_eq!(viewed.document.revision_number, 0);

    assert_eq!(
        store
            .read_document_view(&scope, &ws.id, &deleted_id.parse().unwrap())
            .await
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
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
                    payload: json!({ "id": offline_id, "title": "Offline draft" }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let listed_after = store
        .read_document_list(&scope, &ws.id)
        .await
        .unwrap()
        .unwrap();
    assert!(
        listed_after
            .documents
            .iter()
            .any(|d| d.id.as_str() == offline_id && d.title == "Offline draft")
    );

    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn subtasks_move_optimistic_tree() {
    let dir = temp_state_dir("subtasks-move");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .expect("open store");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct_owner"),
        receipt_id: Some("rcpt_1".parse().unwrap()),
    };
    let ws = Workspace {
        id: "019b0000-0000-7000-8000-000000000002".parse().unwrap(),
        address: None,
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
    store.save_catalog(&scope, vec![ws.clone()]).await.unwrap();

    let make_task_json = |id: &str, num: i64, parent: Option<&str>, project: Option<&str>| {
        json!({
            "id": id,
            "number": num,
            "identifier": format!("PAY-{num}"),
            "title": id,
            "statusId": "status_planned",
            "priority": "none",
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": "",
            "descriptionSource": "client",
            "projectId": project,
            "outcomeId": null,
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
        .await
        .unwrap();

    // An offline tasks.move to the top level clears the parent and its Sub-task order.
    assert_eq!(
        store
            .enqueue(
                &scope,
                &ws.id,
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: MOVE_TASK_MUTATION.to_owned(),
                    payload: json!({ "ids": ["third"], "parentTaskId": null }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let third_view = store
        .read_task_view(&scope, &ws.id, None, Some(&"third".parse().unwrap()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(third_view.task.parent_task_id, None);
    assert_eq!(third_view.task.sub_task_order_key, None);

    // Offline tasks.move reparenting "third" back under "parent" before "second" shows up in read_task_view!
    assert_eq!(
        store
            .enqueue(
                &scope,
                &ws.id,
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: MOVE_TASK_MUTATION.to_owned(),
                    payload: json!({
                        "ids": ["third"],
                        "parentTaskId": "parent",
                        "beforeTaskId": "second"
                    }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let moved_view = store
        .read_task_view(&scope, &ws.id, None, Some(&"third".parse().unwrap()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        moved_view
            .task
            .parent_task_id
            .as_ref()
            .map(sigo_types::id::TaskId::as_str),
        Some("parent")
    );
    assert!(moved_view.task.sub_task_order_key.is_some());
    assert_eq!(
        moved_view
            .task
            .project_id
            .as_ref()
            .map(sigo_types::id::ProjectId::as_str),
        Some("proj_1")
    );

    // Child tasks.create inherits parent's projectId and computes a subTaskOrderKey.
    let child_id = Uuid::new_v4().to_string();
    assert_eq!(
        store
            .enqueue(
                &scope,
                &ws.id,
                ReplicaMutation {
                    mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                    mutation_type: CREATE_TASK_MUTATION.to_owned(),
                    payload: json!({
                        "id": child_id,
                        "title": "Subtask child",
                        "parentTaskId": "parent"
                    }),
                },
            )
            .await
            .unwrap(),
        EnqueueResult::Ok
    );
    let child_view = store
        .read_task_view(&scope, &ws.id, None, Some(&child_id.parse().unwrap()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        child_view
            .task
            .project_id
            .as_ref()
            .map(sigo_types::id::ProjectId::as_str),
        Some("proj_1")
    );
    assert!(child_view.task.sub_task_order_key.is_some());

    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn contract_version_change_rebuilds_the_replica_and_keeps_queued_changes() {
    let dir = temp_state_dir("contract-rebuild");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct("acct_owner"),
        receipt_id: Some("rcpt_1".parse().unwrap()),
    };
    let ws = sample_workspace("ws-1", "PAY", "Payments", WorkspaceRole::Owner);
    let edit = |title: &str| ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
        payload: json!({ "id": "task-1", "title": title }),
    };
    let queued = edit("Edited before the update");

    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    store.save_catalog(&scope, vec![ws.clone()]).await.unwrap();
    store
        .apply_snapshot(
            &scope,
            &ws.id,
            5,
            vec![sample_task_entity("task-1", 1, "Synced", "none")],
            WorkspaceSyncMetadata {
                key: ws.key.clone(),
                role: ws.role,
            },
        )
        .await
        .unwrap();
    let unseen = edit("Accepted but not pulled");
    store.enqueue(&scope, &ws.id, unseen.clone()).await.unwrap();
    let entry = store.next_mutation(&scope).await.unwrap().unwrap();
    store.begin_attempt(&scope, &entry).await.unwrap();
    store
        .finish_mutation(
            &scope,
            &entry,
            MutationOutcome::Confirmed {
                seq: 6,
                result: json!({}),
            },
        )
        .await
        .unwrap();
    store.enqueue(&scope, &ws.id, queued.clone()).await.unwrap();
    store.close().await;

    // Reopening with the same contract keeps the replica and still sends the queued change.
    let same = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    assert_eq!(same.checkpoint(&scope, &ws.id).await.unwrap(), Some(5));
    assert!(same.next_mutation(&scope).await.unwrap().is_some());
    same.close().await;

    {
        // The state a build with an older contract version leaves behind.
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        conn.execute_batch(
            "UPDATE replica_contract SET version = version - 1;
             UPDATE replica_outbox SET contract_version = contract_version - 1;",
        )
        .unwrap();
    }

    let updated = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    assert_eq!(
        updated.checkpoint(&scope, &ws.id).await.unwrap(),
        None,
        "the next pull must take a full snapshot"
    );
    assert_eq!(
        updated
            .read_task_view(&scope, &ws.id, None, Some(&"task-1".parse().unwrap()))
            .await
            .unwrap(),
        Err(ReadContentError::SyncPending),
        "rows in the older shape are gone"
    );
    assert!(updated.catalog(&scope).await.unwrap().is_some());

    assert_eq!(
        updated.unsent_changes(&scope).await.unwrap()[0].mutation,
        unseen
    );
    // The queued change is never replayed, and its content stays on this device.
    assert_eq!(updated.next_mutation(&scope).await.unwrap(), None);
    let Some(MutationOutcome::Rejected { code, message }) = updated
        .outcome(&scope, &ws.id, &queued.mutation_id)
        .await
        .unwrap()
    else {
        panic!("the outdated change must be reported as rejected");
    };
    assert_eq!(code, "sync_contract_mismatch");
    assert!(message.unwrap().contains("older version of Sigo"));

    // New changes carry the current contract version and outlive the pruning of finished entries.
    let current = edit("Edited after the update");
    updated
        .enqueue(&scope, &ws.id, current.clone())
        .await
        .unwrap();
    let next = updated.next_mutation(&scope).await.unwrap().unwrap();
    assert_eq!(next.mutation, current);
    updated.close().await;
    let later = Arc::new(FakeClock::new(UnixMs(
        1_700_000_000_000 + 2 * 24 * 60 * 60 * 1000,
    )));
    let pruned = WorkspaceReplicaStore::open_with_clock(&dir, later)
        .await
        .unwrap();
    pruned
        .enqueue(&scope, &ws.id, edit("Prune trigger"))
        .await
        .unwrap();
    pruned.close().await;
    let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
    let kept: String = conn
        .query_row(
            "SELECT mutation FROM replica_outbox WHERE mutation_id = ?1",
            params![queued.mutation_id.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    assert!(kept.contains("Edited before the update"));
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn workspace_heads_survive_restart_and_rejection_is_visible_before_the_first_pull() {
    let dir = temp_state_dir("sigo-work-heads");
    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".into(),
        account_id: acct("acct-a"),
        receipt_id: Some("receipt-a".parse().unwrap()),
    };
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    store
        .save_catalog(
            &scope,
            vec![
                sample_workspace("pay", "PAY", "Payments", WorkspaceRole::Owner),
                sample_workspace("ops", "OPS", "Operations", WorkspaceRole::Owner),
            ],
        )
        .await
        .unwrap();
    for (workspace, id) in [("pay", "one"), ("pay", "two"), ("ops", "three")] {
        let mutation = ReplicaMutation {
            mutation_id: id.parse().unwrap(),
            mutation_type: "tasks.startWork".into(),
            payload: json!({"taskId":"task","agentName":"Claude Code","environmentId":"mac","startedAt":1}),
        };
        store
            .enqueue(&scope, &workspace.parse().unwrap(), mutation)
            .await
            .unwrap();
    }
    store.close().await;
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    let entries = store.pending_mutations(&scope).await.unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].mutation.mutation_id.as_str(), "one");
    let other = &entries[1];
    assert_eq!(other.mutation.mutation_id.as_str(), "three");
    let task = "task".parse().unwrap();
    let reason = "This Task is already being worked on Office PC.";
    store
        .finish_mutation(
            &scope,
            other,
            MutationOutcome::Rejected {
                code: "usage".into(),
                message: Some(reason.into()),
            },
        )
        .await
        .unwrap();
    let check = async |store: &WorkspaceReplicaStore| {
        store
            .check_work(
                &scope,
                &other.workspace_id,
                &task,
                &other.mutation.mutation_id,
            )
            .await
            .unwrap()
    };
    assert_eq!(check(&store).await, WorkCheck::Rejected(reason.into()));
    assert_eq!(store.pending_mutations(&scope).await.unwrap().len(), 1);
    // The offline report follows the refused start while the Runtime is away.
    let report = ReplicaMutation {
        mutation_id: "report".parse().unwrap(),
        mutation_type: "tasks.endWork".into(),
        payload: json!({"taskId":"task","workId":"three","environmentId":"mac","outcome":"abandoned"}),
    };
    store
        .enqueue(&scope, &other.workspace_id, report.clone())
        .await
        .unwrap();
    let end = store
        .pending_mutations(&scope)
        .await
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(end.mutation, report);
    store
        .finish_mutation(
            &scope,
            &end,
            MutationOutcome::Rejected {
                code: "usage".into(),
                message: None,
            },
        )
        .await
        .unwrap();
    store.close().await;

    let clock = test_clock();
    clock.advance(Duration::from_hours(48));
    let store = WorkspaceReplicaStore::open_with_clock(&dir, Arc::<FakeClock>::clone(&clock))
        .await
        .unwrap();
    let mut next = other.mutation.clone();
    next.mutation_id = "later".parse().unwrap();
    store
        .enqueue(&scope, &other.workspace_id, next)
        .await
        .unwrap();
    store.close().await;
    let store = WorkspaceReplicaStore::open_with_clock(&dir, clock)
        .await
        .unwrap();
    for id in [&other.mutation.mutation_id, &report.mutation_id] {
        assert_eq!(
            store
                .outcome(&scope, &other.workspace_id, id)
                .await
                .unwrap(),
            None
        );
    }
    assert_eq!(
        store
            .enqueue(&scope, &other.workspace_id, other.mutation.clone())
            .await
            .unwrap(),
        EnqueueResult::Conflict
    );
    assert_eq!(check(&store).await, WorkCheck::Rejected(reason.into()));
    store
        .remove_workspace(&scope, &other.workspace_id)
        .await
        .unwrap();
    assert_eq!(check(&store).await, WorkCheck::Pending);
    store.close().await;
}

fn synced_thread(id: &str, task_id: &str) -> ReplicaEntity {
    parse_replica_entity(
        COMMENT_THREADS_COLLECTION,
        json!({ "id": id, "subject":{"kind":"task","id":task_id}, "resolution": null }),
    )
    .unwrap()
    .unwrap()
}

fn synced_comment(id: &str, thread_id: &str, created_at: i64) -> ReplicaEntity {
    parse_replica_entity(
        COMMENTS_COLLECTION,
        json!({
            "id": id, "subject":{"kind":"task","id":"task-1"}, "threadId": thread_id, "body": format!("Text of {id}"),
            "authorId": "acct-bea", "authorName": "Bea", "via": "Codex",
            "createdAt": created_at, "editedAt": null, "deletedAt": null
        }),
    )
    .unwrap()
    .unwrap()
}

fn resolved_thread(id: &str, task_id: &str) -> ReplicaEntity {
    parse_replica_entity(
        COMMENT_THREADS_COLLECTION,
        json!({
            "id": id, "subject":{"kind":"task","id":task_id},
            "resolution": {
                "resolvedBy": "acct-bea", "resolvedByName": "Bea", "resolvedAt": 30,
                "conclusionId": null
            }
        }),
    )
    .unwrap()
    .unwrap()
}

/// A Guest reads the discussion of one Task, and adds to it offline: a reply to a synced thread, which
/// opens it again, a thread of their own and a reply to that. Everything else stays closed to them.
#[tokio::test]
async fn a_guest_comments_offline_in_threads() {
    let store = WorkspaceReplicaStore::open_in_memory(test_clock()).unwrap();
    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-gus"),
        receipt_id: None,
    };
    let workspace_id = "ws-pay".parse().unwrap();
    let workspace = sample_workspace("ws-pay", "PAY", "Payments", WorkspaceRole::Guest);
    assert!(store.save_catalog(&scope, vec![workspace]).await.unwrap());
    let mut entries = status_entities();
    entries.extend([
        sample_task_entity("task-1", 1, "Pay suppliers", "none"),
        sample_task_entity("task-2", 2, "Another Task", "none"),
        resolved_thread("later", "task-1"),
        resolved_thread("first", "task-1"),
        synced_thread("elsewhere", "task-2"),
        synced_comment("later", "later", 20),
        synced_comment("answer", "first", 12),
        synced_comment("first", "first", 10),
        synced_comment("elsewhere", "elsewhere", 1),
    ]);
    let metadata = WorkspaceSyncMetadata {
        key: "PAY".to_owned(),
        role: WorkspaceRole::Guest,
    };
    store
        .apply_snapshot(&scope, &workspace_id, 1, entries, metadata)
        .await
        .unwrap();

    let enqueue = async |mutation_type: &str, payload: serde_json::Value| {
        let mutation = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
            mutation_type: mutation_type.to_owned(),
            payload,
        };
        validate_replica_mutation(&mutation).unwrap();
        store
            .enqueue(&scope, &workspace_id, mutation)
            .await
            .unwrap()
    };
    for payload in [
        json!({ "id": "reply", "threadId": "first", "body": "Mine" }),
        json!({ "id": "question", "subject":{"kind":"task","id":"task-1"}, "body": "When?" }),
        json!({ "id": "follow-up", "threadId": "question", "body": "Anyone?" }),
    ] {
        assert_eq!(
            enqueue(POST_COMMENT_MUTATION, payload).await,
            EnqueueResult::Ok
        );
    }
    assert_eq!(
        enqueue(
            UPDATE_TASK_MUTATION,
            json!({ "id": "task-1", "title": "Mine" })
        )
        .await,
        EnqueueResult::Guest
    );

    let next = store.next_mutation(&scope).await.unwrap().expect("queued");
    assert!(store.begin_attempt(&scope, &next).await.unwrap());

    let view = store
        .read_task_view(&scope, &workspace_id, Some(1), None)
        .await
        .unwrap()
        .unwrap();
    let ids: Vec<Vec<&str>> = view
        .comment_threads
        .iter()
        .map(|view| view.comments.iter().map(|c| c.id.as_str()).collect())
        .collect();
    assert_eq!(
        ids,
        [
            vec!["first", "answer", "reply"],
            vec!["later"],
            vec!["question", "follow-up"],
        ]
    );
    let resolved: Vec<bool> = view
        .comment_threads
        .iter()
        .map(|view| view.thread.resolution.is_some())
        .collect();
    assert_eq!(resolved, [false, true, false]);
    let first = &view.comment_threads[0].comments[0];
    assert_eq!(first.author_name.as_deref(), Some("Bea"));
    assert_eq!(first.via.as_deref(), Some("Codex"));
}

#[tokio::test]
async fn unsent_changes_are_told_once_and_stay_until_their_account_discards_them() {
    let dir = temp_state_dir("unsent-changes");
    let scope_of = |account: &str| WorkspaceReplicaScope {
        service: "https://api.example.test".to_owned(),
        account_id: acct(account),
        receipt_id: None,
    };
    let (leen, mei) = (scope_of("acct_leen"), scope_of("acct_mei"));
    let ws = sample_workspace("ws-1", "PAY", "Payments", WorkspaceRole::Owner);
    let change = |mutation_type: &str, text: &str| ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: mutation_type.to_owned(),
        payload: json!({ "id": "task-1", "text": text }),
    };
    let edit = change(UPDATE_TASK_MUTATION, "Leen's edit");
    let project = change("projects.update", "Leen's Project");
    let other = change(UPDATE_TASK_MUTATION, "Mei's edit");

    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    for (scope, queued) in [(&leen, vec![&edit, &project]), (&mei, vec![&other])] {
        store.save_catalog(scope, vec![ws.clone()]).await.unwrap();
        for mutation in queued {
            store
                .enqueue(scope, &ws.id, mutation.clone())
                .await
                .unwrap();
        }
    }
    // They still wait to be sent: nothing to tell, and nothing to discard.
    assert_eq!(store.announce_unsent(&leen).await.unwrap(), 0);
    store
        .discard_unsent(&leen, vec![edit.mutation_id.clone()])
        .await
        .unwrap();
    assert!(store.next_mutation(&leen).await.unwrap().is_some());
    store.close().await;
    {
        let conn = Connection::open(dir.join(REPLICA_DATABASE_FILE)).unwrap();
        conn.execute_batch(
            "UPDATE replica_contract SET version = version - 1;
             UPDATE replica_outbox SET contract_version = contract_version - 1;",
        )
        .unwrap();
    }

    let updated = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    let mutations = async |scope: &WorkspaceReplicaScope| -> Vec<ReplicaMutation> {
        updated
            .unsent_changes(scope)
            .await
            .unwrap()
            .into_iter()
            .map(|unsent| unsent.mutation)
            .collect()
    };
    assert_eq!(mutations(&leen).await, [edit.clone(), project.clone()]);
    assert_eq!(mutations(&mei).await, std::slice::from_ref(&other));
    assert_eq!(updated.announce_unsent(&leen).await.unwrap(), 2);
    assert_eq!(updated.announce_unsent(&leen).await.unwrap(), 0);
    assert_eq!(updated.announce_unsent(&mei).await.unwrap(), 1);

    // Nobody discards what another Account wrote.
    updated
        .discard_unsent(
            &leen,
            vec![edit.mutation_id.clone(), other.mutation_id.clone()],
        )
        .await
        .unwrap();
    assert_eq!(mutations(&leen).await, [project]);
    assert_eq!(mutations(&mei).await, [other]);
    updated.close().await;
    let _ = fs::remove_dir_all(&dir);
}

/// A store with one Task, for an Account that posts comments from this Computer.
async fn comment_store() -> (
    WorkspaceReplicaStore,
    WorkspaceReplicaScope,
    WorkspaceId,
    Arc<FakeClock>,
    PathBuf,
) {
    let clock = test_clock();
    let dir = temp_state_dir("sigo-comment-text");
    let store = WorkspaceReplicaStore::open_with_clock(&dir, Arc::<FakeClock>::clone(&clock))
        .await
        .unwrap();
    let scope = WorkspaceReplicaScope {
        service: "http://127.0.0.1:4000".to_owned(),
        account_id: acct("acct-bea"),
        receipt_id: None,
    };
    let workspace_id: WorkspaceId = "ws-pay".parse().unwrap();
    assert!(store.save_catalog(&scope, vec![pay()]).await.unwrap());
    comment_snapshot(&store, &scope, &workspace_id, 1, vec![]).await;
    (store, scope, workspace_id, clock, dir)
}

fn pay() -> Workspace {
    sample_workspace("ws-pay", "PAY", "Payments", WorkspaceRole::Member)
}

async fn comment_snapshot(
    store: &WorkspaceReplicaStore,
    scope: &WorkspaceReplicaScope,
    workspace_id: &WorkspaceId,
    seq: i64,
    comments: Vec<ReplicaEntity>,
) {
    let mut entries = status_entities();
    entries.push(sample_task_entity("task-1", 1, "Pay suppliers", "none"));
    entries.extend(comments);
    let metadata = WorkspaceSyncMetadata {
        key: "PAY".to_owned(),
        role: WorkspaceRole::Member,
    };
    store
        .apply_snapshot(scope, workspace_id, seq, entries, metadata)
        .await
        .unwrap();
}

fn comment_row(id: &str, body: Option<&str>) -> serde_json::Value {
    json!({
        "id": id, "subject":{"kind":"task","id":"task-1"}, "threadId": id, "body": body, "authorId": "acct-bea",
        "authorName": "Bea", "via": null, "createdAt": 5, "editedAt": null,
        "deletedAt": if body.is_none() { json!(9) } else { json!(null) }
    })
}

fn comment_change(id: &str, body: Option<&str>) -> Option<ReplicaChange> {
    parse_replica_entity(COMMENTS_COLLECTION, comment_row(id, body))
        .unwrap()
        .map(ReplicaChange::Upsert)
}

fn posting(id: &str, body: &str) -> ReplicaMutation {
    ReplicaMutation {
        mutation_id: format!("m-{id}").parse().unwrap(),
        mutation_type: POST_COMMENT_MUTATION.to_owned(),
        payload: json!({ "id": id, "subject":{"kind":"task","id":"task-1"}, "body": body }),
    }
}

fn posted(id: &str, body: &str, seq: i64) -> MutationOutcome {
    MutationOutcome::Confirmed {
        seq,
        result: json!({ "comment": comment_row(id, Some(body)) }),
    }
}

/// Everything that the outbox still says.
fn outbox_text(dir: &Path) -> String {
    Connection::open(dir.join("workspace-replica.sqlite"))
        .unwrap()
        .query_row(
            "SELECT coalesce(group_concat(mutation || coalesce(result, '')), '')
             FROM replica_outbox",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn the_text_of_a_posted_comment_goes_when_the_comment_is_deleted_or_edited() {
    let (store, scope, ws, _clock, dir) = comment_store().await;
    for (id, body, seq) in [
        ("gone", "first secret", 2),
        ("placeholder", "second secret", 3),
        ("edited", "third secret", 4),
        ("kept", "stays", 5),
    ] {
        store.enqueue(&scope, &ws, posting(id, body)).await.unwrap();
        let entry = store.next_mutation(&scope).await.unwrap().unwrap();
        let outcome = posted(id, body, seq);
        store
            .finish_mutation(&scope, &entry, outcome)
            .await
            .unwrap();
        store
            .apply_delta(&scope, &ws, seq, comment_change(id, Some(body)))
            .await
            .unwrap();
    }
    // This one still waits for the Service.
    let waiting = posting("waiting", "not sent yet");
    store.enqueue(&scope, &ws, waiting.clone()).await.unwrap();
    assert!(outbox_text(&dir).contains("first secret"));

    let deleted = ReplicaChange::Delete {
        collection: COMMENTS_COLLECTION.to_owned(),
        id: "gone".to_owned(),
    };
    let edited = "a new wording";
    for (seq, change) in [
        (6, Some(deleted)),
        (7, comment_change("placeholder", None)),
        (8, comment_change("edited", Some(edited))),
    ] {
        store.apply_delta(&scope, &ws, seq, change).await.unwrap();
    }
    let text = outbox_text(&dir);
    assert!(!text.contains("secret"), "{text}");
    assert!(text.contains("stays") && text.contains("not sent yet"));
    // Nor is it in what SQLite left behind in its files.
    for file in ["workspace-replica.sqlite", "workspace-replica.sqlite-wal"] {
        let bytes = fs::read(dir.join(file)).unwrap_or_default();
        assert!(
            !String::from_utf8_lossy(&bytes).contains("secret"),
            "{file}"
        );
    }

    // The CLI may still ask how its write ended, or send it again.
    let ask = async |id: &str| {
        let mutation_id = format!("m-{id}").parse().unwrap();
        store.outcome(&scope, &ws, &mutation_id).await.unwrap()
    };
    for (id, body, seq) in [("gone", None, 2), ("placeholder", None, 3)] {
        let Some(MutationOutcome::Confirmed { seq: at, result }) = ask(id).await else {
            panic!("{id} was posted");
        };
        assert_eq!((at, result["comment"]["body"].as_str()), (seq, body));
        assert!(result["comment"]["deletedAt"].is_i64());
    }
    assert_eq!(ask("edited").await, Some(posted("edited", edited, 4)));
    assert_eq!(ask("kept").await, Some(posted("kept", "stays", 5)));
    assert_eq!(ask("waiting").await, Some(MutationOutcome::Pending));
    for (mutation, expected) in [
        (posting("gone", "first secret"), EnqueueResult::Ok),
        (posting("kept", "something else"), EnqueueResult::Conflict),
        (waiting, EnqueueResult::Ok),
    ] {
        let result = store.enqueue(&scope, &ws, mutation).await.unwrap();
        assert_eq!(result, expected);
    }

    // It is edited once more.
    let change = comment_change("edited", Some("the last one"));
    store.apply_delta(&scope, &ws, 9, change).await.unwrap();
    assert!(!outbox_text(&dir).contains(edited));
    let _ = fs::remove_dir_all(&dir);
}

/// The answer to a write can come after the change that deletes what it wrote, and a snapshot says
/// nothing about what it leaves out.
#[tokio::test]
async fn the_text_of_a_posted_comment_goes_in_any_order_of_events() {
    let (store, scope, ws, _clock, dir) = comment_store().await;
    store
        .enqueue(&scope, &ws, posting("late", "first secret"))
        .await
        .unwrap();
    let entry = store.next_mutation(&scope).await.unwrap().unwrap();
    for (seq, change) in [
        (2, comment_change("late", Some("first secret"))),
        (
            3,
            Some(ReplicaChange::Delete {
                collection: COMMENTS_COLLECTION.to_owned(),
                id: "late".to_owned(),
            }),
        ),
    ] {
        store.apply_delta(&scope, &ws, seq, change).await.unwrap();
    }
    let outcome = posted("late", "first secret", 2);
    store
        .finish_mutation(&scope, &entry, outcome)
        .await
        .unwrap();
    assert!(!outbox_text(&dir).contains("secret"));

    // The replica does not have this one yet, so its text is the only one here.
    store
        .enqueue(&scope, &ws, posting("ahead", "second secret"))
        .await
        .unwrap();
    let entry = store.next_mutation(&scope).await.unwrap().unwrap();
    let outcome = posted("ahead", "second secret", 6);
    store
        .finish_mutation(&scope, &entry, outcome)
        .await
        .unwrap();
    comment_snapshot(&store, &scope, &ws, 5, vec![]).await;
    assert!(outbox_text(&dir).contains("second secret"));
    comment_snapshot(&store, &scope, &ws, 7, vec![]).await;
    assert!(!outbox_text(&dir).contains("secret"));
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn finished_writes_leave_after_a_day_without_a_new_write() {
    let (store, scope, ws, clock, dir) = comment_store().await;
    for (id, body) in [("sent", "was sent"), ("refused", "was refused")] {
        store.enqueue(&scope, &ws, posting(id, body)).await.unwrap();
        let entry = store.next_mutation(&scope).await.unwrap().unwrap();
        let outcome = if id == "sent" {
            posted(id, body, 2)
        } else {
            MutationOutcome::Rejected {
                code: "not_found".to_owned(),
                message: None,
            }
        };
        store
            .finish_mutation(&scope, &entry, outcome)
            .await
            .unwrap();
    }
    store
        .enqueue(&scope, &ws, posting("waiting", "not sent yet"))
        .await
        .unwrap();
    let sent = comment_change("sent", Some("was sent"));
    store.apply_delta(&scope, &ws, 2, sent).await.unwrap();

    clock.advance(Duration::from_hours(23));
    assert!(store.save_catalog(&scope, vec![pay()]).await.unwrap());
    assert!(outbox_text(&dir).contains("was refused"));
    clock.advance(Duration::from_hours(2));
    // The daemon reads the catalog again and again, also when nobody writes.
    assert!(store.save_catalog(&scope, vec![pay()]).await.unwrap());
    let text = outbox_text(&dir);
    assert!(!text.contains("was "), "{text}");
    assert!(text.contains("not sent yet"));
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn recovery_rejects_late_frames_and_keeps_all_three_write_states_across_restart() {
    let dir = temp_state_dir("recovery");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".into(),
        account_id: acct("a"),
        receipt_id: None,
    };
    let ws = sample_workspace("ws-a", "PAY", "Payments", WorkspaceRole::Owner);
    let meta = || WorkspaceSyncMetadata {
        key: ws.key.clone(),
        role: ws.role,
    };
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    store.save_catalog(&scope, vec![ws.clone()]).await.unwrap();
    store
        .apply_snapshot(&scope, &ws.id, 92, vec![], meta())
        .await
        .unwrap();
    for id in ["seen", "accepted", "unknown", "unsent"] {
        let mutation = ReplicaMutation {
            mutation_id: id.parse().unwrap(),
            mutation_type: UPDATE_TASK_MUTATION.into(),
            payload: json!({"id":"task-1","title":id}),
        };
        store.enqueue(&scope, &ws.id, mutation).await.unwrap();
    }
    let seen = store.next_mutation(&scope).await.unwrap().unwrap();
    store
        .finish_mutation(
            &scope,
            &seen,
            MutationOutcome::Confirmed {
                seq: 92,
                result: json!({}),
            },
        )
        .await
        .unwrap();
    let head = store.next_mutation(&scope).await.unwrap().unwrap();
    store.begin_attempt(&scope, &head).await.unwrap();
    let ack = MutationOutcome::Confirmed {
        seq: 93,
        result: json!({}),
    };
    store
        .finish_mutation(&scope, &head, ack.clone())
        .await
        .unwrap();
    let delayed = store.next_mutation(&scope).await.unwrap().unwrap();
    store.begin_attempt(&scope, &delayed).await.unwrap();
    store.observe_recovery(&scope, &ws.id, 2).await.unwrap();
    assert!(!store.begin_attempt(&scope, &delayed).await.unwrap());
    store.close().await;
    let store = WorkspaceReplicaStore::open_with_clock(&dir, test_clock())
        .await
        .unwrap();
    assert!(store.checkpoint(&scope, &ws.id).await.unwrap().is_none());
    assert!(store.next_mutation(&scope).await.unwrap().is_none());
    let current = store.observe_recovery(&scope, &ws.id, 2).await.unwrap();
    current
        .apply_snapshot(
            &scope,
            &ws.id,
            70,
            vec![sample_task_entity("task-1", 1, "Restored", "none")],
            meta(),
        )
        .await
        .unwrap();
    assert_eq!(
        current
            .read_task_view(&scope, &ws.id, Some(1), None)
            .await
            .unwrap()
            .unwrap()
            .task
            .title,
        "Restored"
    );
    assert_eq!(
        current
            .enqueue(&scope, &ws.id, seen.mutation)
            .await
            .unwrap(),
        EnqueueResult::Conflict
    );
    current
        .apply_snapshot(&scope, &ws.id, 92, vec![], meta())
        .await
        .unwrap();
    assert_eq!(
        store.apply_delta(&scope, &ws.id, 93, None).await.unwrap(),
        SyncResult::Unavailable
    );
    assert!(store.observe_recovery(&scope, &ws.id, 1).await.is_err());
    store.finish_mutation(&scope, &delayed, ack).await.unwrap();
    let changes = store.unsent_changes(&scope).await.unwrap();
    assert_eq!(
        changes.iter().map(|c| c.state).collect::<Vec<_>>(),
        ["confirmed_unobserved", "unknown", "unsent"]
    );
    assert_eq!(store.checkpoint(&scope, &ws.id).await.unwrap(), Some(92));
    store.save_catalog(&scope, vec![]).await.unwrap();
    assert_eq!(store.unsent_changes(&scope).await.unwrap(), []);
    store.close().await;
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_lost_reply_does_not_restart_the_retry_clock() {
    let clock = test_clock();
    let dir = temp_state_dir("lost-reply");
    let scope = WorkspaceReplicaScope {
        service: "https://api.example.test".into(),
        account_id: acct("a"),
        receipt_id: None,
    };
    let ws = sample_workspace("ws-a", "PAY", "Payments", WorkspaceRole::Owner);
    let store = WorkspaceReplicaStore::open_with_clock(&dir, Arc::<FakeClock>::clone(&clock))
        .await
        .unwrap();
    store.save_catalog(&scope, vec![ws.clone()]).await.unwrap();
    store
        .enqueue(
            &scope,
            &ws.id,
            ReplicaMutation {
                mutation_id: "write".parse().unwrap(),
                mutation_type: UPDATE_TASK_MUTATION.into(),
                payload: json!({"id":"task-1","title":"new"}),
            },
        )
        .await
        .unwrap();
    let entry = store.next_mutation(&scope).await.unwrap().unwrap();
    assert!(store.begin_attempt(&scope, &entry).await.unwrap());
    clock.advance(Duration::from_hours(6 * 24));
    assert!(store.begin_attempt(&scope, &entry).await.unwrap());
    store.close().await;
    clock.advance(Duration::from_hours(24) - Duration::from_mins(1));
    let store = WorkspaceReplicaStore::open_with_clock(&dir, clock)
        .await
        .unwrap();
    assert!(!store.begin_attempt(&scope, &entry).await.unwrap());
    assert_eq!(
        store.unsent_changes(&scope).await.unwrap()[0].state,
        "unknown"
    );
    assert!(store.next_mutation(&scope).await.unwrap().is_none());
    store.close().await;
    fs::remove_dir_all(dir).unwrap();
}

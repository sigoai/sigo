use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use crate::manager::handlers::{Credential, WorkspaceQuery};
use futures_util::SinkExt;
use serde_json::{Value, json};
use sigo_service_client::{
    ServiceClient, ServiceOrigin, WORKSPACE_SYNC_CONTRACT_VERSION, WORKSPACE_SYNC_PROTOCOL,
    WORKSPACE_SYNC_REQUIRED_FIELDS, Workspace, WorkspaceRole,
};
use sigo_types::id::{AccountId, WorkspaceId};
use sigo_types::secret::SecretString;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::{
    PullOutcome, ReplicaCredential, StreamProgress, pull_workspace_replica, sync_workspace_replica,
};
use crate::config::{
    ActiveAccountLink, ActiveAccountLinkPort, Config, ReplicaCredentialPort,
    StoredReplicaCredential,
};
use crate::error::SyncContractMismatch;
use crate::manager::WorkspaceReplicaManager;
use crate::mutations::{
    ReplicaMutation, ReplicaValidationError, WorkspaceSyncMetadata, parse_replica_entity,
};
use crate::report_files::ReportFiles;
use crate::sender::run_workspace_outbox;
use crate::store::WorkspaceReplicaStore;
use crate::types::{TASKS_COLLECTION, WorkspaceReplicaScope, is_replica_collection};

const WORKSPACE_ID: &str = "ws-1";

mod reports;

fn valid_row(collection: &str) -> Value {
    match collection {
        "tasks" => json!({
            "id": "task-1", "number": 1, "identifier": "PAY-1", "title": "Refund export",
            "statusId": "status_planned", "priority": "none", "assignee": null, "dueDate": null,
            "descriptionMarkdown": "", "descriptionSource": "client", "projectId": null, "outcomeId": null,
            "parentTaskId": null, "subTaskOrderKey": null, "manualOrderKey": "aV", "labelIds": [],
            "createdBy": "acct-1", "createdAt": 1, "updatedAt": 1, "deletedAt": null,
            "deletedBy": null
        }),
        "task_labels" => json!({
            "id": "label-1", "name": "Bug", "nameKey": "bug", "description": "",
            "color": "label-red", "groupId": null, "mergedIntoId": null, "archivedAt": null,
            "deletedAt": null, "createdBy": "acct-1", "updatedBy": "acct-1",
            "createdAt": 1, "updatedAt": 1
        }),
        "task_statuses" => json!({
            "id": "status_planned", "name": "Todo", "nameKey": "todo", "description": "",
            "color": "label-gray", "category": "unstarted", "position": 0, "roles": [],
            "mergedIntoId": null, "deletedAt": null
        }),
        "comment_threads" => json!({
            "id": "comment-1", "subject":{"kind":"task","id":"task-1"}, "resolution": null
        }),
        "comments" => json!({
            "id": "comment-1", "subject":{"kind":"task","id":"task-1"}, "threadId": "comment-1", "body": "Done",
            "authorId": "acct-1", "authorName": "Ada", "via": null, "createdAt": 1, "editedAt": null, "deletedAt": null
        }),
        "documents" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "shortId": "660a1cdcc11b",
            "parentId": null, "sortKey": "aV", "title": "Runbook", "createdAt": 1, "updatedAt": 1
        }),
        "projects" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "name": "Payments", "summary": "",
            "icon": null, "status": "planned", "leadAccountId": null, "targetDate": null,
            "repositories": [], "createdAt": 1, "updatedAt": 1
        }),
        "project_evidence" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45fb",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
            "outcomeId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa",
            "kind": "link", "url": "https://example.org", "createdBy": "acct-1", "createdAt": 1
        }),
        "project_pins" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45fb",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9"
        }),
        "project_decisions" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
            "text": "Pay daily", "authorAccountId": "acct-1", "createdAt": 1, "takenBackAt": null
        }),
        "project_outcomes" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
            "sentence": "Receipt sent", "orderKey": "aV", "metAt": null, "metBy": null, "deletedAt": null
        }),
        "project_events" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "kind": "status",
            "actorAccountId": null, "actorName": null, "fromValue": null, "toValue": "planned",
            "createdAt": 1
        }),
        "task_relations" => json!({
            "id": "blocked_by:task-1:task-2", "kind": "blocked_by", "taskId": "task-1",
            "relatedTaskId": "task-2", "createdBy": "acct-1", "createdAt": 1
        }),
        "task_deliveries" => json!({
            "id": "work-1", "taskId": "task-1", "revision": 1, "environmentName": "Mac",
            "agentName": "Codex", "deliveredBy": "acct-1", "deliveredByName": "Ada",
            "deliveredAt": 1, "summary": "Done", "findings": [], "checks": [],
            "pullRequest": null, "files": [], "source": { "kind": "no_repository" },
            "decision": null
        }),
        other => panic!("add a valid {other} row"),
    }
}

#[test]
fn rows_without_a_contract_field_are_errors_instead_of_defaults() {
    let replicated = WORKSPACE_SYNC_REQUIRED_FIELDS
        .iter()
        .filter(|(collection, _)| is_replica_collection(collection));
    let mut checked = 0;
    for (collection, fields) in replicated {
        let row = valid_row(collection);
        assert!(
            parse_replica_entity(collection, row.clone())
                .unwrap_or_else(|error| panic!("{collection}: {error}"))
                .is_some()
        );
        for missing in *fields {
            let mut row = row.clone();
            row.as_object_mut().unwrap().remove(*missing);
            assert!(
                matches!(
                    parse_replica_entity(collection, row),
                    Err(ReplicaValidationError::MissingRowField { field }) if field == *missing
                ),
                "{collection}.{missing} must be required"
            );
            checked += 1;
        }
    }
    assert!(
        checked > 40,
        "the generated contract lists every replicated collection"
    );
}

fn credential(service: String) -> ReplicaCredential {
    ReplicaCredential {
        scope: WorkspaceReplicaScope {
            service,
            account_id: AccountId::try_from("acct-1".to_owned()).unwrap(),
            receipt_id: Some("receipt-1".parse().unwrap()),
        },
        bearer: SecretString::new("fixture-bearer".to_owned()),
    }
}

/// A replica that already synced one valid Task at sequence 1.
async fn seeded_store(scope: &WorkspaceReplicaScope) -> WorkspaceReplicaStore {
    let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
    let store = WorkspaceReplicaStore::open_in_memory(clock).unwrap();
    let workspace = Workspace {
        id: WORKSPACE_ID.parse().unwrap(),
        address: None,
        name: "Payments".to_owned(),
        key: "PAY".to_owned(),
        color: "tile-1".to_owned(),
        version: 1,
        role: WorkspaceRole::Owner,
        member_count: 1,
        members_can_invite: true,
        can_invite: true,
        created_at: 1,
        updated_at: 1,
    };
    assert!(store.save_catalog(scope, vec![workspace]).await.unwrap());
    let task = parse_replica_entity(TASKS_COLLECTION, valid_row(TASKS_COLLECTION))
        .unwrap()
        .unwrap();
    let metadata = WorkspaceSyncMetadata {
        key: "PAY".to_owned(),
        role: WorkspaceRole::Owner,
    };
    store
        .apply_snapshot(
            scope,
            &WORKSPACE_ID.parse().unwrap(),
            1,
            vec![task],
            metadata,
        )
        .await
        .unwrap();
    store
}

async fn authorize(listener: &TcpListener, generation: i64) {
    let (mut stream, _) = listener.accept().await.unwrap();
    let mut buffer = [0; 4096];
    let read = stream.read(&mut buffer).await.unwrap();
    assert!(String::from_utf8_lossy(&buffer[..read]).contains("/recovery "));
    let body = json!({"version":1,"phase":"open","recoveryGeneration":generation}).to_string();
    stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
}

/// Answers one HTTP request with `status` and `body`, returning the service origin and the request.
async fn serve_http_once(
    status: &'static str,
    body: String,
) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        authorize(&listener, 1).await;
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let mut buffer = [0_u8; 4096];
        while !request.windows(4).any(|window| window == b"\r\n\r\n") {
            let read = stream.read(&mut buffer).await.unwrap();
            request.extend_from_slice(&buffer[..read]);
        }
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).await.unwrap();
        String::from_utf8_lossy(&request).into_owned()
    });
    (origin, server)
}

async fn pull(store: &WorkspaceReplicaStore, credential: &ReplicaCredential) -> PullOutcome {
    let cancelled = CancellationToken::new();
    pull_workspace_replica(
        store,
        credential,
        &WORKSPACE_ID.parse().unwrap(),
        Duration::from_secs(5),
        cancelled,
    )
    .await
}

#[tokio::test]
async fn an_unreadable_pull_fails_and_keeps_the_last_valid_rows() {
    let mut renamed = valid_row(TASKS_COLLECTION);
    let row = renamed.as_object_mut().unwrap();
    row.remove("manualOrderKey");
    let snapshot = json!({ "json": {
        "recoveryGeneration":1, "mode": "snapshot", "seq": 2, "workspaceKey": "PAY", "role": "owner",
        "collections": [{ "collection": "tasks", "items": [renamed.clone()] }]
    }});
    let delta = json!({ "json": {
        "recoveryGeneration":1, "mode": "delta", "seq": 2, "workspaceKey": "PAY", "role": "owner",
        "changes": [{
            "seq": 2, "collection": "tasks", "op": "upsert", "entityId": "task-1",
            "payload": renamed, "actorAccountId": null, "createdAt": 1
        }]
    }});
    for body in [snapshot, delta] {
        let (origin, server) = serve_http_once("200 OK", body.to_string()).await;
        let credential = credential(origin);
        let store = seeded_store(&credential.scope).await;
        assert_eq!(pull(&store, &credential).await, PullOutcome::InvalidRow);
        server.await.unwrap();
        assert_eq!(
            store
                .checkpoint(&credential.scope, &WORKSPACE_ID.parse().unwrap())
                .await
                .unwrap(),
            Some(1),
            "the cursor stays before the unreadable row"
        );
    }
}

/// The Task list does not wait for the comments (ADR-0112): a pull serves it at once, and the missing
/// cursor makes the live stream fetch the whole Workspace.
#[tokio::test]
async fn a_pulled_snapshot_serves_the_task_list_and_never_replaces_a_newer_whole_one() {
    let mut newer = valid_row(TASKS_COLLECTION);
    newer["title"] = json!("From the pull");
    let snapshot = json!({ "json": {
        "recoveryGeneration":1, "mode": "snapshot", "seq": 2, "workspaceKey": "PAY", "role": "owner",
        "collections": [{ "collection": "tasks", "items": [newer] }]
    }})
    .to_string();
    let workspace_id: WorkspaceId = WORKSPACE_ID.parse().unwrap();
    let title = async |store: &WorkspaceReplicaStore, scope: &WorkspaceReplicaScope| {
        let list = store
            .read_task_list(
                scope,
                &workspace_id,
                &crate::mutations::TaskFilters::default(),
            )
            .await
            .unwrap()
            .unwrap();
        list.tasks[0].title.clone()
    };

    let (origin, server) = serve_http_once("200 OK", snapshot.clone()).await;
    let pulling = credential(origin);
    let store = seeded_store(&pulling.scope).await;
    assert_eq!(
        pull(&store, &pulling).await,
        PullOutcome::Synced {
            mode: "snapshot",
            seq: 2
        }
    );
    server.await.unwrap();
    assert_eq!(title(&store, &pulling.scope).await, "From the pull");
    let cursor = store.checkpoint(&pulling.scope, &workspace_id).await;
    assert_eq!(cursor.unwrap(), None);

    // The live stream brought everything while a pull that began without a cursor was on its way.
    let (origin, server) = serve_http_once("200 OK", snapshot).await;
    let pulling = credential(origin);
    let store = seeded_store(&pulling.scope).await;
    let client = ServiceClient::new(ServiceOrigin::parse(&pulling.scope.service).unwrap()).unwrap();
    client
        .workspace_generation("fixture-bearer", &workspace_id)
        .await
        .unwrap();
    let response = client
        .pull_workspace_streaming("fixture-bearer", &workspace_id, 0, 1)
        .await
        .unwrap();
    server.await.unwrap();
    store
        .apply_pull(
            &pulling.scope,
            &workspace_id,
            response,
            None,
            CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(title(&store, &pulling.scope).await, "Refund export");
    let cursor = store.checkpoint(&pulling.scope, &workspace_id).await;
    assert_eq!(cursor.unwrap(), Some(1));
}

/// Refuses every WebSocket as the Service does, counting the attempts. `frame` is sent before the
/// close frame when present.
async fn refuse_websockets(frame: Option<String>) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let attempts = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&attempts);
    tokio::spawn(async move {
        authorize(&listener, 1).await;
        while let Ok((stream, _)) = listener.accept().await {
            counter.fetch_add(1, Ordering::SeqCst);
            let select =
                |request: &Request, mut response: Response| -> Result<Response, ErrorResponse> {
                    let offered = request.headers()["sec-websocket-protocol"]
                        .to_str()
                        .unwrap();
                    assert!(offered.starts_with(&format!("{WORKSPACE_SYNC_PROTOCOL}, ")));
                    response.headers_mut().insert(
                        "sec-websocket-protocol",
                        WORKSPACE_SYNC_PROTOCOL.parse().unwrap(),
                    );
                    Ok(response)
                };
            let mut socket = tokio_tungstenite::accept_hdr_async(stream, select)
                .await
                .unwrap();
            if let Some(frame) = &frame {
                socket
                    .send(Message::Text(frame.clone().into()))
                    .await
                    .unwrap();
            }
            let _ = socket
                .close(Some(CloseFrame {
                    code: 4426.into(),
                    reason: "sync_contract_mismatch".into(),
                }))
                .await;
        }
    });
    (origin, attempts)
}

#[tokio::test]
async fn a_refused_contract_version_ends_the_sync_loop_without_retrying() {
    let refusal = json!({ "type": "upgrade_required", "requiredVersion": 9 }).to_string();
    for (frame, required_version) in [(Some(refusal), Some(9)), (None, None)] {
        let (origin, attempts) = refuse_websockets(frame).await;
        let credential = credential(origin);
        let store = seeded_store(&credential.scope).await;
        let cancelled = CancellationToken::new();
        let progress = StreamProgress::default();
        let ended = tokio::time::timeout(
            Duration::from_secs(5),
            sync_workspace_replica(
                store.clone(),
                credential.clone(),
                WORKSPACE_ID.parse().unwrap(),
                cancelled,
                &progress,
                || {},
                async || panic!("access was not revoked"),
            ),
        )
        .await
        .expect("the loop must end by itself");
        assert_eq!(ended, Err(SyncContractMismatch { required_version }));
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        assert!(!progress.is_caught_up());
        assert_eq!(
            store
                .checkpoint(&credential.scope, &WORKSPACE_ID.parse().unwrap())
                .await
                .unwrap(),
            Some(1),
            "the replica stays readable"
        );
    }
}

#[tokio::test]
async fn a_refused_rpc_reports_the_required_version_and_keeps_the_outbox() {
    let refusal = json!({ "type": "upgrade_required", "requiredVersion": 9 }).to_string();
    let mismatch = SyncContractMismatch {
        required_version: Some(9),
    };

    let (origin, server) = serve_http_once("426 Upgrade Required", refusal.clone()).await;
    let pulling = credential(origin);
    let store = seeded_store(&pulling.scope).await;
    assert_eq!(
        pull(&store, &pulling).await,
        PullOutcome::ContractMismatch(mismatch)
    );
    let request = server.await.unwrap().to_ascii_lowercase();
    assert!(request.contains(&format!(
        "sigo-sync-contract: {WORKSPACE_SYNC_CONTRACT_VERSION}\r\n"
    )));

    assert!(request.contains("x-sigo-recovery-generation: 1"));
    assert!(request.contains("\"recoverygeneration\":1"));
    let (origin, server) = serve_http_once("426 Upgrade Required", refusal).await;
    let sending = credential(origin);
    let store = seeded_store(&sending.scope).await;
    let mutation = ReplicaMutation {
        mutation_id: uuid::Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: "tasks.update".to_owned(),
        payload: json!({ "id": "task-1", "title": "Queued" }),
    };
    store
        .enqueue(
            &sending.scope,
            &WORKSPACE_ID.parse().unwrap(),
            mutation.clone(),
        )
        .await
        .unwrap();
    let cancelled = CancellationToken::new();
    let drained = run_workspace_outbox(
        store.clone(),
        sending.clone(),
        cancelled,
        Arc::new(Notify::new()),
        ReportFiles::new(&std::env::temp_dir()),
        async || true,
    )
    .await;
    server.await.unwrap();
    assert_eq!(drained, Err(mismatch));
    let kept = store.next_mutation(&sending.scope).await.unwrap().unwrap();
    assert_eq!(kept.mutation, mutation);
}

struct LinkedAccount(String);

impl ReplicaCredentialPort for LinkedAccount {
    fn read<'a>(
        &'a self,
        service: &'a str,
    ) -> sigo_types::BoxFuture<'a, Option<StoredReplicaCredential>> {
        Box::pin(async move {
            (service == self.0).then(|| StoredReplicaCredential {
                bearer: SecretString::new("fixture-bearer".to_owned()),
                account_id: "acct-1".parse().unwrap(),
                receipt_id: Some("receipt-1".parse().unwrap()),
            })
        })
    }
}

impl ActiveAccountLinkPort for LinkedAccount {
    fn active_account_link(&self) -> sigo_types::BoxFuture<'_, Option<ActiveAccountLink>> {
        Box::pin(async {
            Some(ActiveAccountLink {
                service: self.0.clone(),
                account_id: AccountId::try_from("acct-1".to_owned()).unwrap(),
            })
        })
    }
}

/// Lists one Workspace but refuses every sync RPC, counting the refusals.
async fn serve_updated_service() -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let refused = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&refused);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = vec![0_u8; 16 * 1024];
            let read = stream.read(&mut request).await.unwrap_or(0);
            let (status, body) = if request[..read].starts_with(b"GET /v1/workspaces ") {
                let workspace = json!([{
                    "id": WORKSPACE_ID, "name": "Payments", "key": "PAY", "color": "tile-1",
                    "version": 1, "role": "owner", "memberCount": 1, "membersCanInvite": true,
                    "canInvite": true, "createdAt": 1, "updatedAt": 1
                }]);
                ("200 OK", workspace)
            } else if request[..read].starts_with(b"GET /v1/workspaces/")
                && String::from_utf8_lossy(&request[..read]).contains("/recovery ")
            {
                (
                    "200 OK",
                    json!({"version":1,"phase":"open","recoveryGeneration":1}),
                )
            } else {
                counter.fetch_add(1, Ordering::SeqCst);
                let refusal = json!({ "type": "upgrade_required", "requiredVersion": 9 });
                ("426 Upgrade Required", refusal)
            };
            let body = body.to_string();
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    (origin, refused)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_manager_reports_the_mismatch_and_refuses_writes_without_spinning() {
    let (origin, refused) = serve_updated_service().await;
    let dir = std::env::temp_dir().join(format!("sigo-contract-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let port = Arc::new(LinkedAccount(origin.clone()));
    let manager = WorkspaceReplicaManager::new(
        Config::new(dir.clone(), TaskTracker::new())
            .with_credential_port(Arc::<LinkedAccount>::clone(&port))
            .with_account_link_port(port),
    );
    let credential = Credential {
        service: origin.clone(),
        token: String::new().into(),
    };
    let query = || WorkspaceQuery {
        credential: credential.clone(),
        workspace_id: WORKSPACE_ID.parse().unwrap(),
    };
    let mutate = || ReplicaMutation {
        mutation_id: uuid::Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: "tasks.create".to_owned(),
        payload: json!({ "id": "task-9", "title": "Refused" }),
    };
    manager.handle_catalog(credential.clone()).await.unwrap();
    assert_eq!(manager.contract_mismatch(&origin), None);

    // Preserve the refused request for review without another automatic attempt.
    let error = manager
        .handle_mutate(query(), Ok(mutate()), true, 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "sync_contract_mismatch");
    assert_eq!(error.required_version, Some(9));
    let expected = SyncContractMismatch {
        required_version: Some(9),
    };
    assert_eq!(manager.contract_mismatch(&origin), Some(expected));
    assert_eq!(
        manager
            .handle_list_unsent(credential.clone())
            .await
            .unwrap()
            .len(),
        1
    );

    // A legacy Runtime can lose the Host reply and hand off the same work twice.
    let work = ReplicaMutation {
        mutation_id: uuid::Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: "tasks.startWork".into(),
        payload: json!({"taskId":"task-a","environmentId":"computer","agentName":"Agent","startedAt":1}),
    };
    for _ in 0..2 {
        manager
            .queue_work(
                &origin,
                &"acct-1".parse().unwrap(),
                &WORKSPACE_ID.parse().unwrap(),
                work.clone(),
                0,
                0,
            )
            .await
            .unwrap();
    }
    let paused = manager
        .handle_list_unsent(credential.clone())
        .await
        .unwrap();
    assert_eq!(paused.len(), 2);
    assert_eq!(paused[1].state, "unknown");
    assert_eq!(paused[1].mutation, work);
    let attempts = refused.load(Ordering::SeqCst);
    let error = manager
        .handle_mutate(query(), Ok(mutate()), false, 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "sync_contract_mismatch");
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(
        refused.load(Ordering::SeqCst),
        attempts,
        "a refused outbox must not keep sending"
    );

    let error = manager
        .handle_list_tasks(
            query(),
            crate::mutations::TaskFilters::default(),
            String::new(),
            false,
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "sync_contract_mismatch");
    manager.shutdown().await;

    let store = WorkspaceReplicaStore::open(&dir).await.unwrap();
    assert_eq!(
        store.pending_services().await.unwrap(),
        Vec::<String>::new()
    );
    store.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_sender_after_restart_checks_the_generation_before_posting() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let credential = credential(format!("http://{}", listener.local_addr().unwrap()));
    let store = seeded_store(&credential.scope).await;
    let ws = WORKSPACE_ID.parse().unwrap();
    store
        .enqueue(
            &credential.scope,
            &ws,
            ReplicaMutation {
                mutation_id: "unknown".parse().unwrap(),
                mutation_type: "tasks.update".into(),
                payload: json!({"id":"task-1","title":"Keep this"}),
            },
        )
        .await
        .unwrap();
    let entry = store
        .next_mutation(&credential.scope)
        .await
        .unwrap()
        .unwrap();
    store
        .begin_attempt(&credential.scope, &entry)
        .await
        .unwrap();
    let sender = run_workspace_outbox(
        store.clone(),
        credential.clone(),
        CancellationToken::new(),
        Arc::new(Notify::new()),
        ReportFiles::new(&std::env::temp_dir()),
        async || true,
    );
    let (result, ()) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(4), sender),
        authorize(&listener, 2)
    );
    result.unwrap().unwrap();
    assert_eq!(
        store.unsent_changes(&credential.scope).await.unwrap()[0].state,
        "unknown"
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(100), listener.accept())
            .await
            .is_err()
    );
}

/// Never answers a pull in time, and streams `tasks` Tasks one by one with `step` between them.
async fn serve_large_workspace(tasks: usize, step: Duration) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut head = vec![0_u8; 16 * 1024];
                let read = stream.peek(&mut head).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&head[..read]).into_owned();
                let path = head.split(' ').nth(1).unwrap_or_default();
                let body = if path == "/v1/workspaces" {
                    json!([{
                        "id": WORKSPACE_ID, "name": "Payments", "key": "PAY", "color": "tile-1",
                        "version": 1, "role": "owner", "memberCount": 1, "membersCanInvite": true,
                        "canInvite": true, "createdAt": 1, "updatedAt": 1
                    }])
                } else if path.ends_with("/recovery") {
                    json!({"version":1,"phase":"open","recoveryGeneration":1})
                } else if path.ends_with("/pull") {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    return;
                } else {
                    stream_snapshot(stream, tasks, step).await;
                    return;
                };
                let _ = stream.read(&mut [0_u8; 16 * 1024]).await;
                let body = body.to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    origin
}

async fn stream_snapshot(stream: tokio::net::TcpStream, tasks: usize, step: Duration) {
    let select = |_: &Request, mut response: Response| -> Result<Response, ErrorResponse> {
        response.headers_mut().insert(
            "sec-websocket-protocol",
            WORKSPACE_SYNC_PROTOCOL.parse().unwrap(),
        );
        Ok(response)
    };
    let mut socket = tokio_tungstenite::accept_hdr_async(stream, select)
        .await
        .unwrap();
    let chunks = (0..tasks).map(|number| {
        let mut row = valid_row(TASKS_COLLECTION);
        row["id"] = json!(format!("large-{number}"));
        row["number"] = json!(number + 1);
        json!({ "type": "snapshot_chunk", "collection": TASKS_COLLECTION, "items": [row] })
    });
    let events = [json!({
        "type": "snapshot_start", "seq": 5, "workspaceKey": "PAY", "role": "owner", "totalCount": tasks
    })]
    .into_iter()
    .chain(chunks)
    .chain([
        json!({ "type": "snapshot_end", "seq": 5 }),
        json!({ "type": "caught_up", "seq": 5, "workspaceKey": "PAY", "role": "owner" }),
    ]);
    let header = json!({ "i": "1", "t": 2, "p": { "s": 200 } });
    let frames = [header].into_iter().chain(events.map(|mut event| {
        event["recoveryGeneration"] = json!(1);
        json!({ "i": "1", "t": 3, "p": { "e": "message", "d": { "json": event } } })
    }));
    for frame in frames {
        if socket
            .send(Message::Text(frame.to_string().into()))
            .await
            .is_err()
        {
            return;
        }
        tokio::time::sleep(step).await;
    }
    tokio::time::sleep(Duration::from_secs(60)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workspace_too_large_for_one_pull_arrives_after_a_single_command() {
    const TASKS: usize = 20;
    // One command, then about 800 ms of stream: longer than the pull may take and than an idle session lives.
    let origin = serve_large_workspace(TASKS, Duration::from_millis(40)).await;
    let dir = std::env::temp_dir().join(format!("sigo-large-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let port = Arc::new(LinkedAccount(origin.clone()));
    let manager = WorkspaceReplicaManager::new(
        Config::new(dir.clone(), TaskTracker::new())
            .with_credential_port(Arc::<LinkedAccount>::clone(&port))
            .with_account_link_port(port)
            .with_timeouts(
                Duration::from_millis(200),
                Duration::from_secs(60),
                Duration::from_millis(100),
            ),
    );
    let list = || {
        manager.handle_list_tasks(
            WorkspaceQuery {
                credential: Credential {
                    service: origin.clone(),
                    token: String::new().into(),
                },
                workspace_id: WORKSPACE_ID.parse().unwrap(),
            },
            crate::mutations::TaskFilters::default(),
            String::new(),
            false,
        )
    };
    list()
        .await
        .expect_err("nothing has arrived before the deadline");
    tokio::time::sleep(Duration::from_millis(2_000)).await;
    assert_eq!(list().await.unwrap().tasks.len(), TASKS);
    manager.shutdown().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// A Service with one blocked Task and no live stream, which stops answering when `answers` is false.
async fn serve_blocked_task(answers: Arc<AtomicBool>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            if !answers.load(Ordering::SeqCst) {
                continue;
            }
            let mut head = vec![0_u8; 16 * 1024];
            let read = stream.read(&mut head).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&head[..read]).into_owned();
            let path = head.split(' ').nth(1).unwrap_or_default();
            let body = if path == "/v1/workspaces" {
                json!([{
                    "id": WORKSPACE_ID, "name": "Payments", "key": "PAY", "color": "tile-1",
                    "version": 1, "role": "owner", "memberCount": 1, "membersCanInvite": true,
                    "canInvite": true, "createdAt": 1, "updatedAt": 1
                }])
            } else if path.ends_with("/recovery") {
                json!({"version":1,"phase":"open","recoveryGeneration":1})
            } else if path.ends_with("/pull") {
                let task = |id: &str, number: i64| {
                    let mut row = valid_row(TASKS_COLLECTION);
                    row["id"] = json!(id);
                    row["number"] = json!(number);
                    row
                };
                let statuses = serde_json::to_value(crate::default_task_statuses()).unwrap();
                json!({ "json": {
                    "recoveryGeneration":1, "mode": "snapshot", "seq": 2, "workspaceKey": "PAY",
                    "role": "owner", "collections": [
                        { "collection": "tasks", "items": [task("task-1", 1), task("task-2", 2)] },
                        { "collection": "task_statuses", "items": statuses },
                        { "collection": "task_relations", "items": [valid_row("task_relations")] }
                    ]
                }})
            } else {
                // The live stream is not to be had.
                continue;
            }
            .to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    origin
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_service_did_not_confirm_is_shown_as_old_and_decides_nothing() {
    let answers = Arc::new(AtomicBool::new(true));
    let origin = serve_blocked_task(Arc::clone(&answers)).await;
    let dir = std::env::temp_dir().join(format!("sigo-current-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let port = Arc::new(LinkedAccount(origin.clone()));
    let manager = WorkspaceReplicaManager::new(
        Config::new(dir.clone(), TaskTracker::new())
            .with_credential_port(Arc::<LinkedAccount>::clone(&port))
            .with_account_link_port(port),
    );
    let list = |ready: bool, confirm: bool| {
        manager.handle_list_tasks(
            WorkspaceQuery {
                credential: Credential {
                    service: origin.clone(),
                    token: String::new().into(),
                },
                workspace_id: WORKSPACE_ID.parse().unwrap(),
            },
            crate::mutations::TaskFilters {
                ready,
                ..Default::default()
            },
            String::new(),
            confirm,
        )
    };
    let start = |take_over: bool| {
        let manager = manager.clone();
        let origin = origin.clone();
        async move {
            let account = AccountId::try_from("acct-1".to_owned()).unwrap();
            let refused = manager
                .work_task(
                    "",
                    crate::WorkRequest {
                        service: &origin,
                        account: &account,
                        workspace: &WORKSPACE_ID.parse().unwrap(),
                        task: &"task-1".parse().unwrap(),
                        environment: &"mac".parse().unwrap(),
                        take_over,
                    },
                )
                .await;
            refused.expect_err("the Task cannot start").message
        }
    };

    let all = list(false, false).await.unwrap();
    assert!(all.cache.current);
    let [waits_on] = all.relations[&"task-1".parse::<sigo_types::id::TaskId>().unwrap()].as_slice()
    else {
        panic!("{:?}", all.relations);
    };
    assert!(waits_on.holds);
    let ready = list(true, true).await.unwrap();
    let ids: Vec<_> = ready.tasks.iter().map(|task| task.id.as_str()).collect();
    assert_eq!(ids, ["task-2"]);
    for take_over in [false, true] {
        assert_eq!(start(take_over).await, "This Task is waiting on PAY-2.");
    }

    answers.store(false, Ordering::SeqCst);
    let old = list(false, false).await.unwrap();
    assert_eq!(old.tasks.len(), 2, "reading stays possible");
    assert!(!old.cache.current);
    let why = "The Service did not answer, so the Tasks on this computer may be out of date.";
    assert_eq!(list(true, true).await.unwrap_err().message, why);
    for take_over in [false, true] {
        assert_eq!(start(take_over).await, why);
    }

    answers.store(true, Ordering::SeqCst);
    assert!(list(true, true).await.unwrap().cache.current);
    manager.shutdown().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stream_that_lost_its_connection_no_longer_counts_as_up_to_date() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (hang_up, hung_up) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        authorize(&listener, 1).await;
        let (stream, _) = listener.accept().await.unwrap();
        tokio::select! {
            () = stream_snapshot(stream, 1, Duration::ZERO) => {}
            _ = hung_up => {}
        }
        // Nobody listens from here on.
    });
    let credential = credential(origin);
    let store = seeded_store(&credential.scope).await;
    let progress = Arc::new(StreamProgress::default());
    let cancel = CancellationToken::new();
    let watched = Arc::clone(&progress);
    let stop = cancel.clone();
    let stream = tokio::spawn(async move {
        sync_workspace_replica(
            store,
            credential,
            WORKSPACE_ID.parse().unwrap(),
            stop,
            &watched,
            || {},
            async || panic!("access was not revoked"),
        )
        .await
    });
    let becomes = async |caught_up: bool| {
        tokio::time::timeout(Duration::from_secs(5), async {
            while progress.is_caught_up() != caught_up {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("caught up never became {caught_up}"));
    };
    becomes(true).await;
    hang_up.send(()).unwrap();
    becomes(false).await;
    cancel.cancel();
    stream.await.unwrap().unwrap();
}

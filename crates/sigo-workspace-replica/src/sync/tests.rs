use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use sigo_service_client::workspaces::{WORKSPACE_SYNC_REQUIRED_FIELDS, Workspace, WorkspaceRole};
use sigo_types::id::AccountId;
use sigo_types::secret::SecretString;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;

use super::{PullOutcome, ReplicaCredential, pull_workspace_replica};
use crate::mutations::{ReplicaValidationError, WorkspaceSyncMetadata, parse_replica_entity};
use crate::store::WorkspaceReplicaStore;
use crate::types::{TASKS_COLLECTION, WorkspaceReplicaScope, is_replica_collection};

const WORKSPACE_ID: &str = "ws-1";

fn valid_row(collection: &str) -> Value {
    match collection {
        "tasks" => json!({
            "id": "task-1", "number": 1, "identifier": "PAY-1", "title": "Refund export",
            "statusId": "status_planned", "priority": "none", "ownerId": null, "dueDate": null,
            "descriptionMarkdown": "", "descriptionSource": "client", "projectId": null,
            "parentTaskId": null, "subTaskOrderKey": null, "manualOrderKey": "aV", "labelIds": [],
            "createdBy": "acct-1", "createdAt": 1, "updatedAt": 1, "deletedAt": null,
            "deletedBy": null
        }),
        "task_statuses" => json!({
            "id": "status_planned", "name": "Planned", "nameKey": "planned", "description": "",
            "color": "label-gray", "category": "unstarted", "position": 0, "roles": [],
            "mergedIntoId": null, "deletedAt": null
        }),
        "task_comments" => json!({
            "id": "comment-1", "taskId": "task-1", "body": "Done", "authorId": "acct-1",
            "createdAt": 1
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
        "project_events" => json!({
            "id": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
            "projectId": "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", "kind": "status",
            "actorAccountId": null, "actorName": null, "fromValue": null, "toValue": "planned",
            "createdAt": 1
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

pub(super) fn credential(service: String) -> ReplicaCredential {
    ReplicaCredential {
        scope: WorkspaceReplicaScope {
            service,
            account_id: AccountId::try_from("acct-1".to_owned()).unwrap(),
            receipt_id: Some("receipt-1".to_owned()),
        },
        bearer: SecretString::new("fixture-bearer".to_owned()),
    }
}

/// A replica that already synced one valid Task at sequence 1.
pub(super) fn seeded_store(scope: &WorkspaceReplicaScope) -> WorkspaceReplicaStore {
    let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
    let store = WorkspaceReplicaStore::open_in_memory(clock).unwrap();
    let workspace = Workspace {
        id: WORKSPACE_ID.to_owned(),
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
    assert!(store.save_catalog(scope, vec![workspace]).unwrap());
    let task = parse_replica_entity(TASKS_COLLECTION, valid_row(TASKS_COLLECTION))
        .unwrap()
        .unwrap();
    let metadata = WorkspaceSyncMetadata {
        key: "PAY".to_owned(),
        role: WorkspaceRole::Owner,
    };
    store
        .apply_snapshot(scope, WORKSPACE_ID, 1, vec![task], metadata)
        .unwrap();
    store
}

/// Answers one HTTP request with `status` and `body`, returning the service origin and the request.
pub(super) async fn serve_http_once(
    status: &'static str,
    body: String,
) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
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

pub(super) async fn pull(
    store: &WorkspaceReplicaStore,
    credential: &ReplicaCredential,
) -> PullOutcome {
    let (_cancel, cancelled) = watch::channel(false);
    pull_workspace_replica(
        store,
        credential,
        WORKSPACE_ID,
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
        "mode": "snapshot", "seq": 2, "workspaceKey": "PAY", "role": "owner",
        "collections": [{ "collection": "tasks", "items": [renamed.clone()] }]
    }});
    let delta = json!({ "json": {
        "mode": "delta", "seq": 2, "workspaceKey": "PAY", "role": "owner",
        "changes": [{
            "seq": 2, "collection": "tasks", "op": "upsert", "entityId": "task-1",
            "payload": renamed, "actorAccountId": null, "createdAt": 1
        }]
    }});
    for body in [snapshot, delta] {
        let (origin, server) = serve_http_once("200 OK", body.to_string()).await;
        let credential = credential(origin);
        let store = seeded_store(&credential.scope);
        assert_eq!(pull(&store, &credential).await, PullOutcome::InvalidRow);
        server.await.unwrap();
        assert_eq!(
            store.checkpoint(&credential.scope, WORKSPACE_ID).unwrap(),
            Some(1),
            "the cursor stays before the unreadable row"
        );
    }
}

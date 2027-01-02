//! Black-box contract tests for the public RPC service facade with fake ports and FakeClock.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use sigo_protocol::workspaces::v1::{
    CatalogRequest, ForgetRequest, GetTaskRequest, ListTasksRequest, MutateRequest,
    ReplicaScopeCredential, WorkspaceReplicaService,
};
use sigo_rpc::{RpcAuthorizer, RpcCapability, TerminalOwnerCall, Trailer};
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_types::BoxFuture;
use sigo_types::id::AccountId;
use sigo_types::peer::PeerCredentials;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, FakeClock, SystemClock, UnixMs};
use sigo_workspace_replica::{
    ActiveAccountLink, ActiveAccountLinkPort, CallerAgentPort, Config, ReplicaCredentialPort,
    StoredReplicaCredential, TASK_STATUSES_COLLECTION, TASKS_COLLECTION, WorkspaceReplicaManager,
    WorkspaceReplicaRpc, WorkspaceReplicaScope, WorkspaceReplicaStore, default_task_statuses,
    parse_replica_entity,
};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

const SERVICE: &str = "http://127.0.0.1:1";

struct DummyCtx;

impl TerminalOwnerCall for DummyCtx {
    fn terminal_peer(&self) -> PeerCredentials {
        PeerCredentials::non_owner()
    }
}

/// Knows one agent, whoever calls.
struct FakeCallerAgent(Option<&'static str>);

impl CallerAgentPort for FakeCallerAgent {
    fn agent_name(&self, _caller: PeerCredentials) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { self.0.map(ToOwned::to_owned) })
    }
}

impl RpcCapability for DummyCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = DummyCtx;
    type PublicCtx = DummyCtx;
    type LocalOwnerCtx = DummyCtx;
    type RelayDeviceCtx = DummyCtx;
    type TrustedRelayCtx = DummyCtx;
    type WorkbenchCtx = DummyCtx;
    type RuntimeInternalCtx = DummyCtx;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn authorize_public(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_local_owner(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_relay_device(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_workbench(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &Self::Caller,
        _context: sigo_rpc::RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct FakeCredentialPort {
    /// Reads that find no account, as when the computer starts without a connection.
    unknown_reads: usize,
    reads: Arc<AtomicUsize>,
}

impl ReplicaCredentialPort for FakeCredentialPort {
    fn read<'a>(&'a self, service: &'a str) -> BoxFuture<'a, Option<StoredReplicaCredential>> {
        Box::pin(async move {
            let earlier = self.reads.fetch_add(1, Ordering::SeqCst);
            (service == SERVICE && earlier >= self.unknown_reads).then(|| StoredReplicaCredential {
                bearer: SecretString::new("fixture-bearer".to_owned()),
                account_id: "acct-1".parse().unwrap(),
                receipt_id: Some("rcpt-1".parse().unwrap()),
            })
        })
    }
}

struct FakeAccountLinkPort;

impl ActiveAccountLinkPort for FakeAccountLinkPort {
    fn active_account_link(&self) -> BoxFuture<'_, Option<ActiveAccountLink>> {
        Box::pin(async {
            Some(ActiveAccountLink {
                service: SERVICE.to_owned(),
                account_id: AccountId::try_from("acct-1".to_owned()).expect("valid account id"),
            })
        })
    }
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    dir
}

fn scope() -> WorkspaceReplicaScope {
    WorkspaceReplicaScope {
        service: SERVICE.to_owned(),
        account_id: AccountId::try_from("acct-1".to_owned()).unwrap(),
        receipt_id: Some("rcpt-1".parse().unwrap()),
    }
}

async fn seed_replica(dir: &Path, clock: Arc<FakeClock>) {
    let store = WorkspaceReplicaStore::open_with_clock(dir, clock)
        .await
        .unwrap();
    let scope = scope();
    let workspace = Workspace {
        id: "ws-sim".parse().unwrap(),
        address: None,
        name: "Sim".to_owned(),
        key: "SIM".to_owned(),
        color: "tile-1".to_owned(),
        version: 1,
        role: WorkspaceRole::Owner,
        member_count: 1,
        members_can_invite: true,
        can_invite: true,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_000_000,
    };
    assert!(store.save_catalog(&scope, vec![workspace]).await.unwrap());
    let mut entities: Vec<_> = default_task_statuses()
        .into_iter()
        .map(|status| {
            parse_replica_entity(
                TASK_STATUSES_COLLECTION,
                serde_json::to_value(status).unwrap(),
            )
            .unwrap()
            .unwrap()
        })
        .collect();
    entities.push(
        parse_replica_entity(
            TASKS_COLLECTION,
            serde_json::json!({
                "id": "task-1",
                "number": 1,
                "identifier": "SIM-1",
                "title": "Seeded task",
                "statusId": "status_planned",
                "priority": "high",
                "assignee": null,
                "dueDate": null,
                "descriptionMarkdown": "Details",
                "descriptionSource": "client",
                "projectId": null,
                "outcomeId": null,
                "parentTaskId": null,
                "subTaskOrderKey": null,
                "manualOrderKey": "aV",
                "createdBy": "acct-1",
                "createdAt": 1_700_000_000_000_i64,
                "updatedAt": 1_700_000_000_000_i64,
                "deletedAt": null,
                "deletedBy": null
            }),
        )
        .unwrap()
        .unwrap(),
    );
    store
        .apply_snapshot(&scope, &"ws-sim".parse().unwrap(), 1, entities, slog_meta())
        .await
        .unwrap();
    store.close().await;
}

fn slog_meta() -> sigo_workspace_replica::WorkspaceSyncMetadata {
    sigo_workspace_replica::WorkspaceSyncMetadata {
        key: "SIM".to_owned(),
        role: WorkspaceRole::Owner,
    }
}

fn cram_config(dir: &Path, clock: Arc<FakeClock>, tasks: TaskTracker) -> Config {
    Config::new(dir.to_path_buf(), tasks)
        .with_clock(clock)
        .with_credential_port(Arc::new(FakeCredentialPort {
            unknown_reads: 0,
            reads: Arc::new(AtomicUsize::new(0)),
        }))
        .with_account_link_port(Arc::new(FakeAccountLinkPort))
        .with_timeouts(
            Duration::from_millis(50),
            Duration::from_millis(250),
            Duration::from_millis(25),
        )
}

#[tokio::test]
async fn generated_service_reads_writes_forgets_and_shuts_down_through_narrow_ports() {
    let dir = temp_state_dir("sigo-replica-service");
    let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
    seed_replica(&dir, Arc::clone(&clock)).await;
    let tracker = TaskTracker::new();
    let manager =
        WorkspaceReplicaManager::new(cram_config(&dir, Arc::clone(&clock), tracker.clone()));
    let rpc = WorkspaceReplicaRpc::new(manager.clone(), Arc::new(FakeCallerAgent(None)));

    let credential = ReplicaScopeCredential {
        service: SERVICE.to_owned(),
        token: String::new(),
    };
    let catalog = WorkspaceReplicaService::<TestAuthorizer>::catalog(
        &rpc,
        DummyCtx,
        CatalogRequest {
            credential: Some(credential.clone()),
        },
    )
    .await
    .expect("local catalog reads offline");
    assert_eq!(catalog.workspaces.len(), 1);
    assert_eq!(catalog.workspaces[0].key, "SIM");
    assert_eq!(catalog.generations[0].recovery_generation, 1);
    let legacy = WorkspaceReplicaService::<TestAuthorizer>::mutate(
        &rpc,
        DummyCtx,
        MutateRequest {
            credential: Some(credential.clone()),
            workspace_id: "ws-sim".into(),
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: "tasks.create".into(),
            payload_json: serde_json::json!({"id":Uuid::new_v4().to_string(),"title":"Legacy"})
                .to_string(),
            wait: false,
            recovery_generation: 0,
        },
    )
    .await
    .expect_err("a legacy request must not be restamped");
    assert_eq!(legacy.domain_code, "sync_contract_mismatch");
    let cache = catalog.cache.expect("cache info");
    assert_eq!(cache.synced_at_ms, clock.now().0);

    let tasks = WorkspaceReplicaService::<TestAuthorizer>::list_tasks(
        &rpc,
        DummyCtx,
        ListTasksRequest {
            credential: Some(credential.clone()),
            workspace_id: "ws-sim".to_owned(),
            filters: None,
            confirm: false,
        },
    )
    .await
    .expect("local tasks read offline");
    assert_eq!(tasks.tasks.len(), 1);
    assert_eq!(tasks.tasks[0].title, "Seeded task");

    let invalid = WorkspaceReplicaService::<TestAuthorizer>::mutate(
        &rpc,
        DummyCtx,
        MutateRequest {
            recovery_generation: 1,
            credential: Some(credential.clone()),
            workspace_id: "ws-sim".to_owned(),
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: "tasks.create".to_owned(),
            payload_json: "{not valid json".to_owned(),
            wait: false,
        },
    )
    .await
    .expect_err("invalid JSON is rejected");
    assert_eq!(invalid.domain_code, "usage");

    let created = WorkspaceReplicaService::<TestAuthorizer>::mutate(
        &rpc,
        DummyCtx,
        MutateRequest {
            recovery_generation: 1,
            credential: Some(credential.clone()),
            workspace_id: "ws-sim".to_owned(),
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: "tasks.create".to_owned(),
            payload_json: serde_json::json!({
                "id": Uuid::new_v4().to_string(),
                "title": "Offline task"
            })
            .to_string(),
            wait: false,
        },
    )
    .await
    .expect("valid mutation queues");
    assert!(created.queued);

    WorkspaceReplicaService::<TestAuthorizer>::forget(
        &rpc,
        DummyCtx,
        ForgetRequest {
            service: SERVICE.to_owned(),
            account_id: "acct-1".to_owned(),
            receipt_id: "rcpt-1".to_owned(),
        },
    )
    .await
    .expect("forget succeeds");

    let err = WorkspaceReplicaService::<TestAuthorizer>::catalog(
        &rpc,
        DummyCtx,
        CatalogRequest {
            credential: Some(credential),
        },
    )
    .await
    .expect_err("forgotten receipt is rejected");
    assert_eq!(err.domain_code, "sign_in_required");

    manager.shutdown().await;
    assert!(tracker.is_closed());
    assert!(tracker.is_empty(), "shutdown waits for owned tasks");
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn resume_pending_outbox_runs_in_owned_tracker_and_shutdown_waits() {
    let dir = temp_state_dir("sigo-replica-resume");
    let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
    {
        let store = WorkspaceReplicaStore::open_with_clock(&dir, Arc::<FakeClock>::clone(&clock))
            .await
            .unwrap();
        let scope = scope();
        let workspace = Workspace {
            id: "ws-sim".parse().unwrap(),
            address: None,
            name: "Sim".to_owned(),
            key: "SIM".to_owned(),
            color: "tile-1".to_owned(),
            version: 1,
            role: WorkspaceRole::Owner,
            member_count: 1,
            members_can_invite: true,
            can_invite: true,
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
        };
        assert!(store.save_catalog(&scope, vec![workspace]).await.unwrap());
        assert_eq!(
            store
                .enqueue(
                    &scope,
                    &"ws-sim".parse().unwrap(),
                    sigo_workspace_replica::ReplicaMutation {
                        mutation_id: Uuid::new_v4().to_string().parse().unwrap(),
                        mutation_type: "tasks.create".to_owned(),
                        payload: serde_json::json!({
                            "id": Uuid::new_v4().to_string(),
                            "title": "Pending outbox task"
                        }),
                    },
                )
                .await
                .unwrap(),
            sigo_workspace_replica::EnqueueResult::Ok
        );
        store.close().await;
    }
    let tracker = TaskTracker::new();
    let reads = Arc::new(AtomicUsize::new(0));
    let config = Config::new(dir.clone(), tracker.clone())
        .with_clock(clock)
        .with_credential_port(Arc::new(FakeCredentialPort {
            unknown_reads: 1,
            reads: Arc::clone(&reads),
        }))
        .with_account_link_port(Arc::new(FakeAccountLinkPort))
        .with_timeouts(
            Duration::from_millis(50),
            Duration::from_millis(250),
            Duration::from_millis(25),
        );
    let manager = WorkspaceReplicaManager::new(config);
    manager.resume_pending_outboxes_at_boot();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while reads.load(Ordering::SeqCst) < 2 && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        reads.load(Ordering::SeqCst) >= 2,
        "the boot task asks again for an account it did not know"
    );
    assert!(!tracker.is_empty(), "boot task is owned by the TaskTracker");
    manager.shutdown().await;
    assert!(tracker.is_closed());
    assert!(tracker.is_empty(), "shutdown waits for outbox tasks");
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_comment_carries_the_agent_that_this_computer_saw_before_the_one_it_claims() {
    let dir = temp_state_dir("sigo-replica-via");
    // The sender gives up on writes that are older than the Service remembers, by the real clock.
    let clock = Arc::new(FakeClock::new(SystemClock.now()));
    seed_replica(&dir, Arc::clone(&clock)).await;
    let tracker = TaskTracker::new();
    let manager = WorkspaceReplicaManager::new(cram_config(&dir, clock, tracker));
    let credential = ReplicaScopeCredential {
        service: SERVICE.to_owned(),
        token: String::new(),
    };
    let task = WorkspaceReplicaService::<TestAuthorizer>::list_tasks(
        &WorkspaceReplicaRpc::new(manager.clone(), Arc::new(FakeCallerAgent(None))),
        DummyCtx,
        ListTasksRequest {
            credential: Some(credential.clone()),
            workspace_id: "ws-sim".to_owned(),
            filters: None,
            confirm: false,
        },
    )
    .await
    .unwrap()
    .tasks
    .remove(0);

    for (seen, id) in [
        (Some("Codex"), "by-codex"),
        (None, "by-an-agent-outside"),
        (Some("two\nlines"), "by-a-strange-agent"),
    ] {
        let rpc = WorkspaceReplicaRpc::new(manager.clone(), Arc::new(FakeCallerAgent(seen)));
        let posted = WorkspaceReplicaService::<TestAuthorizer>::mutate(
            &rpc,
            DummyCtx,
            MutateRequest {
            recovery_generation:1,
                credential: Some(credential.clone()),
                workspace_id: "ws-sim".to_owned(),
                mutation_id: Uuid::new_v4().to_string(),
                mutation_type: "comments.post".to_owned(),
                payload_json: serde_json::json!({
                    "id": id, "subject":{"kind":"task","id":task.id}, "body": "Fixed", "via": "Claimed"
                })
                .to_string(),
                wait: false,
            },
        )
        .await
        .expect("an uncertain agent never blocks a comment");
        assert!(posted.queued);
    }

    let view = WorkspaceReplicaService::<TestAuthorizer>::get_task(
        &WorkspaceReplicaRpc::new(manager.clone(), Arc::new(FakeCallerAgent(None))),
        DummyCtx,
        GetTaskRequest {
            credential: Some(credential),
            workspace_id: "ws-sim".to_owned(),
            has_number: false,
            number: 0,
            task_id: task.id,
        },
    )
    .await
    .unwrap();
    let mut via: Vec<_> = view
        .comment_threads
        .into_iter()
        .flat_map(|thread| thread.comments)
        .map(|comment| (comment.id, comment.via))
        .collect();
    via.sort();
    assert_eq!(
        via,
        [
            ("by-a-strange-agent".to_owned(), None),
            ("by-an-agent-outside".to_owned(), Some("Claimed".to_owned())),
            ("by-codex".to_owned(), Some("Codex".to_owned())),
        ]
    );
    manager.shutdown().await;
    let _ = fs::remove_dir_all(&dir);
}

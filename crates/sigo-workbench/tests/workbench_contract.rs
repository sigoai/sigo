//! Black-box contract tests for the `sigo-workbench` Layer 3 public facade.
//!
//! Drives the generated RPC services through `RpcRouter` over in-memory mux sessions with
//! constructor-injected fake ports, `FakeClock`, and a temporary state directory/SQLite store.

use sigo_types::BoxFuture;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use herdr_client::layout::{
    HERDR_APP_DOC_NAME, LayoutEditOutcome, LayoutIntent, edit_layout_document,
};
use serde_json::json;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_environment_store::EnvironmentStore;
use sigo_protocol::layout::v1::LayoutServiceServer;
use sigo_protocol::layout::v1::{
    EditLayoutRequest, ReadLayoutRequest, layout_service::methods as layout_methods,
};
use sigo_protocol::terminals::v1::{
    EndTerminalRequest, EndTerminalResponse, EnterWorktreeRequest, GetWorktreeCatalogRequest,
    ReconnectMachineRequest, ReconnectMachineResponse, RemoveMachineRequest, RemoveMachineResponse,
    RemoveScratchRequest, RemoveWorktreeRequest, RemoveWorktreeResponse, RerunTerminalRequest,
    StageScreenshotRequest, SummonScratchRequest, TerminalDirectoryServiceServer,
    WorkbenchServiceServer, WorktreeServiceServer,
    terminal_directory_service::methods as dir_methods,
    worktree_service::methods as worktree_methods,
};
use sigo_rpc::{
    RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcError, RpcRouter,
    StatusCode, Trailer, WorkbenchCall,
};
use sigo_terminal_streams::{CoreHostPort, PowerSignal, TerminalStreams};
use sigo_types::error::codes;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use sigo_workbench::{
    AgentLaunchHookPort, AgentProjectionPort, Config, CoreStatePort, DocInvalidatedEvent,
    EnvironmentProjectionHub, EnvironmentScopePort, LayoutManager, LayoutRpcService,
    LocalEnvironment, TerminalDirectoryManager, TerminalDirectoryRpcService, WorkbenchRpcService,
    WorktreeManager, WorktreeRpcService,
};
use tokio::sync::{broadcast, watch};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

struct FakeHost;

impl CoreHostPort for FakeHost {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        let (tx, _) = watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        });
        tx.subscribe()
    }
    fn log_connected(&self, _sockets: &[PathBuf]) {}
    fn log_unreachable(
        &self,
        _sockets: &[PathBuf],
        _stage: &'static str,
        _code: &str,
        _elapsed_ms: Option<u32>,
    ) {
    }
    fn notify_core_lost(&self, _stage: &str, _code: &str) {}
}

struct FakeCoreState {
    selection_tx: watch::Sender<u64>,
}

impl FakeCoreState {
    fn new() -> Self {
        let (selection_tx, _) = watch::channel(7);
        Self { selection_tx }
    }
}

impl CoreStatePort for FakeCoreState {
    fn selection_generation(&self) -> u64 {
        *self.selection_tx.borrow()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.selection_tx.subscribe()
    }
}

struct FakeEnvironmentScope {
    environment: LocalEnvironment,
}

impl EnvironmentScopePort for FakeEnvironmentScope {
    fn local_environment(&self) -> BoxFuture<'_, LocalEnvironment> {
        Box::pin(async move { self.environment.clone() })
    }
    fn environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(async move { self.environment.id.clone() })
    }
}

struct FakeAgents {
    doc_tx: broadcast::Sender<DocInvalidatedEvent>,
}

impl FakeAgents {
    fn new() -> Self {
        let (doc_tx, _) = broadcast::channel(8);
        Self { doc_tx }
    }
}

impl AgentProjectionPort for FakeAgents {
    fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent> {
        self.doc_tx.subscribe()
    }
    fn terminal_cwds(&self, _core_id: &sigo_types::id::CoreId) -> HashMap<String, String> {
        HashMap::new()
    }
}

struct FakeLaunchHooks;

impl AgentLaunchHookPort for FakeLaunchHooks {
    fn prepare_agent_chat_hook(
        &self,
        _agent: &str,
        _state_dir: &Path,
        _cwd: &Path,
    ) -> Option<sigo_workbench::AgentChatHook> {
        None
    }
    fn shell_quote(&self, arg: &str) -> String {
        format!("'{arg}'")
    }
}

#[derive(Clone)]
struct TestCaller {
    local_owner: bool,
}

struct Capability {
    context: RpcContext,
    local_owner: bool,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl WorkbenchCall for Capability {
    fn is_local_owner(&self) -> bool {
        self.local_owner
    }
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }
    fn record_activity(&self) {}
    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            context,
            local_owner: caller.local_owner,
        })
    }
    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }
    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct Harness {
    state_dir: PathBuf,
    environment_id: String,
    streams: TerminalStreams,
    hub: EnvironmentProjectionHub,
    tasks: TaskTracker,
    rpc: RpcClient,
    dispatch: tokio::task::JoinHandle<()>,
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

impl Harness {
    async fn new(local_owner: bool, allow_remote_writes: bool) -> Self {
        let state_dir = temp_state_dir("sigo-workbench-contract");
        let environment_id = EnvironmentStore::new(&state_dir)
            .load_or_create_environment_id()
            .await
            .unwrap();
        assert!(state_dir.join("environment.sqlite").exists());
        let clock = Arc::new(FakeClock::new(UnixMs(1_735_000_000_000)));
        assert_eq!(clock.now(), UnixMs(1_735_000_000_000));
        let tasks = TaskTracker::new();
        let core_state: Arc<dyn CoreStatePort> = Arc::new(FakeCoreState::new());
        let scope: Arc<dyn EnvironmentScopePort> = Arc::new(FakeEnvironmentScope {
            environment: LocalEnvironment {
                id: environment_id.clone(),
                name: "test-env".to_owned(),
            },
        });
        let agents: Arc<dyn AgentProjectionPort> = Arc::new(FakeAgents::new());
        let hooks: Arc<dyn AgentLaunchHookPort> = Arc::new(FakeLaunchHooks);
        let config = Config::new(
            state_dir.clone(),
            tasks.clone(),
            Arc::clone(&core_state),
            Arc::clone(&scope),
            agents,
            hooks,
        )
        .with_clock(clock)
        .with_allow_remote_writes(allow_remote_writes);
        let streams = TerminalStreams::new(
            sigo_terminal_streams::Config::new(state_dir.clone()),
            Arc::new(FakeHost),
        );
        let hub = EnvironmentProjectionHub::new(
            Arc::clone(&core_state),
            Arc::clone(&scope),
            &tokio_util::sync::CancellationToken::new(),
        );
        let layout = LayoutManager::new(config.clone(), streams.clone());
        let directory = TerminalDirectoryManager::new(
            config.clone(),
            streams.clone(),
            hub.clone(),
            layout.clone(),
        );
        let worktree = WorktreeManager::new(config, streams.clone(), layout.clone());
        let router = Arc::new(
            RpcRouter::new(TestAuthorizer)
                .with_service(WorkbenchServiceServer::new(WorkbenchRpcService::new(
                    streams.clone(),
                    scope,
                )))
                .with_service(LayoutServiceServer::new(LayoutRpcService::new(layout)))
                .with_service(TerminalDirectoryServiceServer::new(
                    TerminalDirectoryRpcService::new(directory),
                ))
                .with_service(WorktreeServiceServer::new(WorktreeRpcService::new(
                    worktree,
                ))),
        );
        let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let client_session = MuxSession::open_local(
            client_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let server_session = MuxSession::open_local(
            server_carrier,
            SessionRole::Responder,
            SessionOptions::default(),
        );
        let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller { local_owner }));
        Self {
            state_dir,
            environment_id: environment_id.into_inner(),
            streams,
            hub,
            tasks,
            rpc: RpcClient::new(client_session),
            dispatch,
        }
    }

    async fn finish(self) {
        self.dispatch.abort();
        self.hub.stop().await;
        self.streams.close_all().await;
        self.tasks.close();
        self.tasks.wait().await;
        let _ = fs::remove_dir_all(&self.state_dir);
    }
}

fn domain_code(err: RpcError) -> (i32, String) {
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => (status, domain_code),
        other => panic!("expected a status trailer, got {other:?}"),
    }
}

#[tokio::test]
async fn workbench_catalog_and_screen_reads_are_scoped_to_this_environment() {
    use sigo_protocol::terminals::v1::{
        GetCatalogRequest, GetCatalogResponse, ReadScreenRequest, ReadScreenResponse, TerminalRef,
        workbench_service::methods,
    };

    let harness = Harness::new(false, false).await;
    let catalog = harness
        .rpc
        .unary::<_, GetCatalogResponse>(
            methods::GET_CATALOG,
            &GetCatalogRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .catalog
        .unwrap();
    assert_eq!(catalog.environment_id, harness.environment_id);
    assert_eq!(catalog.name, "test-env");
    assert_eq!(
        catalog.targets,
        Vec::<sigo_protocol::terminals::v1::CatalogTarget>::new()
    );
    let error = harness
        .rpc
        .unary::<_, ReadScreenResponse>(
            methods::READ_SCREEN,
            &ReadScreenRequest {
                reference: Some(TerminalRef {
                    environment_id: "another-environment".into(),
                    core_id: "core".into(),
                    terminal_id: "terminal".into(),
                }),
                lines: 1,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(domain_code(error).1, codes::TERMINAL_UNAVAILABLE);
    harness.finish().await;
}

#[tokio::test]
async fn layout_and_directory_services_reject_missing_core_and_invalid_requests() {
    let harness = Harness::new(true, false).await;
    assert_eq!(harness.environment_id.len(), 36);

    let read_err = harness
        .rpc
        .unary::<_, sigo_protocol::layout::v1::ReadLayoutResponse>(
            layout_methods::READ_LAYOUT,
            &ReadLayoutRequest {
                core_id: "missing-core".to_owned(),
                create_operation_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(read_err),
        (
            StatusCode::NotFound as i32,
            codes::CORE_UNAVAILABLE.to_owned()
        )
    );

    let edit_err = harness
        .rpc
        .unary::<_, sigo_protocol::layout::v1::EditLayoutResponse>(
            layout_methods::EDIT_LAYOUT,
            &EditLayoutRequest {
                core_id: String::new(),
                version: 1,
                intent: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(edit_err),
        (
            StatusCode::InvalidArgument as i32,
            codes::INVALID_REQUEST.to_owned()
        )
    );

    let dir_err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::ListDirectoryResponse>(
            dir_methods::LIST_DIRECTORY,
            &sigo_protocol::terminals::v1::ListDirectoryRequest { refresh: true },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(dir_err),
        (
            StatusCode::Unavailable as i32,
            codes::CORE_UNAVAILABLE.to_owned()
        )
    );

    let screenshot_err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::StageScreenshotResponse>(
            dir_methods::STAGE_SCREENSHOT,
            &StageScreenshotRequest {
                target: None,
                name: "shot.png".to_owned(),
                data: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(screenshot_err),
        (
            StatusCode::InvalidArgument as i32,
            codes::INVALID_REQUEST.to_owned()
        )
    );

    let hub_subscribe = harness
        .hub
        .subscribe_with_resume(&harness.streams, &"env-test".parse().unwrap(), None)
        .await;
    assert!(hub_subscribe.is_none());
    harness.finish().await;
}

#[tokio::test]
async fn worktree_service_requires_control_permission_for_non_owner() {
    let harness = Harness::new(false, false).await;
    let err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::SummonScratchResponse>(
            worktree_methods::SUMMON_SCRATCH,
            &SummonScratchRequest { target: None },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(err),
        (
            StatusCode::PermissionDenied as i32,
            codes::CONTROL_DENIED.to_owned()
        )
    );

    let err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::RemoveScratchResponse>(
            worktree_methods::REMOVE_SCRATCH,
            &RemoveScratchRequest { reference: None },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(err),
        (
            StatusCode::PermissionDenied as i32,
            codes::CONTROL_DENIED.to_owned()
        )
    );

    let err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::RerunTerminalResponse>(
            dir_methods::RERUN_TERMINAL,
            &RerunTerminalRequest {
                reference: Some(sigo_protocol::terminals::v1::TerminalRef {
                    environment_id: harness.environment_id.clone(),
                    core_id: "missing-core".to_owned(),
                    terminal_id: "t1".to_owned(),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(err),
        (
            StatusCode::PermissionDenied as i32,
            codes::CONTROL_DENIED.to_owned()
        )
    );

    // Ending programs, changing machines and deleting worktrees need the same permission.
    let machine = (harness.environment_id.clone(), "machine".to_owned());
    let options = RpcCallOptions::default;
    let rpc = &harness.rpc;
    let errors = [
        rpc.unary::<_, EndTerminalResponse>(
            dir_methods::END_TERMINAL,
            &EndTerminalRequest {
                reference: Some(sigo_protocol::terminals::v1::TerminalRef {
                    environment_id: harness.environment_id.clone(),
                    core_id: "missing-core".to_owned(),
                    terminal_id: "t1".to_owned(),
                }),
            },
            options(),
        )
        .await
        .unwrap_err(),
        rpc.unary::<_, ReconnectMachineResponse>(
            dir_methods::RECONNECT_MACHINE,
            &ReconnectMachineRequest {
                environment_id: machine.0.clone(),
                machine_id: machine.1.clone(),
            },
            options(),
        )
        .await
        .unwrap_err(),
        rpc.unary::<_, RemoveMachineResponse>(
            dir_methods::REMOVE_MACHINE,
            &RemoveMachineRequest {
                environment_id: machine.0,
                machine_id: machine.1,
            },
            options(),
        )
        .await
        .unwrap_err(),
        rpc.unary::<_, RemoveWorktreeResponse>(
            worktree_methods::REMOVE_WORKTREE,
            &RemoveWorktreeRequest {
                core_id: "missing-core".to_owned(),
                space_id: "space-1".to_owned(),
                ..Default::default()
            },
            options(),
        )
        .await
        .unwrap_err(),
    ];
    for err in errors {
        assert_eq!(domain_code(err).1, codes::CONTROL_DENIED);
    }
    harness.finish().await;
}

#[tokio::test]
async fn worktree_catalog_validates_requests_without_waking_runtime() {
    let harness = Harness::new(true, false).await;

    let catalog_err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::GetWorktreeCatalogResponse>(
            worktree_methods::GET_WORKTREE_CATALOG,
            &GetWorktreeCatalogRequest {
                core_id: "missing-core".to_owned(),
                space_id: "space-1".to_owned(),
                source: None,
                branch: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(catalog_err),
        (
            StatusCode::NotFound as i32,
            codes::CORE_UNAVAILABLE.to_owned()
        )
    );

    let enter_err = harness
        .rpc
        .unary::<_, sigo_protocol::terminals::v1::EnterWorktreeResponse>(
            worktree_methods::ENTER_WORKTREE,
            &EnterWorktreeRequest {
                core_id: "missing-core".to_owned(),
                space_id: "space-1".to_owned(),
                source: None,
                choice: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(
        domain_code(enter_err),
        (
            StatusCode::InvalidArgument as i32,
            codes::INVALID_REQUEST.to_owned()
        )
    );
    harness.finish().await;
}

#[test]
fn herdr_app_layout_roundtrip_preserves_unknown_fields_and_keys() {
    let document = json!({
        "x-herdr-version": 3,
        "spaces": [{
            "id": "sp1",
            "name": "sigo",
            "folder": "/tmp/sigo",
            "x-color": "teal",
            "tabs": [{
                "id": "tb1",
                "name": "main",
                "x-meta": { "pinned": true },
                "root": {
                    "id": "g1",
                    "type": "row",
                    "children": [
                        { "id": "p1", "type": "block", "content": { "terminal": "t1" } },
                        { "id": "w1", "type": "webview", "url": "https://example.com" }
                    ]
                }
            }]
        }],
        "focus": { "space": "sp1" }
    });
    let edited = edit_layout_document(
        1,
        Some(&document),
        1,
        &LayoutIntent::Rename {
            space_id: "sp1".parse().unwrap(),
            tab_id: None,
            name: "renamed".to_owned(),
        },
        None,
    );
    assert!(matches!(edited.outcome, LayoutEditOutcome::Settled { .. }));
    let after = edited.after.expect("edited document");
    let serialized = serde_json::to_string(&after).unwrap();
    let restored: serde_json::Value = serde_json::from_str(&serialized).unwrap();
    assert_eq!(restored["x-herdr-version"], 3);
    assert_eq!(restored["spaces"][0]["x-color"], "teal");
    assert_eq!(restored["spaces"][0]["tabs"][0]["x-meta"]["pinned"], true);
    assert_eq!(
        restored["spaces"][0]["tabs"][0]["root"]["children"][1]["type"],
        "webview"
    );
    assert_eq!(restored["spaces"][0]["name"], "renamed");
    assert_eq!(restored["focus"]["space"], "sp1");
    let _ = HERDR_APP_DOC_NAME;
}

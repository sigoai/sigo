//! Black-box contract tests for `sigo-peer-environment` through its public facade and RPC seam.

use sigo_types::id::{DeviceId, EnvironmentId};
use sigo_types::peer::{PeerCredentials, PeerOrigin};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::{MAX_SECURE_CHANNEL_FRAME, POINT_SIZE};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_environment_store::EnvironmentStore;
use sigo_peer_environment::{
    ApprovalAdmissionError, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort,
    ApprovalResponse, Config, LinkedEnvironment, LocalStreamBridgePort, PeerEnvironmentPool,
    PeerEnvironmentRpc, PeerEnvironmentTargetRpc, PeerIdentityPort,
};
use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, ConnectPeerEnvironmentRequest, ExecRemoteTerminalProgramRequest,
    ExecTargetTerminalProgramRequest, ListTargetAgentsRequest, PeerEnvironmentOutcome,
    PeerEnvironmentServiceClient, PeerEnvironmentTarget, PeerEnvironmentTargetServiceClient,
    ReplyRemoteAgentRequest, ReplyTargetAgentRequest, SendRemoteTerminalInputRequest,
    SendTargetTerminalInputRequest, StopRemoteAgentRequest, StopTargetAgentRequest,
    UpdatePeerEnvironmentRequest, WaitTargetAgentResponse,
};
use sigo_protocol::terminals::v1::{
    AgentRequest, ExecProgramRequest, ListAgentsResponse, ReadScreenRequest, ReadScreenResponse,
    ReplyAgentRequest, ReplyAgentResponse, SendInputRequest, SendInputResponse, StopAgentRequest,
    StopAgentResponse, WaitAgentEventKind, WaitAgentRequest,
};
use sigo_protocol::{METHOD_PEER_ENVIRONMENT_ATTACH, SUPPORTED_PROTOCOL_VERSIONS};
use sigo_rpc::{
    AuthPolicy, LocalOwnerCall, OpenHeader, RpcAuthorizer, RpcCallOptions, RpcCapability,
    RpcClient, RpcContext, RpcError, RpcRouter, StatusCode, Trailer, TrustedRelayCall,
    encode_open_header,
};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_types::BoxFuture;
use sigo_types::error::codes;
use sigo_types::time::{FakeClock, UnixMs};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

#[derive(Clone)]
struct TestCaller;

struct LocalCapability {
    context: RpcContext,
    peer: PeerCredentials,
}

impl RpcCapability for LocalCapability {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl LocalOwnerCall for LocalCapability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }

    fn local_peer(&self) -> PeerCredentials {
        self.peer.clone()
    }
}

struct RelayCapability {
    context: RpcContext,
    device_id: DeviceId,
    public_key: [u8; POINT_SIZE],
}

impl RpcCapability for RelayCapability {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl TrustedRelayCall for RelayCapability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }

    fn relay_device_id(&self) -> &DeviceId {
        &self.device_id
    }

    fn relay_device_public_key(&self) -> [u8; POINT_SIZE] {
        self.public_key
    }
}

struct DummyCapability;

impl RpcCapability for DummyCapability {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

#[derive(Clone)]
struct TestAuthorizer {
    device_id: DeviceId,
    public_key: [u8; POINT_SIZE],
    local_peer: PeerCredentials,
}

impl TestAuthorizer {
    fn new() -> Self {
        Self {
            device_id: "d".repeat(64).parse().unwrap(),
            public_key: [0x04; POINT_SIZE],
            local_peer: PeerCredentials::non_owner(),
        }
    }

    fn with_relay(device_id: DeviceId, public_key: [u8; POINT_SIZE]) -> Self {
        Self {
            device_id,
            public_key,
            local_peer: PeerCredentials::non_owner(),
        }
    }

    fn with_local_peer(mut self, local_peer: PeerCredentials) -> Self {
        self.local_peer = local_peer;
        self
    }
}

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = DummyCapability;
    type LocalOwnerCtx = LocalCapability;
    type RelayDeviceCtx = DummyCapability;
    type TrustedRelayCtx = RelayCapability;
    type WorkbenchCtx = DummyCapability;
    type RuntimeInternalCtx = DummyCapability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn authorize_public(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(DummyCapability)
    }

    fn authorize_local_owner(
        &self,
        _caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        Ok(LocalCapability {
            context,
            peer: self.local_peer.clone(),
        })
    }

    fn authorize_relay_device(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        Ok(DummyCapability)
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        Ok(RelayCapability {
            context,
            device_id: self.device_id.clone(),
            public_key: self.public_key,
        })
    }

    fn authorize_workbench(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        Ok(DummyCapability)
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        Ok(DummyCapability)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct FakeIdentity {
    linked: Option<LinkedEnvironment>,
    environment_id: EnvironmentId,
    public_key: Option<String>,
}

impl PeerIdentityPort for FakeIdentity {
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>> {
        Box::pin(async move { self.linked.clone() })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.public_key.clone() })
    }

    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(async move { self.environment_id.clone() })
    }
}

struct StoreIdentity {
    state_dir: PathBuf,
}

impl PeerIdentityPort for StoreIdentity {
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>> {
        Box::pin(async move {
            let snapshot = EnvironmentStore::new(&self.state_dir)
                .read_link_snapshot()
                .await
                .ok()
                .flatten()?;
            Some(LinkedEnvironment {
                environment_id: snapshot.environment_id,
                service_origin: snapshot.service_origin,
                account_id: snapshot.account_id,
                linked_at: UnixMs(snapshot.linked_at),
                unlinked_at: snapshot.ended.map(|ended| UnixMs(ended.at)),
                identity_pkcs8: snapshot.identity_pkcs8,
            })
        })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            EnvironmentStore::new(&self.state_dir)
                .read_environment_public_key_b64u()
                .await
                .ok()
                .flatten()
        })
    }

    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(async move {
            EnvironmentStore::new(&self.state_dir)
                .read_environment_id()
                .await
                .unwrap()
                .unwrap()
        })
    }
}

struct ImmediateApprovalGate;

impl ApprovalGatePort for ImmediateApprovalGate {
    fn admit(
        &self,
        _caller_identity: PeerCredentials,
        _facts: ApprovalFacts,
        immediate: Box<dyn FnOnce() -> BoxFuture<'static, ApprovalResponse> + Send + 'static>,
        _deferred: Box<
            dyn FnOnce() -> BoxFuture<'static, ApprovalExecutionOutcome> + Send + 'static,
        >,
    ) -> BoxFuture<'static, Result<ApprovalResponse, ApprovalAdmissionError>> {
        Box::pin(async move { Ok(immediate().await) })
    }
}

struct RecordingApprovalGate {
    observed: Mutex<Option<(u32, ApprovalFacts)>>,
}

impl ApprovalGatePort for RecordingApprovalGate {
    fn admit(
        &self,
        caller_identity: PeerCredentials,
        facts: ApprovalFacts,
        _immediate: Box<dyn FnOnce() -> BoxFuture<'static, ApprovalResponse> + Send + 'static>,
        _deferred: Box<
            dyn FnOnce() -> BoxFuture<'static, ApprovalExecutionOutcome> + Send + 'static,
        >,
    ) -> BoxFuture<'static, Result<ApprovalResponse, ApprovalAdmissionError>> {
        *self.observed.lock().unwrap() = Some((caller_identity.pid, facts));
        Box::pin(async {
            Ok(ApprovalResponse::ReplyRemoteAgent(Box::new(
                sigo_protocol::environment::v1::ReplyRemoteAgentResponse {
                    outcome: PeerEnvironmentOutcome::Error as i32,
                    status: String::new(),
                    agent: None,
                    agent_error_code: String::new(),
                    verification_code: String::new(),
                    pending_expires_at_ms: 0,
                    error_code: "approval_test".to_owned(),
                },
            )))
        })
    }
}

#[derive(Default)]
struct FakeBridge {
    calls: Mutex<Vec<String>>,
}

impl FakeBridge {
    fn note(&self, call: impl Into<String>) {
        self.calls.lock().unwrap().push(call.into());
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl LocalStreamBridgePort for FakeBridge {
    fn get_catalog(&self) -> BoxFuture<'static, sigo_protocol::terminals::v1::EnvironmentCatalog> {
        self.note("catalog");
        Box::pin(async {
            sigo_protocol::terminals::v1::EnvironmentCatalog {
                environment_id: "env-local".to_owned(),
                name: "Local".to_owned(),
                targets: Vec::new(),
            }
        })
    }

    fn read_screen(
        &self,
        request: ReadScreenRequest,
    ) -> BoxFuture<'static, Result<ReadScreenResponse, Trailer>> {
        self.note(format!("screen:{}", request.lines));
        Box::pin(async move {
            Ok(ReadScreenResponse {
                text: format!("lines:{}", request.lines),
            })
        })
    }

    fn list_agents(&self) -> BoxFuture<'static, ListAgentsResponse> {
        self.note("list-agents");
        Box::pin(async {
            ListAgentsResponse {
                entries: Vec::new(),
                error_code: "core_unavailable".to_owned(),
            }
        })
    }

    fn wait_agent(
        &self,
        _request: WaitAgentRequest,
        responses: sigo_rpc::ResponseSink<WaitTargetAgentResponse>,
        _ctx: RpcContext,
    ) -> BoxFuture<'static, Result<(), Trailer>> {
        self.note("wait-agent");
        Box::pin(async move {
            let _ = responses
                .send(&WaitTargetAgentResponse {
                    kind: WaitAgentEventKind::Done as i32,
                    entry: None,
                    error_code: "agent_gone".to_owned(),
                })
                .await;
            Ok(())
        })
    }

    fn reply_agent(
        &self,
        device_id: DeviceId,
        _request: ReplyAgentRequest,
    ) -> BoxFuture<'static, ReplyAgentResponse> {
        self.note(format!("reply-agent:{device_id}"));
        Box::pin(async {
            ReplyAgentResponse {
                status: "sent".to_owned(),
                error_code: String::new(),
                agent: None,
            }
        })
    }

    fn stop_agent(&self, _request: StopAgentRequest) -> BoxFuture<'static, StopAgentResponse> {
        self.note("stop-agent");
        Box::pin(async {
            StopAgentResponse {
                stopped: true,
                error_code: String::new(),
            }
        })
    }

    fn send_input(&self, request: SendInputRequest) -> BoxFuture<'static, SendInputResponse> {
        self.note(format!("send-input:{}", request.data.len()));
        Box::pin(async {
            SendInputResponse {
                accepted: true,
                error_code: String::new(),
            }
        })
    }

    fn exec_program(
        &self,
        request: ExecProgramRequest,
    ) -> BoxFuture<'static, sigo_protocol::terminals::v1::ExecProgramResponse> {
        self.note(format!("exec-program:{}", request.argv.len()));
        Box::pin(async {
            sigo_protocol::terminals::v1::ExecProgramResponse {
                stdout: b"ok".to_vec(),
                stderr: Vec::new(),
                has_exit_code: true,
                exit_code: 0,
                timed_out: false,
                truncated: false,
                error_code: String::new(),
            }
        })
    }

    fn target_terminal_records(
        &self,
        _stream: Arc<sigo_channel::session::MuxStream>,
        device_id: Option<DeviceId>,
        _ctx: RpcContext,
    ) -> BoxFuture<'static, ()> {
        self.note(format!(
            "records:{}",
            device_id.map(|id| id.to_string()).unwrap_or_default()
        ));
        Box::pin(async {})
    }
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn open_sessions() -> (MuxSession, MuxSession) {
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
    (client_session, server_session)
}

#[tokio::test]
async fn initiator_write_rpcs_enforce_local_allow_remote_writes_gate() {
    let state_dir = temp_state_dir("sigo-peer-write-gate");
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks.clone()).with_allow_remote_writes(false);
    let identity: Arc<dyn PeerIdentityPort> = Arc::new(FakeIdentity {
        linked: None,
        environment_id: "env-local".parse().unwrap(),
        public_key: None,
    });
    let pool = PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    let rpc = PeerEnvironmentRpc::new(
        config,
        pool.clone(),
        identity,
        Arc::new(ImmediateApprovalGate),
    );
    let (client_session, server_session) = open_sessions();
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer::new())
            .with_service(sigo_protocol::environment::v1::PeerEnvironmentServiceServer::new(rpc)),
    );
    let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
    let client = PeerEnvironmentServiceClient::new(RpcClient::new(client_session));

    let target = PeerEnvironmentTarget {
        service_origin: "http://127.0.0.1:1".to_owned(),
        environment_id: "env-remote".to_owned(),
        generation: "gen-1".to_owned(),
        bearer: "tok".to_owned(),
    };
    let reference = sigo_protocol::terminals::v1::TerminalRef {
        environment_id: "env-remote".to_owned(),
        core_id: "core-1".to_owned(),
        terminal_id: "t1".to_owned(),
    };
    let opts = RpcCallOptions::default();

    let reply = client
        .reply_remote_agent(
            &ReplyRemoteAgentRequest {
                target: Some(target.clone()),
                request: Some(AgentRequest {
                    reference: Some(reference.clone()),
                    created_at: 1,
                    turn: 1,
                    blocked_at: 2,
                }),
                input_kind: 2,
                input_value: "ok".to_owned(),
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(reply.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(reply.error_code, codes::REMOTE_WRITE_DISABLED);

    let stop = client
        .stop_remote_agent(
            &StopRemoteAgentRequest {
                target: Some(target.clone()),
                reference: Some(reference.clone()),
                has_created_at: true,
                created_at: 1,
                turn: 1,
                state: 2,
                has_since: false,
                since: 0,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(stop.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(stop.error_code, codes::REMOTE_WRITE_DISABLED);

    let send = client
        .send_remote_terminal_input(
            &SendRemoteTerminalInputRequest {
                target: Some(target.clone()),
                reference: Some(reference.clone()),
                data: b"hello".to_vec(),
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(send.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(send.error_code, codes::REMOTE_WRITE_DISABLED);

    let exec = client
        .exec_remote_terminal_program(
            &ExecRemoteTerminalProgramRequest {
                target: Some(target.clone()),
                reference: Some(reference),
                argv: vec!["/bin/true".to_owned()],
                timeout_seconds: 5,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(exec.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(exec.error_code, codes::REMOTE_WRITE_DISABLED);

    let update = client
        .update_peer_environment(
            &UpdatePeerEnvironmentRequest {
                target: Some(target),
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(update.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(update.error_code, codes::REMOTE_WRITE_DISABLED);

    // Invalid requests still surface the canonical invalid_request trailer.
    let missing_target = client
        .connect_peer_environment(
            &ConnectPeerEnvironmentRequest { target: None },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        missing_target,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::InvalidArgument as i32
                && domain_code == codes::INVALID_REQUEST
    ));

    pool.close().await;
    dispatch.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn target_service_routes_status_workbench_agents_and_terminals_to_bridge() {
    let state_dir = temp_state_dir("sigo-peer-target-service");
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks.clone())
        .with_app_version("1.2.3")
        .with_features(vec!["access".to_owned()])
        .with_workbench_origin("http://127.0.0.1:9")
        .with_allow_remote_writes(true);
    let identity: Arc<dyn PeerIdentityPort> = Arc::new(FakeIdentity {
        linked: None,
        environment_id: "env-local".parse().unwrap(),
        public_key: None,
    });
    let bridge = Arc::new(FakeBridge::default());
    let target = PeerEnvironmentTargetRpc::new(config, identity, Arc::<FakeBridge>::clone(&bridge));
    let (client_session, server_session) = open_sessions();
    let router = Arc::new(RpcRouter::new(TestAuthorizer::new()).with_service(
        sigo_protocol::environment::v1::PeerEnvironmentTargetServiceServer::new(target),
    ));
    let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
    let client = PeerEnvironmentTargetServiceClient::new(RpcClient::new(client_session));
    let opts = RpcCallOptions::default();

    let ours = SUPPORTED_PROTOCOL_VERSIONS[0];
    // 0 is a caller that does not say: Desktop 0.1.29 and earlier.
    for older in [0, ours - 1] {
        let refused = client
            .get_remote_status(
                &sigo_protocol::environment::v1::GetRemoteStatusRequest {
                    protocol_version: older,
                },
                opts.clone(),
            )
            .await
            .unwrap_err();
        assert!(
            matches!(
                refused,
                RpcError::Status { status, ref domain_code, .. }
                    if status == StatusCode::FailedPrecondition as i32
                        && domain_code == codes::UPDATE_CLIENT
            ),
            "{older}: {refused:?}"
        );
    }
    // A newer caller decides itself, so that it can still tell this computer to update.
    client
        .get_remote_status(
            &sigo_protocol::environment::v1::GetRemoteStatusRequest {
                protocol_version: ours + 1,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    let status = client
        .get_remote_status(
            &sigo_protocol::environment::v1::GetRemoteStatusRequest {
                protocol_version: ours,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(status.app_version, "1.2.3");
    assert_eq!(status.environment_id, "env-local");
    assert_eq!(status.features, vec!["access".to_owned()]);
    assert!(status.allow_remote_writes);
    assert_eq!(
        status.protocol_version,
        SUPPORTED_PROTOCOL_VERSIONS.first().copied().unwrap_or(1)
    );

    let catalog = client
        .get_remote_workbench_catalog(
            &sigo_protocol::environment::v1::GetRemoteWorkbenchCatalogRequest {},
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(
        catalog.catalog.map(|c| c.environment_id),
        Some("env-local".to_owned())
    );

    let screen = client
        .read_remote_workbench_screen(
            &sigo_protocol::environment::v1::ReadRemoteWorkbenchScreenRequest {
                reference: None,
                lines: 12,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(screen.text, "lines:12");

    let agents = client
        .list_target_agents(&ListTargetAgentsRequest {}, opts.clone())
        .await
        .unwrap();
    assert_eq!(agents.error_code, "core_unavailable");

    let mut wait_stream = client
        .wait_target_agent(
            &sigo_protocol::environment::v1::WaitTargetAgentRequest {
                reference: None,
                has_created_at: false,
                created_at: 0,
                timeout_ms: 1_000,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    let event = wait_stream.recv().await.unwrap().unwrap();
    assert_eq!(event.kind, WaitAgentEventKind::Done as i32);
    assert_eq!(event.error_code, "agent_gone");

    let reply = client
        .reply_target_agent(
            &ReplyTargetAgentRequest {
                request: None,
                input_kind: 0,
                input_value: String::new(),
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(reply.status, "sent");
    assert!(
        bridge
            .calls()
            .contains(&format!("reply-agent:{}", "d".repeat(64)))
    );

    let stop = client
        .stop_target_agent(
            &StopTargetAgentRequest {
                reference: None,
                has_created_at: false,
                created_at: 0,
                turn: 0,
                state: 0,
                has_since: false,
                since: 0,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert!(stop.stopped);

    let sent = client
        .send_target_terminal_input(
            &SendTargetTerminalInputRequest {
                reference: None,
                data: b"hi".to_vec(),
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert!(sent.accepted);

    let empty_input = client
        .send_target_terminal_input(
            &SendTargetTerminalInputRequest {
                reference: None,
                data: Vec::new(),
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        empty_input,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::InvalidArgument as i32
                && domain_code == codes::INVALID_REQUEST
    ));

    let executed = client
        .exec_target_terminal_program(
            &ExecTargetTerminalProgramRequest {
                reference: None,
                argv: vec!["/bin/true".to_owned()],
                timeout_seconds: 5,
            },
            opts.clone(),
        )
        .await
        .unwrap();
    assert_eq!(executed.stdout, b"ok");

    let empty_argv = client
        .exec_target_terminal_program(
            &ExecTargetTerminalProgramRequest {
                reference: None,
                argv: Vec::new(),
                timeout_seconds: 5,
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        empty_argv,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::InvalidArgument as i32
                && domain_code == codes::INVALID_REQUEST
    ));

    let calls = bridge.calls();
    assert!(calls.contains(&"catalog".to_owned()));
    assert!(calls.contains(&"screen:12".to_owned()));
    assert!(calls.contains(&"list-agents".to_owned()));
    assert!(calls.contains(&"wait-agent".to_owned()));
    assert!(calls.contains(&"stop-agent".to_owned()));
    assert!(calls.contains(&"send-input:2".to_owned()));
    assert!(calls.contains(&"exec-program:1".to_owned()));

    dispatch.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn apply_remote_update_enforces_link_validation_and_single_flight() {
    let state_dir = temp_state_dir("sigo-peer-apply-update");
    let valid_req = ApplyRemoteUpdateRequest {
        target_generation: "gen-target".to_owned(),
        source_environment_id: "env-source".to_owned(),
        source_generation: "gen-source".to_owned(),
        admission: 1,
    };
    let target_signer = EnvironmentSigner::generate().unwrap();
    let source_signer = EnvironmentSigner::generate().unwrap();
    let source_pub_bytes: [u8; POINT_SIZE] = source_signer
        .public_key_bytes()
        .try_into()
        .expect("65-byte point");

    // Minimal local HTTP mock Service for `POST /v1/environment-link`.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let service_origin = format!("http://127.0.0.1:{}", addr.port());
    let expected_target_pub = target_signer.public_key_b64u().to_owned();
    let expected_source_pub = source_signer.public_key_b64u().to_owned();
    let mock_service = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let target_pub = expected_target_pub.clone();
            let source_pub = expected_source_pub.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 2048];
                let body_start = loop {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers = String::from_utf8_lossy(&buf[..body_start]);
                let content_len: usize = headers
                    .lines()
                    .find_map(|line| {
                        let (name, val) = line.split_once(':')?;
                        if name.eq_ignore_ascii_case("content-length") {
                            val.trim().parse().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                while buf.len() < body_start + content_len {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                let body = String::from_utf8_lossy(&buf[body_start..]);
                let json: serde_json::Value =
                    serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
                let env_id = json["environmentId"].as_str().unwrap_or("");
                let pub_key = json["publicKey"].as_str().unwrap_or("");
                let (etag, key_matches) = if env_id == "env-target" {
                    ("\"gen-target\"", pub_key == target_pub)
                } else if env_id == "env-source" {
                    ("\"gen-source\"", pub_key == source_pub)
                } else {
                    ("\"gen-other\"", false)
                };
                let resp_body =
                    format!("{{\"linked\":true,\"active\":true,\"keyMatches\":{key_matches}}}");
                let http = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: {etag}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = sock.write_all(http.as_bytes()).await;
            });
        }
    });

    // Seed `environment.sqlite` with local Environment identity & Account link.
    {
        let env_store = EnvironmentStore::new(&state_dir);
        env_store
            .set_environment_id(&"env-target".parse().unwrap())
            .await
            .unwrap();
        env_store.save_relay_identity(&target_signer).await.unwrap();
        env_store
            .save_account_link_at(
                &service_origin,
                &"acct-1".parse().unwrap(),
                1000,
                None,
                Some("Tester"),
            )
            .await
            .unwrap();
    }

    let clock = Arc::new(FakeClock::new(UnixMs(2_000_000)));
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks.clone())
        .with_workbench_origin("http://127.0.0.1:9")
        .with_allow_remote_writes(true)
        .with_clock(clock);
    let spawn_target = |config: Config| {
        let identity: Arc<dyn PeerIdentityPort> = Arc::new(StoreIdentity {
            state_dir: state_dir.clone(),
        });
        let bridge = Arc::new(FakeBridge::default());
        let target = PeerEnvironmentTargetRpc::new(config, identity, bridge);
        let (client_session, server_session) = open_sessions();
        let router = Arc::new(
            RpcRouter::new(TestAuthorizer::with_relay(
                "d".repeat(64).parse().unwrap(),
                source_pub_bytes,
            ))
            .with_service(
                sigo_protocol::environment::v1::PeerEnvironmentTargetServiceServer::new(target),
            ),
        );
        let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
        let client = PeerEnvironmentTargetServiceClient::new(RpcClient::new(client_session));
        (client, dispatch)
    };
    let (client, dispatch) = spawn_target(config.clone());
    let opts = RpcCallOptions::default();

    let bad_admission = client
        .apply_remote_update(
            &ApplyRemoteUpdateRequest {
                admission: 2,
                ..valid_req.clone()
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        bad_admission,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::InvalidArgument as i32
                && domain_code == codes::INVALID_REQUEST
    ));

    let no_updater = client
        .apply_remote_update(&valid_req, opts.clone())
        .await
        .unwrap_err();
    assert!(matches!(
        no_updater,
        RpcError::Status { ref domain_code, .. } if domain_code == codes::UPDATE_UNAVAILABLE
    ));

    let runs = Arc::new(AtomicUsize::new(0));
    let (gate_tx, gate_rx) = watch::channel(false);
    let runs_cb = Arc::clone(&runs);
    let updater = sigo_peer_environment::RemoteUpdater::new(Arc::new(move |port| {
        let runs_cb = Arc::clone(&runs_cb);
        let mut gate_rx = gate_rx.clone();
        Box::pin(async move {
            assert_eq!(port, Some(9));
            let attempt = runs_cb.fetch_add(1, Ordering::SeqCst);
            let _ = gate_rx.wait_for(|&done| done).await;
            if attempt == 0 {
                return Err(std::io::Error::other("simulated update failure").into());
            }
            Ok(())
        })
    }));
    // An independent Host constructed with the same state directory cannot inherit this callback.
    let (configured, configured_dispatch) = spawn_target(config.with_remote_updater(Some(updater)));
    let unavailable = client
        .apply_remote_update(&valid_req, opts.clone())
        .await
        .unwrap_err();
    assert!(
        matches!(unavailable, RpcError::Status { ref domain_code, .. } if domain_code == codes::UPDATE_UNAVAILABLE)
    );
    dispatch.abort();
    let client = configured;

    let stale_gen = client
        .apply_remote_update(
            &ApplyRemoteUpdateRequest {
                target_generation: "stale-gen".to_owned(),
                ..valid_req.clone()
            },
            opts.clone(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        stale_gen,
        RpcError::Status { ref domain_code, .. } if domain_code == codes::LINK_CHANGED
    ));

    let started_1 = client
        .apply_remote_update(&valid_req, opts.clone())
        .await
        .unwrap();
    assert!(started_1.started);
    let started_2 = client
        .apply_remote_update(&valid_req, opts.clone())
        .await
        .unwrap();
    assert!(started_2.started);
    assert_eq!(tasks.len(), 1);
    tasks.close();
    gate_tx.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(2), tasks.wait())
        .await
        .unwrap();
    assert_eq!(runs.load(Ordering::SeqCst), 1);

    // A failed callback releases admission for a later request.
    let retry = client.apply_remote_update(&valid_req, opts).await.unwrap();
    assert!(retry.started);
    tokio::time::timeout(Duration::from_secs(2), tasks.wait())
        .await
        .unwrap();
    assert_eq!(runs.load(Ordering::SeqCst), 2);
    configured_dispatch.abort();
    mock_service.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn approval_gate_receives_injected_peer_identity_and_facts() {
    let state_dir = temp_state_dir("sigo-peer-approval");
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks).with_allow_remote_writes(true);
    let identity: Arc<dyn PeerIdentityPort> = Arc::new(FakeIdentity {
        linked: None,
        environment_id: "env-local".parse().unwrap(),
        public_key: None,
    });
    let pool = PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    let approval = Arc::new(RecordingApprovalGate {
        observed: Mutex::new(None),
    });
    let rpc = PeerEnvironmentRpc::new(
        config,
        pool.clone(),
        identity,
        Arc::<RecordingApprovalGate>::clone(&approval),
    );
    let fake_peer = PeerCredentials {
        uid: 501,
        pid: 4242,
        start_time_us: 2,
        is_local_owner: true,
        origin: PeerOrigin::UnixSocket,
    };
    let (client_session, server_session) = open_sessions();
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer::new().with_local_peer(fake_peer))
            .with_service(sigo_protocol::environment::v1::PeerEnvironmentServiceServer::new(rpc)),
    );
    let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
    let client = PeerEnvironmentServiceClient::new(RpcClient::new(client_session));
    let response = client
        .reply_remote_agent(
            &ReplyRemoteAgentRequest {
                target: Some(PeerEnvironmentTarget {
                    service_origin: "http://127.0.0.1:1".to_owned(),
                    environment_id: "env-remote".to_owned(),
                    generation: "gen-1".to_owned(),
                    bearer: "tok".to_owned(),
                }),
                request: Some(AgentRequest {
                    reference: Some(sigo_protocol::terminals::v1::TerminalRef {
                        environment_id: "env-remote".to_owned(),
                        core_id: "core-1".to_owned(),
                        terminal_id: "t1".to_owned(),
                    }),
                    created_at: 1,
                    turn: 1,
                    blocked_at: 2,
                }),
                input_kind: 2,
                input_value: "ok".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(response.error_code, "approval_test");
    let observed = approval.observed.lock().unwrap().clone();
    let (pid, facts) = observed.expect("approval gate must receive the injected peer identity");
    assert_eq!(pid, 4242);
    assert_eq!(facts.action, "Reply to agent");
    assert_eq!(facts.target, "env-remote / core-1 / t1");

    pool.close().await;
    dispatch.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn attach_stream_rejects_missing_target_with_error_reply() {
    let state_dir = temp_state_dir("sigo-peer-attach");
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks.clone());
    let identity: Arc<dyn PeerIdentityPort> = Arc::new(FakeIdentity {
        linked: None,
        environment_id: "env-local".parse().unwrap(),
        public_key: None,
    });
    let pool = PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    let rpc = PeerEnvironmentRpc::new(
        config,
        pool.clone(),
        identity,
        Arc::new(ImmediateApprovalGate),
    );
    let mut router = RpcRouter::new(TestAuthorizer::new());
    let attach_rpc = rpc.clone();
    router.register_raw_stream(
        METHOD_PEER_ENVIRONMENT_ATTACH,
        AuthPolicy::LocalOwner,
        move |stream, _caller, ctx| {
            let rpc = attach_rpc.clone();
            async move {
                rpc.handle_attach_stream(stream, PeerCredentials::non_owner(), ctx)
                    .await;
            }
        },
    );
    let router = Arc::new(router);
    let (client_session, server_session) = open_sessions();
    let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
    let header = OpenHeader {
        method: METHOD_PEER_ENVIRONMENT_ATTACH.to_owned(),
        deadline_ms: 0,
        trace_id: "attach-test".to_owned(),
    };
    let stream = client_session
        .open_stream(
            &StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(encode_open_header(&header)),
        )
        .unwrap();
    let init = sigo_protocol::environment::v1::RemoteTerminalAttachInit {
        target: None,
        environment_id: String::new(),
        core_id: String::new(),
        terminal_id: String::new(),
    };
    stream.send(init.encode_to_vec()).await.unwrap();
    let bytes = tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .unwrap()
        .unwrap()
        .expect("attach reply");
    let reply = sigo_protocol::environment::v1::RemoteTerminalAttachReply::decode(bytes.as_slice())
        .unwrap();
    assert_eq!(reply.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(reply.error_code, "failed");
    assert!(!reply.writable);

    pool.close().await;
    dispatch.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn pool_close_is_idempotent_and_following_prepare_fails_closed() {
    let state_dir = temp_state_dir("sigo-peer-pool-close");
    let tasks = TaskTracker::new();
    let config = Config::new(&state_dir, tasks);
    let identity: Arc<dyn PeerIdentityPort> = Arc::new(FakeIdentity {
        linked: None,
        environment_id: "env-local".parse().unwrap(),
        public_key: None,
    });
    let pool = PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    pool.close().await;
    pool.close().await;

    let rpc = PeerEnvironmentRpc::new(config, pool, identity, Arc::new(ImmediateApprovalGate));
    let (client_session, server_session) = open_sessions();
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer::new())
            .with_service(sigo_protocol::environment::v1::PeerEnvironmentServiceServer::new(rpc)),
    );
    let dispatch = router.spawn_dispatch(server_session, Arc::new(TestCaller));
    let client = PeerEnvironmentServiceClient::new(RpcClient::new(client_session));
    let response = client
        .connect_peer_environment(
            &ConnectPeerEnvironmentRequest {
                target: Some(PeerEnvironmentTarget {
                    service_origin: "http://127.0.0.1:1".to_owned(),
                    environment_id: "env-remote".to_owned(),
                    generation: "gen-1".to_owned(),
                    bearer: "tok".to_owned(),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(response.outcome, PeerEnvironmentOutcome::Error as i32);
    assert_eq!(response.error_code, "failed");

    dispatch.abort();
    let _ = fs::remove_dir_all(&state_dir);
}

#[test]
fn peer_environment_error_maps_to_domain_error() {
    use sigo_types::error::IntoDomainError;

    let err = sigo_peer_environment::PeerEnvironmentError::InvalidTarget;
    let domain = err.into_domain_error();
    assert_eq!(domain.code, codes::INVALID_REQUEST);
}

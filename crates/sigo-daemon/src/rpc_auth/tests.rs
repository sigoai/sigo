//! Every policy against every caller kind, over the code path of each transport.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message as _;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner as _};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{bot_snapshots_service, bots_service, live_preview_service};
use sigo_protocol::connectors::v1::connectors_service;
use sigo_protocol::environment::v1::{
    PeerEnvironmentOutcome, RemoteTerminalAttachInit, RemoteTerminalAttachReply,
};
use sigo_protocol::model_access::v1::model_access_service;
use sigo_protocol::routines::v1::routines_service;
use sigo_protocol::runtime::v1::{
    BotEventsRequest, BotEventsResponse, DrainRequest, DrainResponse, FlushSnapshotsRequest,
    FlushSnapshotsResponse, IdleCheckRequest, IdleCheckResponse, PrepareLivePreviewRequest,
    PrepareLivePreviewResponse, RelaySyncRequest, RelaySyncResponse, RuntimeInternalService,
    RuntimeInternalServiceServer, WakeRequest, WakeResponse, WatchRuntimeStateRequest,
    WatchRuntimeStateResponse, WebhookDeliverRequest, WebhookDeliverResponse,
    runtime_internal_service,
};
use sigo_protocol::skills::v1::skills_service;
use sigo_protocol::{
    METHOD_PEER_ENVIRONMENT_ATTACH, METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
    METHOD_TERMINAL_RECORDS,
};
use sigo_records::records::{
    ChannelEndReason, DownstreamRecord, RecordDecoder, TERMINAL_RECORDS_VERSION,
};
use sigo_rpc::{
    OpenHeader, ResponseFrame, ResponseSink, RpcAuthorizer as _, RpcCall, RpcCallOptions,
    RpcCapability, RpcClient, RpcError, RpcHandlerFuture, ServiceDispatcher, StatusCode, Trailer,
    decode_response_frame, encode_open_header,
};
use sigo_service_client::relay::RELAY_V2_MAX_FRAME;
use sigo_service_client::signing::EnvironmentSigner;
use tokio::sync::watch;
use uuid::Uuid;

use super::DaemonAuthorizer;
use crate::access_ports::daemon_access;
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_responder::{
    LOCAL_CHANNEL_FRAME_BYTES, accept_relay_channel, identify_channel_device,
    load_or_rotate_channel_keys,
};
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::serve_authenticated_mux_session;
use sigo_access::{RelayDeviceContext, SessionCaller};
use sigo_host_core::{EnvironmentStore, ensure_private_socket_dir};
use sigo_types::id::DeviceId;

fn make_rpc_wiring(
    state_dir: &std::path::Path,
    env_id: &str,
) -> Arc<crate::rpc_router::DaemonWiring> {
    use sigo_host_core::SupervisionRegistry;

    let core_config = crate::core_probe::CoreConfig {
        source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
        sockets: vec![],
    };
    let streams = crate::streams::TerminalStreamManager::new(state_dir.to_path_buf(), core_config);
    let access = daemon_access(state_dir);
    let inbox_stack = crate::inbox_wiring::wire_inbox_default(
        env_id.to_owned(),
        state_dir,
        &streams,
        SupervisionRegistry::new(),
        sigo_inbox::DEFAULT_SNOOZE_MS,
        access.clone(),
        watch::channel(false).1,
        tokio_util::task::TaskTracker::new(),
    );
    let agents = inbox_stack.agents;
    let inbox = inbox_stack.inbox;
    let notifications = inbox_stack.notifications;
    let operation_approvals = inbox_stack.operation_approvals;
    let wb_config = crate::workbench_wiring::workbench_config(
        state_dir,
        &streams,
        &agents,
        tokio_util::task::TaskTracker::new(),
        false,
    );
    let (layout, terminal_directory, worktree) =
        crate::workbench_wiring::build_managers(wb_config, &streams);
    let files = crate::files_wiring::new_files_manager(
        &streams,
        &agents,
        env_id,
        tokio_util::task::TaskTracker::new(),
    );
    Arc::new(crate::rpc_router::DaemonWiring {
        state_dir: state_dir.to_path_buf(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        pid: 1,
        started_at_ms: 1000,
        protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
        features: vec!["access".to_owned()],
        workbench_origin: "http://127.0.0.1:1".to_owned(),
        relay_state: crate::relay_link::RelayState::new(),
        supervision: SupervisionRegistry::new(),
        access,
        files,
        streams,
        agents,
        inbox,
        operation_approvals,
        notifications,
        layout,
        terminal_directory,
        worktree,
        workspace_replica: crate::new_workspace_replica_manager(state_dir, None),
        runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
            crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                state_dir.to_path_buf(),
                env_id.to_owned(),
            ),
            SupervisionRegistry::new(),
        ),
        restart_tx: None,
        allow_remote_writes: false,
        claude_home: sigo_conversations::resolve_claude_home(),
        explainer_outbox: Arc::new(std::sync::OnceLock::new()),
        follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
    })
}

const POLICIES: [&str; 7] = [
    "Public",
    "LocalOwner",
    "RelayDevice",
    "TrustedRelay",
    "Workbench",
    "InternalRuntime",
    "WorkbenchRemoteWrite",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Caller {
    UnixOwner,
    UnixForeignUser,
    TrustedDevice,
    UntrustedDevice,
}

const CALLERS: [Caller; 4] = [
    Caller::UnixOwner,
    Caller::UnixForeignUser,
    Caller::TrustedDevice,
    Caller::UntrustedDevice,
];

/// Domain code of the rejection that ADR-0081 section 4 requires, or `None` for an allowed call.
fn expected(policy: &str, caller: Caller, remote_writes: bool) -> Option<&'static str> {
    use Caller::{TrustedDevice, UnixForeignUser, UntrustedDevice};
    let is_device = matches!(caller, TrustedDevice | UntrustedDevice);
    match policy {
        "Public" => None,
        "LocalOwner" => (is_device || caller == UnixForeignUser).then_some("owner_only"),
        "RelayDevice" => (!is_device).then_some("device_only"),
        "TrustedRelay" => match caller {
            TrustedDevice => None,
            UntrustedDevice => Some("session_required"),
            _ => Some("device_only"),
        },
        "Workbench" | "WorkbenchRemoteWrite" => match caller {
            UntrustedDevice => Some("session_required"),
            UnixForeignUser => Some("owner_only"),
            TrustedDevice if policy == "WorkbenchRemoteWrite" && !remote_writes => {
                Some("remote_write_disabled")
            }
            _ => None,
        },
        _ => Some("permission_denied"),
    }
}

type Capabilities = Arc<Mutex<Vec<Box<dyn RpcCapability>>>>;

/// Service with one method for each policy plus streaming shapes for revocation tests.
struct Probe {
    passed: Capabilities,
    live_streams: Arc<AtomicUsize>,
}

struct LiveStreamGuard(Arc<AtomicUsize>);

impl LiveStreamGuard {
    fn enter(counter: &Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::AcqRel);
        Self(Arc::clone(counter))
    }
}

impl Drop for LiveStreamGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

impl ServiceDispatcher<DaemonAuthorizer> for Probe {
    fn service_name(&self) -> &'static str {
        "/sigo.probe.v1.ProbeService"
    }

    fn dispatch(
        &self,
        method: &str,
        auth: &DaemonAuthorizer,
        caller: &SessionCaller,
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        let context = call.context;
        let requests = call.requests;
        let responses = call.responses;
        match method {
            "ServerStream" => {
                let _cap = auth.authorize_workbench(caller, context.clone())?;
                let live = Arc::clone(&self.live_streams);
                return Ok(Some(Box::pin(async move {
                    let _guard = LiveStreamGuard::enter(&live);
                    let _ = requests.recv_bytes().await;
                    let mut seq: u8 = 0;
                    loop {
                        seq = seq.wrapping_add(1);
                        if responses.send_bytes(&[seq]).await.is_err() {
                            return Ok(());
                        }
                        tokio::select! {
                            () = context.cancelled() => return Ok(()),
                            () = tokio::time::sleep(Duration::from_millis(20)) => {}
                        }
                    }
                })));
            }
            "ClientStream" => {
                let _cap = auth.authorize_workbench(caller, context)?;
                let live = Arc::clone(&self.live_streams);
                return Ok(Some(Box::pin(async move {
                    let _guard = LiveStreamGuard::enter(&live);
                    let mut count: u8 = 0;
                    loop {
                        match requests.recv_bytes().await {
                            Ok(Some(_)) => count = count.wrapping_add(1),
                            Ok(None) => {
                                let _ = responses.send_bytes(&[count]).await;
                                return Ok(());
                            }
                            Err(err) => {
                                return match err {
                                    RpcError::Status {
                                        status,
                                        domain_code,
                                        message,
                                        details,
                                    } => Err(Trailer {
                                        status,
                                        domain_code,
                                        message,
                                        details,
                                    }),
                                    _ => Ok(()),
                                };
                            }
                        }
                    }
                })));
            }
            "BidiStream" => {
                let _cap = auth.authorize_workbench(caller, context)?;
                let live = Arc::clone(&self.live_streams);
                return Ok(Some(Box::pin(async move {
                    let _guard = LiveStreamGuard::enter(&live);
                    loop {
                        match requests.recv_bytes().await {
                            Ok(Some(bytes)) => {
                                if responses.send_bytes(&bytes).await.is_err() {
                                    return Ok(());
                                }
                            }
                            Ok(None) => return Ok(()),
                            Err(err) => {
                                return match err {
                                    RpcError::Status {
                                        status,
                                        domain_code,
                                        message,
                                        details,
                                    } => Err(Trailer {
                                        status,
                                        domain_code,
                                        message,
                                        details,
                                    }),
                                    _ => Ok(()),
                                };
                            }
                        }
                    }
                })));
            }
            _ => {}
        }
        let capability: Box<dyn RpcCapability> = match method {
            "Public" => Box::new(auth.authorize_public(caller, context)?),
            "LocalOwner" => Box::new(auth.authorize_local_owner(caller, context)?),
            "RelayDevice" => Box::new(auth.authorize_relay_device(caller, context)?),
            "TrustedRelay" => Box::new(auth.authorize_trusted_relay(caller, context)?),
            "Workbench" => Box::new(auth.authorize_workbench(caller, context)?),
            "InternalRuntime" => Box::new(auth.authorize_runtime_internal(caller, context)?),
            "WorkbenchRemoteWrite" => {
                let capability = auth.authorize_workbench(caller, context)?;
                auth.authorize_remote_write(caller)?;
                Box::new(capability)
            }
            _ => return Ok(None),
        };
        self.passed.lock().unwrap().push(capability);
        Ok(Some(Box::pin(async { Ok(()) })))
    }
}

struct Daemon {
    router: Arc<DaemonRouter>,
    passed: Capabilities,
    live_streams: Arc<AtomicUsize>,
    state_dir: PathBuf,
    environment_id: String,
    identity: Arc<EnvironmentSigner>,
    stop: watch::Sender<bool>,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        let _ = std::fs::remove_dir_all(&self.state_dir);
    }
}

impl Daemon {
    fn start(allow_remote_writes: bool) -> Self {
        Self::start_with(|wiring| wiring.allow_remote_writes = allow_remote_writes)
    }

    fn start_with(change: impl FnOnce(&mut crate::rpc_router::DaemonWiring)) -> Self {
        let state_dir = PathBuf::from("/tmp").join(format!("sigo-rpc-auth-{}", Uuid::new_v4()));
        ensure_private_socket_dir(&state_dir).unwrap();
        let environment_id = Uuid::new_v4().to_string();
        let mut state = make_rpc_wiring(&state_dir, &environment_id);
        change(Arc::get_mut(&mut state).unwrap());
        let passed = Capabilities::default();
        let live_streams = Arc::new(AtomicUsize::new(0));
        let probe = Probe {
            passed: Arc::clone(&passed),
            live_streams: Arc::clone(&live_streams),
        };
        Self {
            router: DaemonRouter::new_with(&state, probe),
            passed,
            live_streams,
            state_dir,
            environment_id,
            identity: Arc::new(EnvironmentSigner::generate().unwrap()),
            stop: watch::channel(false).0,
        }
    }

    async fn connect(&self, caller: Caller) -> (RpcClient, MuxSession) {
        match caller {
            Caller::TrustedDevice | Caller::UntrustedDevice => {
                let (rpc, session, _) = self
                    .connect_device_session(caller == Caller::TrustedDevice)
                    .await;
                (rpc, session)
            }
            _ => self.connect_local_session(caller),
        }
    }

    fn connect_local_session(&self, caller: Caller) -> (RpcClient, MuxSession) {
        let (client, server) = memory_carrier_pair(LOCAL_CHANNEL_FRAME_BYTES);
        let options = SessionOptions::default;
        let server = MuxSession::open_local(server, SessionRole::Responder, options());
        let router = Arc::clone(&self.router);
        let mut stop = self.stop.subscribe();
        let peer = PeerCredentials {
            uid: 501,
            pid: 1,
            start_time_us: 1,
            is_local_owner: caller == Caller::UnixOwner,
            origin: PeerOrigin::UnixSocket,
        };
        tokio::spawn(async move {
            serve_authenticated_mux_session(server, router, peer, &mut stop).await;
        });
        let session = MuxSession::open_local(client, SessionRole::Initiator, options());
        (RpcClient::new(session.clone()), session)
    }

    /// Opens a Noise NK Relay channel and returns its client, mux session, and device ID.
    async fn connect_device_session(&self, trusted: bool) -> (RpcClient, MuxSession, DeviceId) {
        let signer = AwsLcDeviceSigner::generate().unwrap();
        let device_id: DeviceId = identify_channel_device(&signer.public_key())
            .parse()
            .unwrap();
        let access = &self.router.host().access;
        if trusted {
            crate::test_support::trust_device(&self.state_dir, access, &device_id);
        }
        let keys =
            load_or_rotate_channel_keys(&self.state_dir, &self.environment_id, &self.identity)
                .unwrap();
        let (client, server) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        tokio::spawn(accept_relay_channel(
            server,
            Arc::clone(&self.router),
            self.environment_id.clone(),
            Arc::clone(&self.identity),
            self.stop.subscribe(),
        ));
        let mut config = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: self.environment_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            signer,
        );
        config.request_certificate_refresh = true;
        let session = MuxSession::open_initiator(client, config, SessionOptions::default())
            .await
            .unwrap();
        let status: &[u8] = if trusted {
            br#"{"status":"trusted"}"#
        } else {
            br#"{"status":"untrusted"}"#
        };
        assert_eq!(session.reply(), status);
        (RpcClient::new(session.clone()), session, device_id)
    }

    async fn connect_device(&self, trusted: bool) -> (RpcClient, DeviceId) {
        let (rpc, _session, device_id) = self.connect_device_session(trusted).await;
        (rpc, device_id)
    }
}

/// Calls a method without ever sending a request, and returns the status and domain code.
async fn call(client: &RpcClient, path: &str) -> (StatusCode, String) {
    let mut call = client.open_call(path, RpcCallOptions::default()).unwrap();
    let outcome = tokio::time::timeout(Duration::from_secs(10), call.recv_response_bytes())
        .await
        .expect("the outcome must not depend on the request");
    match outcome {
        Ok(None) => (StatusCode::Ok, String::new()),
        Err(RpcError::Status {
            status,
            domain_code,
            ..
        }) => (StatusCode::try_from(status).unwrap(), domain_code),
        other => panic!("{path}: unexpected outcome {other:?}"),
    }
}

fn status_of(domain_code: &str) -> StatusCode {
    match domain_code {
        "session_required" => StatusCode::Unauthenticated,
        _ => StatusCode::PermissionDenied,
    }
}

#[tokio::test]
async fn every_policy_accepts_and_rejects_the_right_callers_on_every_transport() {
    for remote_writes in [false, true] {
        let daemon = Daemon::start(remote_writes);
        for caller in CALLERS {
            let (client, _session) = daemon.connect(caller).await;
            for policy in POLICIES {
                let outcome = call(&client, &format!("/sigo.probe.v1.ProbeService/{policy}")).await;
                let expected = match expected(policy, caller, remote_writes) {
                    Some(code) => (status_of(code), code.to_owned()),
                    None => (StatusCode::Ok, String::new()),
                };
                assert_eq!(
                    outcome, expected,
                    "{policy} for {caller:?}, remote writes {remote_writes}"
                );
            }
        }
    }
}

#[tokio::test]
async fn a_revoked_device_loses_the_capabilities_of_its_open_calls() {
    let daemon = Daemon::start(true);
    let (client, device_id) = daemon.connect_device(true).await;
    for policy in ["TrustedRelay", "Workbench"] {
        let path = format!("/sigo.probe.v1.ProbeService/{policy}");
        assert_eq!(call(&client, &path).await.0, StatusCode::Ok);
    }
    let capabilities = std::mem::take(&mut *daemon.passed.lock().unwrap());
    assert_eq!(capabilities.len(), 2);
    for capability in &capabilities {
        capability.revalidate().unwrap();
    }

    let access = &daemon.router.host().access;
    assert!(access.revoke_known_device(&device_id).unwrap());

    for capability in &capabilities {
        let rejection = capability.revalidate().unwrap_err();
        assert_eq!(rejection.status_code(), StatusCode::Unauthenticated);
        assert_eq!(rejection.domain_code, "session_required");
    }
}

#[tokio::test]
async fn environment_and_workspace_replica_reject_non_owners_before_reading_request() {
    use sigo_protocol::environment::v1::environment_service;
    use sigo_protocol::workspaces::v1::workspace_replica_service;

    let daemon = Daemon::start(true);
    let paths = [
        environment_service::methods::WATCH_ACTIVITY,
        environment_service::methods::PREPARE_RESTART,
        environment_service::methods::MUTATE_ENVIRONMENT,
        environment_service::methods::REFRESH_LINK,
        workspace_replica_service::methods::CATALOG,
        workspace_replica_service::methods::SELECT_WORKSPACE,
        workspace_replica_service::methods::LIST_TASKS,
        workspace_replica_service::methods::GET_TASK,
        workspace_replica_service::methods::LIST_DOCUMENTS,
        workspace_replica_service::methods::GET_DOCUMENT,
        workspace_replica_service::methods::LIST_PROJECTS,
        workspace_replica_service::methods::GET_PROJECT,
        workspace_replica_service::methods::MUTATE,
        workspace_replica_service::methods::FORGET,
    ];
    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for path in paths {
            let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
                .await
                .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
            assert_eq!(
                outcome,
                (StatusCode::PermissionDenied, "owner_only".to_owned()),
                "{path} for {caller:?}"
            );
        }
    }
}

#[tokio::test]
async fn migrated_core_stream_workbench_terminal_and_agent_services_reject_before_request() {
    use sigo_protocol::environment::v1::{
        core_management_service::methods as core_m, environment_stream_service::methods as stream_m,
    };
    use sigo_protocol::terminals::v1::{
        agent_service::methods as agent_m, terminal_service::methods as term_m,
        workbench_service::methods as wb_m,
    };

    let daemon = Daemon::start(true);
    let cases: &[(&str, &str)] = &[
        (core_m::GET_LOCAL_ENVIRONMENT, "LocalOwner"),
        (core_m::GET_ACCOUNT_LINK_STATUS, "LocalOwner"),
        (core_m::LINK_ACCOUNT, "LocalOwner"),
        (core_m::GET_CORE_STATE, "LocalOwner"),
        (core_m::SELECT_CORE, "LocalOwner"),
        (core_m::GET_CORE_LOG, "LocalOwner"),
        (core_m::REPORT_CORE_POWER, "LocalOwner"),
        (core_m::GET_HOST_DAEMON_STATUS, "LocalOwner"),
        (stream_m::STREAM_ENVIRONMENT, "Workbench"),
        (wb_m::GET_CATALOG, "Workbench"),
        (wb_m::READ_SCREEN, "Workbench"),
        (term_m::SEND_INPUT, "LocalOwner"),
        (term_m::EXEC_PROGRAM, "LocalOwner"),
        (agent_m::LIST_AGENTS, "LocalOwner"),
        (agent_m::WAIT_AGENT, "LocalOwner"),
        (agent_m::REPLY_AGENT, "LocalOwner"),
        (agent_m::STOP_AGENT, "LocalOwner"),
    ];

    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for &(path, policy) in cases {
            let Some(code) = expected(policy, caller, true) else {
                continue;
            };
            let outcome = call(&client, path).await;
            assert_eq!(
                outcome,
                (status_of(code), code.to_owned()),
                "{path} for {caller:?}"
            );
        }
    }
}

struct StubRuntimeInternal;

/// `RuntimeInternalCtx` has no values, so no request reaches these handlers.
fn no_runtime_caller<T>(caller: &super::RuntimeInternalCtx) -> T {
    match *caller {}
}

impl RuntimeInternalService<DaemonAuthorizer> for StubRuntimeInternal {
    fn wake(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: WakeRequest,
    ) -> impl Future<Output = Result<WakeResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn idle_check(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: IdleCheckRequest,
    ) -> impl Future<Output = Result<IdleCheckResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn drain(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: DrainRequest,
    ) -> impl Future<Output = Result<DrainResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn webhook_deliver(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: WebhookDeliverRequest,
    ) -> impl Future<Output = Result<WebhookDeliverResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn relay_sync(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: RelaySyncRequest,
    ) -> impl Future<Output = Result<RelaySyncResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn prepare_live_preview(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: PrepareLivePreviewRequest,
    ) -> impl Future<Output = Result<PrepareLivePreviewResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn flush_snapshots(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: FlushSnapshotsRequest,
    ) -> impl Future<Output = Result<FlushSnapshotsResponse, Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn bot_events(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: BotEventsRequest,
        _responses: ResponseSink<BotEventsResponse>,
    ) -> impl Future<Output = Result<(), Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }

    fn watch_runtime_state(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: WatchRuntimeStateRequest,
        _responses: ResponseSink<WatchRuntimeStateResponse>,
    ) -> impl Future<Output = Result<(), Trailer>> + Send {
        std::future::ready(no_runtime_caller(&caller))
    }
}

#[tokio::test]
async fn migrated_notifications_and_inbox_services_reject_before_request() {
    use sigo_protocol::notifications::v1::notifications_service::methods as notif_m;
    use sigo_protocol::terminals::v1::inbox_service::methods as inbox_m;

    let daemon = Daemon::start(true);
    let cases: &[(&str, &str)] = &[
        (notif_m::REGISTER_PUSH, "TrustedRelay"),
        (notif_m::OPEN_INBOX_FROM_PUSH, "Workbench"),
        (notif_m::REPORT_HANDOFF_FOCUS, "LocalOwner"),
        (notif_m::REPORT_HANDOFF_PRESENCE, "LocalOwner"),
        (inbox_m::GET_INBOX, "Workbench"),
        (inbox_m::STREAM_INBOX, "Workbench"),
        (inbox_m::MARK_INBOX, "Workbench"),
        (inbox_m::PREVIEW_INBOX, "Workbench"),
        (inbox_m::REPLY_INBOX, "Workbench"),
        (inbox_m::STREAM_INBOX_DISPLAY, "Workbench"),
        (inbox_m::DECIDE_OPERATION_APPROVAL, "Workbench"),
    ];

    for caller in CALLERS {
        let (client, _session) = daemon.connect(caller).await;
        for &(path, policy) in cases {
            let Some(code) = expected(policy, caller, true) else {
                continue;
            };
            let outcome = call(&client, path).await;
            assert_eq!(
                outcome,
                (status_of(code), code.to_owned()),
                "{path} for {caller:?}"
            );
        }
    }
}

#[tokio::test]
async fn chat_and_caller_context_enforce_their_policies_before_the_request() {
    use sigo_protocol::chat::v1::chat_service::methods as chat_m;
    use sigo_protocol::conversations::v1::conversations_service::methods as conversations_m;

    let daemon = Daemon::start(true);
    let cases = [
        (chat_m::WATCH, "Workbench"),
        (chat_m::READ_OLDER, "Workbench"),
        (chat_m::READ_DETAIL, "Workbench"),
        (chat_m::READ_COMMANDS, "Workbench"),
        (chat_m::READ_CHOICES, "Workbench"),
        (chat_m::SEND, "Workbench"),
        (chat_m::PUT_IMAGE, "Workbench"),
        (chat_m::ANSWER, "Workbench"),
        (chat_m::PRESS, "Workbench"),
        (chat_m::STOP, "Workbench"),
        (chat_m::SET, "Workbench"),
        (conversations_m::GET_CALLER_CONTEXT, "LocalOwner"),
    ];
    for caller in CALLERS {
        let (client, _session) = daemon.connect(caller).await;
        for (path, policy) in cases {
            let Some(code) = expected(policy, caller, true) else {
                continue;
            };
            let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
                .await
                .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
            assert_eq!(
                outcome,
                (status_of(code), code.to_owned()),
                "{path} for {caller:?}"
            );
        }
    }
}

#[tokio::test]
async fn files_service_rejects_unauthorized_callers_before_reading_request() {
    use sigo_protocol::files::v1::{FilesHelloRequest, FilesServiceClient, files_service};

    let daemon = Daemon::start(true);
    let paths = [
        files_service::methods::FILES_HELLO,
        files_service::methods::OPEN_ROOT,
        files_service::methods::OPEN_ROOT_FOR_FILE,
        files_service::methods::OPEN_ROOT_FOR_SPACE,
        files_service::methods::RESOLVE_TERMINAL_PATH,
        files_service::methods::LIST_DIR,
        files_service::methods::READ_FILE,
        files_service::methods::CANCEL_OPERATION,
        files_service::methods::WATCH,
        files_service::methods::WATCH_CHANGES,
        files_service::methods::READ_DIFF,
        files_service::methods::SET_VISIBILITY,
        files_service::methods::SET_OPEN_FILES,
        files_service::methods::SEARCH,
    ];
    for (caller, expected_outcome) in [
        (
            Caller::UnixForeignUser,
            (StatusCode::PermissionDenied, "owner_only"),
        ),
        (
            Caller::UntrustedDevice,
            (StatusCode::Unauthenticated, "session_required"),
        ),
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for path in paths {
            let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
                .await
                .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
            assert_eq!(
                outcome,
                (expected_outcome.0, expected_outcome.1.to_owned()),
                "{path} for {caller:?}"
            );
        }
    }

    let (owner_client, _session) = daemon.connect(Caller::UnixOwner).await;
    let owner = FilesServiceClient::new(owner_client);
    let hello = owner
        .files_hello(&FilesHelloRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(hello.version > 0);
}

#[tokio::test]
async fn remote_computer_services_enforce_auth_and_remote_write_before_reading_request() {
    use sigo_protocol::environment::v1::{
        peer_environment_service, peer_environment_target_service,
    };

    let initiator_paths = [
        peer_environment_service::methods::CONNECT_PEER_ENVIRONMENT,
        peer_environment_service::methods::LIST_REMOTE_DEVICES,
        peer_environment_service::methods::CALL_REMOTE_WORKBENCH,
        peer_environment_service::methods::LIST_REMOTE_AGENTS,
        peer_environment_service::methods::WAIT_REMOTE_AGENT,
        peer_environment_service::methods::REPLY_REMOTE_AGENT,
        peer_environment_service::methods::STOP_REMOTE_AGENT,
        peer_environment_service::methods::SEND_REMOTE_TERMINAL_INPUT,
        peer_environment_service::methods::EXEC_REMOTE_TERMINAL_PROGRAM,
        peer_environment_service::methods::UPDATE_PEER_ENVIRONMENT,
    ];
    let target_read_paths = [
        peer_environment_target_service::methods::GET_REMOTE_STATUS,
        peer_environment_target_service::methods::GET_REMOTE_WORKBENCH_CATALOG,
        peer_environment_target_service::methods::READ_REMOTE_WORKBENCH_SCREEN,
        peer_environment_target_service::methods::LIST_TARGET_AGENTS,
        peer_environment_target_service::methods::WAIT_TARGET_AGENT,
    ];
    let target_write_paths = [
        peer_environment_target_service::methods::REPLY_TARGET_AGENT,
        peer_environment_target_service::methods::STOP_TARGET_AGENT,
        peer_environment_target_service::methods::SEND_TARGET_TERMINAL_INPUT,
        peer_environment_target_service::methods::EXEC_TARGET_TERMINAL_PROGRAM,
        peer_environment_target_service::methods::APPLY_REMOTE_UPDATE,
    ];

    let daemon = Daemon::start(false);
    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for path in initiator_paths {
            let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
                .await
                .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
            assert_eq!(
                outcome,
                (StatusCode::PermissionDenied, "owner_only".to_owned()),
                "{path} for {caller:?}"
            );
        }
    }

    for caller in [Caller::UnixOwner, Caller::UnixForeignUser] {
        let (client, _session) = daemon.connect(caller).await;
        for path in target_read_paths.into_iter().chain(target_write_paths) {
            let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
                .await
                .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
            assert_eq!(
                outcome,
                (StatusCode::PermissionDenied, "device_only".to_owned()),
                "{path} for {caller:?}"
            );
        }
    }

    let (untrusted, _untrusted_session) = daemon.connect(Caller::UntrustedDevice).await;
    for path in target_read_paths.into_iter().chain(target_write_paths) {
        let outcome = tokio::time::timeout(Duration::from_secs(2), call(&untrusted, path))
            .await
            .unwrap_or_else(|_| panic!("{path} for UntrustedDevice waited for request body"));
        assert_eq!(
            outcome,
            (StatusCode::Unauthenticated, "session_required".to_owned()),
            "{path} for UntrustedDevice"
        );
    }

    // With allow_remote_writes = false, trusted Relay callers are rejected upfront on write methods.
    let (trusted, _trusted_session) = daemon.connect(Caller::TrustedDevice).await;
    for path in target_write_paths {
        let outcome = tokio::time::timeout(Duration::from_secs(2), call(&trusted, path))
            .await
            .unwrap_or_else(|_| panic!("{path} for TrustedDevice waited for request body"));
        assert_eq!(
            outcome,
            (
                StatusCode::PermissionDenied,
                "remote_write_disabled".to_owned(),
            ),
            "{path} for TrustedDevice"
        );
    }
}

#[tokio::test]
async fn runtime_internal_service_is_never_mounted_and_unconditionally_rejected_externally() {
    let internal_methods = [
        runtime_internal_service::methods::WAKE,
        runtime_internal_service::methods::IDLE_CHECK,
        runtime_internal_service::methods::DRAIN,
        runtime_internal_service::methods::WEBHOOK_DELIVER,
        runtime_internal_service::methods::RELAY_SYNC,
        runtime_internal_service::methods::PREPARE_LIVE_PREVIEW,
        runtime_internal_service::methods::FLUSH_SNAPSHOTS,
        runtime_internal_service::methods::BOT_EVENTS,
    ];

    // 1. Default production DaemonRouter never mounts RuntimeInternalService and never boots Runtime.
    let daemon = Daemon::start(true);
    for caller in CALLERS {
        let (client, _session) = daemon.connect(caller).await;
        for path in internal_methods {
            assert_eq!(
                call(&client, path).await,
                (StatusCode::Unimplemented, String::new()),
                "production DaemonRouter must not mount {path} for {caller:?}"
            );
        }
    }
    assert_eq!(daemon.router.host().runtime.active_pid(), None);

    // 2. Even if mounted explicitly, DaemonAuthorizer unconditionally rejects every caller.
    let state_dir = PathBuf::from("/tmp").join(format!("sigo-rpc-internal-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&state_dir).unwrap();
    let environment_id = Uuid::new_v4().to_string();
    let state = make_rpc_wiring(&state_dir, &environment_id);
    let mounted = Daemon {
        router: DaemonRouter::new_with(
            &state,
            RuntimeInternalServiceServer::new(StubRuntimeInternal),
        ),
        passed: Capabilities::default(),
        live_streams: Arc::new(AtomicUsize::new(0)),
        state_dir,
        environment_id,
        identity: Arc::new(EnvironmentSigner::generate().unwrap()),
        stop: watch::channel(false).0,
    };
    for caller in CALLERS {
        let (client, _session) = mounted.connect(caller).await;
        for path in internal_methods {
            assert_eq!(
                call(&client, path).await,
                (StatusCode::PermissionDenied, "permission_denied".to_owned()),
                "DaemonAuthorizer must reject {path} for {caller:?}"
            );
        }
    }
}

fn open_raw_stream(session: &MuxSession, method: &str) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: method.to_owned(),
        deadline_ms: 0,
        trace_id: "raw-auth-test".to_owned(),
    });
    session
        .open_stream(
            &StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
        .unwrap()
}

async fn read_raw_rejection(stream: &MuxStream) -> (StatusCode, String) {
    let raw = tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .expect("raw auth rejection must not wait for request")
        .unwrap()
        .expect("rejection trailer frame");
    match decode_response_frame(&raw).unwrap() {
        ResponseFrame::Trailer(trailer) => (trailer.status_code(), trailer.domain_code),
        other @ ResponseFrame::Message(_) => {
            panic!("expected rejection trailer frame, got {other:?}")
        }
    }
}

async fn read_records_hello(stream: &MuxStream) -> RecordDecoder<DownstreamRecord> {
    let mut decoder = RecordDecoder::downstream();
    let raw = tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .expect("timed out waiting for rev-7 hello")
        .unwrap()
        .expect("hello frame");
    let records = decoder.push(&raw).expect("valid rev-7 hello record");
    assert!(
        records.iter().any(|r| matches!(
            r,
            DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                ..
            }
        )),
        "expected rev-7 hello, got {records:?}"
    );
    decoder
}

#[tokio::test]
async fn raw_binary_streams_enforce_the_same_declarative_policies_and_error_codes() {
    const RAW_STREAMS: [(&str, &str); 3] = [
        (METHOD_TERMINAL_RECORDS, "Workbench"),
        (METHOD_PEER_ENVIRONMENT_ATTACH, "LocalOwner"),
        (
            METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS,
            "TrustedRelay",
        ),
    ];

    let daemon = Daemon::start(true);
    for caller in CALLERS {
        let (_rpc, session) = daemon.connect(caller).await;
        for (path, policy) in RAW_STREAMS {
            let stream = open_raw_stream(&session, path);
            if let Some(code) = expected(policy, caller, true) {
                let actual = read_raw_rejection(&stream).await;
                assert_eq!(
                    actual,
                    (status_of(code), code.to_owned()),
                    "{path} ({policy}) for {caller:?}"
                );
                stream.close();
                continue;
            }
            if path == METHOD_PEER_ENVIRONMENT_ATTACH {
                // Authorized Local owner enters handle_remote_attach_stream handshake.
                let init = RemoteTerminalAttachInit {
                    target: None,
                    environment_id: String::new(),
                    core_id: String::new(),
                    terminal_id: String::new(),
                };
                stream.send(init.encode_to_vec()).await.unwrap();
                let reply_bytes = tokio::time::timeout(Duration::from_secs(5), stream.recv())
                    .await
                    .unwrap()
                    .unwrap()
                    .expect("attach reply");
                let reply = RemoteTerminalAttachReply::decode(reply_bytes.as_slice()).unwrap();
                assert_eq!(reply.outcome, PeerEnvironmentOutcome::Error as i32);
                assert_eq!(reply.error_code, "failed");
                stream.close();
            } else {
                // Authorized caller receives raw binary rev-7 Hello (no RPC trailer framing).
                let _decoder = read_records_hello(&stream).await;
                stream.reset();
            }
        }
    }
}

#[tokio::test]
async fn revoking_a_device_cancels_all_its_active_streams_without_affecting_other_callers() {
    async fn open_active_streams(
        rpc: &RpcClient,
        session: &MuxSession,
        include_target: bool,
    ) -> ActiveStreams {
        let mut server_stream = rpc
            .server_stream_bytes(
                "/sigo.probe.v1.ProbeService/ServerStream",
                Vec::new(),
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(server_stream.recv_response_bytes().await.unwrap().is_some());

        let client_stream = rpc
            .open_call(
                "/sigo.probe.v1.ProbeService/ClientStream",
                RpcCallOptions::default(),
            )
            .unwrap();
        client_stream.send_request_bytes(vec![1]).await.unwrap();

        let mut bidi_stream = rpc
            .open_call(
                "/sigo.probe.v1.ProbeService/BidiStream",
                RpcCallOptions::default(),
            )
            .unwrap();
        bidi_stream
            .send_request_bytes(b"ping".to_vec())
            .await
            .unwrap();
        assert_eq!(
            bidi_stream.recv_response_bytes().await.unwrap().as_deref(),
            Some(b"ping".as_slice())
        );

        let raw_records = open_raw_stream(session, METHOD_TERMINAL_RECORDS);
        let _ = read_records_hello(&raw_records).await;

        let raw_target_records = if include_target {
            let s = open_raw_stream(session, METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS);
            let _ = read_records_hello(&s).await;
            Some(s)
        } else {
            None
        };

        ActiveStreams {
            server_stream,
            client_stream,
            bidi_stream,
            raw_records,
            raw_target_records,
        }
    }

    struct ActiveStreams {
        server_stream: sigo_rpc::RpcCallStream,
        client_stream: sigo_rpc::RpcCallStream,
        bidi_stream: sigo_rpc::RpcCallStream,
        raw_records: MuxStream,
        raw_target_records: Option<MuxStream>,
    }

    let daemon = Daemon::start(true);
    let (dev_a_rpc, dev_a_session, dev_a_id) = daemon.connect_device_session(true).await;
    let (dev_b_rpc, dev_b_session, _dev_b_id) = daemon.connect_device_session(true).await;
    let (owner_rpc, owner_session) = daemon.connect_local_session(Caller::UnixOwner);

    let mut a = open_active_streams(&dev_a_rpc, &dev_a_session, true).await;
    let mut b = open_active_streams(&dev_b_rpc, &dev_b_session, true).await;
    let mut owner = open_active_streams(&owner_rpc, &owner_session, false).await;

    // 3 RPC streams per caller * 3 callers = 9 live probe handlers.
    assert_eq!(daemon.live_streams.load(Ordering::Acquire), 9);

    // Revoke device A only!
    assert!(
        daemon
            .router
            .host()
            .access
            .revoke_known_device(&dev_a_id)
            .unwrap()
    );

    // Every in-flight stream of device A (server, client, bidi, and both raw binary streams)
    // must end within a bounded deadline.
    let deadline = Duration::from_secs(3);
    tokio::time::timeout(deadline, async {
        while matches!(a.server_stream.recv_response_bytes().await, Ok(Some(_))) {}
    })
    .await
    .expect("device A server stream must end on revocation");

    tokio::time::timeout(deadline, a.client_stream.recv_response_bytes())
        .await
        .expect("device A client stream must end on revocation")
        .unwrap_err();

    tokio::time::timeout(deadline, async {
        while matches!(a.bidi_stream.recv_response_bytes().await, Ok(Some(_))) {}
    })
    .await
    .expect("device A bidi stream must end on revocation");

    tokio::time::timeout(deadline, async {
        while matches!(a.raw_records.recv().await, Ok(Some(_))) {}
    })
    .await
    .expect("device A raw TerminalService/Records must end on revocation");

    let raw_target = a.raw_target_records.take().unwrap();
    tokio::time::timeout(deadline, async {
        while matches!(raw_target.recv().await, Ok(Some(_))) {}
    })
    .await
    .expect("device A raw RemoteComputerTargetService/TerminalRecords must end on revocation");

    // Device A's 3 RPC handlers must have dropped; device B + Local owner's 6 stay live.
    for _ in 0..50 {
        if daemon.live_streams.load(Ordering::Acquire) == 6 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(daemon.live_streams.load(Ordering::Acquire), 6);

    // Device B and Local owner must remain completely unaffected across all stream shapes.
    for (label, active) in [("device B", &mut b), ("local owner", &mut owner)] {
        assert!(
            tokio::time::timeout(deadline, active.server_stream.recv_response_bytes())
                .await
                .unwrap()
                .unwrap()
                .is_some(),
            "{label} server stream must continue streaming"
        );
        active
            .bidi_stream
            .send_request_bytes(b"still-alive".to_vec())
            .await
            .unwrap();
        assert_eq!(
            tokio::time::timeout(deadline, active.bidi_stream.recv_response_bytes())
                .await
                .unwrap()
                .unwrap()
                .as_deref(),
            Some(b"still-alive".as_slice()),
            "{label} bidi stream must continue echoing"
        );
        active
            .client_stream
            .send_request_bytes(vec![2])
            .await
            .unwrap();
        active.client_stream.close_requests();
        assert_eq!(
            tokio::time::timeout(deadline, active.client_stream.recv_response_bytes())
                .await
                .unwrap()
                .unwrap()
                .as_deref(),
            Some([2u8].as_slice()),
            "{label} client stream must complete cleanly"
        );
        assert!(
            !active.raw_records.is_cancelled(),
            "{label} raw records stream must stay open"
        );
        if let Some(ref target) = active.raw_target_records {
            assert!(
                !target.is_cancelled(),
                "{label} raw target records stream must stay open"
            );
        }
    }
}

#[tokio::test]
async fn migrated_directory_layout_and_worktree_services_reject_before_request() {
    use sigo_protocol::layout::v1::layout_service::methods as layout_m;
    use sigo_protocol::terminals::v1::{
        terminal_directory_service::methods as dir_m, worktree_service::methods as wt_m,
    };

    let daemon = Daemon::start(true);
    let cases: &[(&str, &str)] = &[
        (dir_m::LIST_DIRECTORY, "Workbench"),
        (dir_m::RERUN_TERMINAL, "Workbench"),
        (dir_m::READ_FINISHED_SCREEN, "Workbench"),
        (dir_m::READ_TERMINAL_PREVIEWS, "Workbench"),
        (dir_m::STREAM_TERMINAL_PREVIEWS, "Workbench"),
        (dir_m::STAGE_SCREENSHOT, "LocalOwner"),
        (layout_m::READ_LAYOUT, "Workbench"),
        (layout_m::EDIT_LAYOUT, "Workbench"),
        (layout_m::WATCH_LAYOUT, "Workbench"),
        (wt_m::GET_WORKTREE_CATALOG, "Workbench"),
        (wt_m::ENTER_WORKTREE, "Workbench"),
        (wt_m::GET_AGENT_AVAILABILITY, "Workbench"),
        (wt_m::SUMMON_SCRATCH, "Workbench"),
        (wt_m::REMOVE_SCRATCH, "Workbench"),
    ];

    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for &(path, policy) in cases {
            let Some(code) = expected(policy, caller, true) else {
                continue;
            };
            let outcome = call(&client, path).await;
            assert_eq!(
                outcome,
                (status_of(code), code.to_owned()),
                "{path} for {caller:?}"
            );
        }
    }
}

/// Places every local caller where the test says.
struct PlacedCaller(sigo_inbox::AgentContext);

impl sigo_inbox::CallerClassifierPort for PlacedCaller {
    fn classify(
        &self,
        _peer: sigo_inbox::CallerPeer,
    ) -> sigo_inbox::PortFuture<'_, sigo_inbox::AgentContext> {
        Box::pin(std::future::ready(self.0.clone()))
    }
}

struct NoApprovals;

impl sigo_inbox::ApprovalOriginPort for NoApprovals {
    fn origin(&self) -> String {
        String::new()
    }
}

impl sigo_inbox::ApprovalScopePort for NoApprovals {
    fn scope(&self) -> String {
        String::new()
    }
}

/// A daemon that places every local caller in `context` and whose Runtime cannot start.
fn daemon_that_places_callers_in(context: sigo_inbox::AgentContext) -> Daemon {
    use tokio_util::task::TaskTracker;

    Daemon::start_with(|wiring| {
        wiring.operation_approvals = sigo_inbox::OperationApprovals::new(
            sigo_inbox::Config::new("env-1", &wiring.state_dir, TaskTracker::new()),
            Arc::new(PlacedCaller(context)),
            Arc::new(NoApprovals),
            Arc::new(NoApprovals),
            watch::channel(false).1,
        );
        let mut config = crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
            wiring.state_dir.clone(),
            "env-1".to_owned(),
        );
        config.executable = Some(wiring.state_dir.join("no-such-runtime"));
        wiring.runtime = crate::runtime_supervisor::RuntimeSupervisor::new(
            config,
            sigo_host_core::SupervisionRegistry::new(),
        );
    })
}

#[tokio::test]
async fn an_agent_or_a_bot_cannot_decide_for_a_person() {
    use sigo_inbox::AgentContext;

    let pane = sigo_inbox::CallerPane {
        terminal: sigo_inbox::TerminalReference::try_new(
            "env-1".to_owned(),
            "core-1".to_owned(),
            "t1".to_owned(),
        )
        .unwrap(),
        root_pid: 100,
        foreground_pid: Some(200),
        reported: true,
        bot_owned: false,
        parent_address: None,
        agent: Some("claude-code".to_owned()),
        created_at: None,
    };
    let denied = (StatusCode::PermissionDenied, "permission_denied");
    let decisions = [
        bots_service::methods::ACCEPT_DELIVERY,
        bots_service::methods::REQUEST_DELIVERY_CHANGES,
        bots_service::methods::CANCEL_LOCAL_TASK,
        bots_service::methods::EDIT_LOCAL_TASK,
    ];
    for (context, refusal) in [
        (AgentContext::Agent(pane), Some(denied)),
        (AgentContext::Bot, Some(denied)),
        (
            AgentContext::Unknown,
            Some((
                StatusCode::FailedPrecondition,
                "caller_identity_unavailable",
            )),
        ),
        (AgentContext::Ordinary, None),
    ] {
        let daemon = daemon_that_places_callers_in(context.clone());
        let (local, _session) = daemon.connect(Caller::UnixOwner).await;
        // What a call gets that goes on to the Runtime, which cannot start here.
        let forwarded = call(&local, bots_service::methods::LIST_LOCAL_TASKS).await;
        assert_ne!(forwarded.1, "permission_denied");
        assert_ne!(forwarded.1, "caller_identity_unavailable");
        for method in decisions {
            let got = call(&local, method).await;
            match refusal {
                Some((status, code)) => {
                    assert_eq!(got, (status, code.to_owned()), "{method} from {context:?}");
                }
                None => assert_eq!(got, forwarded, "{method} from {context:?}"),
            }
        }
        let (device, _session) = daemon.connect(Caller::TrustedDevice).await;
        assert_eq!(
            call(&device, bots_service::methods::ACCEPT_DELIVERY).await,
            forwarded,
            "a trusted device is a person's"
        );
    }
}

#[tokio::test]
async fn runtime_services_and_live_preview_reject_unauthorized_callers_without_booting_runtime() {
    let daemon = Daemon::start(false);
    let runtime_methods = [
        bots_service::methods::LIST_BOTS,
        live_preview_service::methods::OPEN_LIVE_PREVIEW,
        live_preview_service::methods::WAKE_LIVE_PREVIEW,
        live_preview_service::methods::RENEW_LIVE_PREVIEW,
        live_preview_service::methods::END_LIVE_PREVIEW,
        bot_snapshots_service::methods::GET_SNAPSHOT_KEY,
        model_access_service::methods::GET_OVERVIEW,
        connectors_service::methods::LIST_CONNECTORS,
        routines_service::methods::LIST_ROUTINES,
        skills_service::methods::LIST_SKILLS,
    ];
    for (caller, expected) in [
        (
            Caller::UnixForeignUser,
            (StatusCode::PermissionDenied, "owner_only".to_owned()),
        ),
        (
            Caller::UntrustedDevice,
            (StatusCode::Unauthenticated, "session_required".to_owned()),
        ),
    ] {
        let (client, _session) = daemon.connect(caller).await;
        for path in runtime_methods {
            assert_eq!(call(&client, path).await, expected, "{path} for {caller:?}");
        }
    }
    assert_eq!(daemon.router.host().runtime.active_pid(), None);
}

#[tokio::test]
async fn router_per_call_cancellation_terminates_raw_and_rpc_streams_directly_on_revocation() {
    // Directly exercise DaemonRouter::dispatch_stream without relay_responder closing the outer
    // MuxSession, verifying sigo-rpc itself cancels every active call and sends AccessRevoked.
    let daemon = Daemon::start(true);
    let access = &daemon.router.host().access;
    let device_id: DeviceId = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        .parse()
        .unwrap();
    crate::test_support::trust_device(&daemon.state_dir, access, &device_id);
    let watch = access.watch_device(&device_id);
    let added_at = access.device_enrollment(&device_id).unwrap();
    let (relay_ctx, _logout_rx, _rev_rx_rx) = RelayDeviceContext::new(
        device_id.clone(),
        [9u8; sigo_channel::limits::POINT_SIZE],
        "env-key".to_owned(),
        None,
        None,
        Some((watch, added_at)),
    );
    let caller = Arc::new(SessionCaller::Relay(relay_ctx));

    let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let router = Arc::clone(&daemon.router);
    let dispatch = tokio::spawn(async move {
        while let Some(stream) = server_session.accept_stream().await {
            let router = Arc::clone(&router);
            let caller = Arc::clone(&caller);
            tokio::spawn(async move {
                router.dispatch_stream(stream, &caller).await;
            });
        }
    });

    let rpc = RpcClient::new(client_session.clone());
    let mut bidi = rpc
        .open_call(
            "/sigo.probe.v1.ProbeService/BidiStream",
            RpcCallOptions::default(),
        )
        .unwrap();
    bidi.send_request_bytes(b"ok".to_vec()).await.unwrap();
    assert_eq!(
        bidi.recv_response_bytes().await.unwrap().as_deref(),
        Some(b"ok".as_slice())
    );

    let raw = open_raw_stream(&client_session, METHOD_TERMINAL_RECORDS);
    let mut decoder = read_records_hello(&raw).await;

    // Revoke device while the outer MuxSession stays open!
    assert!(access.revoke_known_device(&device_id).unwrap());

    // Bidi RPC ends with Unauthenticated / device_revoked via sigo-rpc per-call CancellationToken.
    let err = tokio::time::timeout(Duration::from_secs(3), bidi.recv_response_bytes())
        .await
        .unwrap()
        .unwrap_err();
    match err {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::Unauthenticated as i32);
            assert_eq!(domain_code, "device_revoked");
        }
        other => panic!("expected device_revoked status, got {other:?}"),
    }

    // Raw TerminalService/Records stream emits rev-7 End { AccessRevoked } and closes cleanly.
    let mut saw_access_revoked = false;
    tokio::time::timeout(Duration::from_secs(3), async {
        while let Ok(Some(bytes)) = raw.recv().await {
            for rec in decoder.push(&bytes).unwrap() {
                if matches!(
                    rec,
                    DownstreamRecord::End {
                        reason: ChannelEndReason::AccessRevoked
                    }
                ) {
                    saw_access_revoked = true;
                }
            }
        }
    })
    .await
    .expect("raw records stream must close after AccessRevoked");
    assert!(
        saw_access_revoked,
        "expected rev-7 End(AccessRevoked) on raw records stream"
    );

    dispatch.abort();
}

#[tokio::test]
async fn every_public_proto_method_is_served_by_singleton_router_and_internal_runtime_is_unimplemented()
 {
    let daemon = Daemon::start(true);
    let (client, _session) = daemon.connect(Caller::UntrustedDevice).await;

    let methods = sigo_protocol::descriptor::DescriptorRegistry::load().methods();
    assert_ne!(methods, []);
    for method in methods {
        let mut call_stream = client
            .open_call(&method.full_path, RpcCallOptions::default())
            .unwrap();
        call_stream
            .send_request_bytes(vec![0xff, 0xff])
            .await
            .unwrap();
        call_stream.close_requests();
        let err = call_stream.recv_response_bytes().await.unwrap_err();
        match err {
            RpcError::Status { status, .. } => {
                assert_ne!(
                    status,
                    StatusCode::Unimplemented as i32,
                    "public proto method {} is not mounted or forwarded on DaemonRouter",
                    method.full_path
                );
            }
            other => panic!("unexpected error for {}: {other:?}", method.full_path),
        }
    }

    for internal in [
        runtime_internal_service::methods::WAKE,
        runtime_internal_service::methods::IDLE_CHECK,
        runtime_internal_service::methods::DRAIN,
        runtime_internal_service::methods::WEBHOOK_DELIVER,
        runtime_internal_service::methods::RELAY_SYNC,
        runtime_internal_service::methods::PREPARE_LIVE_PREVIEW,
        runtime_internal_service::methods::FLUSH_SNAPSHOTS,
        runtime_internal_service::methods::BOT_EVENTS,
    ] {
        let (status, domain_code) = call(&client, internal).await;
        assert_eq!(status, StatusCode::Unimplemented, "{internal}");
        assert_eq!(domain_code, "", "{internal}");
    }
}

#[tokio::test]
async fn explainer_publication_consent_rejects_stale_relay_session_after_account_relink() {
    use sigo_protocol::explainers::v1::{
        GetPublicationConsentRequest, GetPublicationConsentResponse, explainer_publication_service,
    };

    let root = PathBuf::from("/tmp").join(format!("sigo-rpc-outbox-relink-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_socket_dir(&state_dir).unwrap();
    let env_store = EnvironmentStore::new(&state_dir);
    let env_id = env_store.load_or_create_environment_id().unwrap();
    env_store
        .save_account_link_at("https://service.example", "acct-1", 1, None, None)
        .unwrap();

    let (stop_tx, stop_rx) = watch::channel(false);
    let (_link_tx, link_rx) = watch::channel(0u64);
    let mut state = make_rpc_wiring(&state_dir, &env_id);
    let outbox = crate::explainer_outbox::ExplainerOutbox::start(
        &state_dir,
        None,
        stop_rx.clone(),
        link_rx,
        Arc::new(|_| {}),
    )
    .unwrap();
    let _ = state.explainer_outbox.set(outbox);
    Arc::get_mut(&mut state).unwrap().allow_remote_writes = true;
    let router = DaemonRouter::new(&state);

    let identity = Arc::new(EnvironmentSigner::generate().unwrap());
    let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity).unwrap();
    let device = AwsLcDeviceSigner::generate().unwrap();
    let device_id: DeviceId = identify_channel_device(&device.public_key())
        .parse()
        .unwrap();
    crate::test_support::trust_device(&state_dir, &state.access, &device_id);

    let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let server_task = tokio::spawn(accept_relay_channel(
        server_carrier,
        Arc::clone(&router),
        env_id.clone(),
        identity,
        stop_rx,
    ));
    let mut config = InitiatorConfig::new(
        EnvironmentKey {
            environment_id: env_id,
            public_key: keys.current.static_key.public_key,
        },
        device,
    );
    config.request_certificate_refresh = true;
    let client_session =
        MuxSession::open_initiator(client_carrier, config, SessionOptions::default())
            .await
            .unwrap();
    client_session.authenticated().await.unwrap();
    let client = RpcClient::new(client_session.clone());

    let ok: GetPublicationConsentResponse = client
        .unary(
            explainer_publication_service::methods::GET_PUBLICATION_CONSENT,
            &GetPublicationConsentRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(ok.pending.is_none());

    // Re-link the Computer to another Account while the old Relay session stays open.
    env_store
        .save_account_link_at("https://service.example", "acct-2", 2, None, None)
        .unwrap();

    let err = client
        .unary::<_, GetPublicationConsentResponse>(
            explainer_publication_service::methods::GET_PUBLICATION_CONSENT,
            &GetPublicationConsentRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        RpcError::Status { status, ref domain_code, .. }
            if status == StatusCode::PermissionDenied as i32 && domain_code == "permission_denied"
    ));

    let _ = stop_tx.send(true);
    client_session.close("done");
    let _ = tokio::time::timeout(Duration::from_secs(2), server_task).await;
    let _ = std::fs::remove_dir_all(&root);
}

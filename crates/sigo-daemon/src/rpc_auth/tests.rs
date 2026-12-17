//! Every policy against every caller kind, over the code path of each transport.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner as _};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{bot_snapshots_service, bots_service};
use sigo_protocol::connectors::v1::connectors_service;
use sigo_protocol::model_access::v1::model_access_service;
use sigo_protocol::routines::v1::routines_service;
use sigo_protocol::runtime::v1::{
    BotEventsRequest, BotEventsResponse, DrainRequest, DrainResponse, FlushSnapshotsRequest,
    FlushSnapshotsResponse, IdleCheckRequest, IdleCheckResponse, PrepareLivePreviewRequest,
    PrepareLivePreviewResponse, RelaySyncRequest, RelaySyncResponse, RuntimeInternalService,
    RuntimeInternalServiceServer, WakeRequest, WakeResponse, WebhookDeliverRequest,
    WebhookDeliverResponse, runtime_internal_service,
};
use sigo_protocol::skills::v1::skills_service;
use sigo_rpc::{
    ResponseSink, RpcAuthorizer as _, RpcCall, RpcCallOptions, RpcCapability, RpcClient, RpcError,
    RpcHandlerFuture, ServiceDispatcher, StatusCode, Trailer,
};
use sigo_service_client::relay::RELAY_V2_MAX_FRAME;
use sigo_service_client::signing::EnvironmentSigner;
use tokio::sync::watch;
use uuid::Uuid;

use super::DaemonAuthorizer;
use crate::access::SessionCaller;
use crate::access::rpc::tests::make_rpc_state;
use crate::paths::ensure_private_socket_dir;
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_responder::{
    LOCAL_CHANNEL_FRAME_BYTES, accept_relay_channel, identify_channel_device,
    load_or_rotate_channel_keys, serve_mux_session,
};
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::serve_authenticated_mux_session;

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
    LoopbackOwner,
    LocalChannelOwner,
    TrustedDevice,
    UntrustedDevice,
}

const CALLERS: [Caller; 6] = [
    Caller::UnixOwner,
    Caller::UnixForeignUser,
    Caller::LoopbackOwner,
    Caller::LocalChannelOwner,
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

/// Service with one method for each policy. It keeps the capability of every call that passes.
struct Probe {
    passed: Capabilities,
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
        let state_dir = PathBuf::from("/tmp").join(format!("sigo-rpc-auth-{}", Uuid::new_v4()));
        ensure_private_socket_dir(&state_dir).unwrap();
        let environment_id = Uuid::new_v4().to_string();
        let mut state = make_rpc_state(&state_dir, &environment_id);
        Arc::get_mut(&mut state).unwrap().allow_remote_writes = allow_remote_writes;
        let passed = Capabilities::default();
        let probe = Probe {
            passed: Arc::clone(&passed),
        };
        Self {
            router: DaemonRouter::new_with(state, probe),
            passed,
            state_dir,
            environment_id,
            identity: Arc::new(EnvironmentSigner::generate().unwrap()),
            stop: watch::channel(false).0,
        }
    }

    async fn connect(&self, caller: Caller) -> RpcClient {
        match caller {
            Caller::TrustedDevice | Caller::UntrustedDevice => {
                self.connect_device(caller == Caller::TrustedDevice).await.0
            }
            _ => self.connect_local(caller),
        }
    }

    fn connect_local(&self, caller: Caller) -> RpcClient {
        let (client, server) = memory_carrier_pair(LOCAL_CHANNEL_FRAME_BYTES);
        let options = SessionOptions::default;
        let server = MuxSession::open_local(server, SessionRole::Responder, options());
        let router = Arc::clone(&self.router);
        let mut stop = self.stop.subscribe();
        let peer = match caller {
            Caller::UnixOwner | Caller::UnixForeignUser => PeerCredentials {
                uid: 501,
                pid: 1,
                start_time_us: 1,
                is_local_owner: caller == Caller::UnixOwner,
                origin: PeerOrigin::UnixSocket,
            },
            _ => PeerCredentials::loopback_owner(501),
        };
        tokio::spawn(async move {
            if caller == Caller::LocalChannelOwner {
                serve_mux_session(server, router, peer, stop).await;
            } else {
                serve_authenticated_mux_session(server, router, peer, &mut stop).await;
            }
        });
        RpcClient::new(MuxSession::open_local(
            client,
            SessionRole::Initiator,
            options(),
        ))
    }

    /// Opens a Noise NK Relay channel and returns its client and device ID.
    async fn connect_device(&self, trusted: bool) -> (RpcClient, String) {
        let signer = AwsLcDeviceSigner::generate().unwrap();
        let device_id = identify_channel_device(&signer.public_key());
        let access = &self.router.state().access;
        if trusted {
            let (ticket, _) = access.store().issue_ticket().unwrap();
            access.redeem_channel_ticket(&device_id, &ticket, None);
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
        (RpcClient::new(session), device_id)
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
            let client = daemon.connect(caller).await;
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

    let access = &daemon.router.state().access;
    assert!(access.revoke_known_device(&device_id).unwrap());

    for capability in &capabilities {
        let rejection = capability.revalidate().unwrap_err();
        assert_eq!(rejection.status_code(), StatusCode::Unauthenticated);
        assert_eq!(rejection.domain_code, "session_required");
    }
}

struct StubRuntimeInternal;

impl RuntimeInternalService<DaemonAuthorizer> for StubRuntimeInternal {
    async fn wake(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: WakeRequest,
    ) -> Result<WakeResponse, Trailer> {
        match caller {}
    }

    async fn idle_check(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: IdleCheckRequest,
    ) -> Result<IdleCheckResponse, Trailer> {
        match caller {}
    }

    async fn drain(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: DrainRequest,
    ) -> Result<DrainResponse, Trailer> {
        match caller {}
    }

    async fn webhook_deliver(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: WebhookDeliverRequest,
    ) -> Result<WebhookDeliverResponse, Trailer> {
        match caller {}
    }

    async fn relay_sync(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: RelaySyncRequest,
    ) -> Result<RelaySyncResponse, Trailer> {
        match caller {}
    }

    async fn prepare_live_preview(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: PrepareLivePreviewRequest,
    ) -> Result<PrepareLivePreviewResponse, Trailer> {
        match caller {}
    }

    async fn flush_snapshots(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: FlushSnapshotsRequest,
    ) -> Result<FlushSnapshotsResponse, Trailer> {
        match caller {}
    }

    async fn bot_events(
        &self,
        caller: super::RuntimeInternalCtx,
        _request: BotEventsRequest,
        _responses: ResponseSink<BotEventsResponse>,
    ) -> Result<(), Trailer> {
        match caller {}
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
        let client = daemon.connect(caller).await;
        for path in internal_methods {
            assert_eq!(
                call(&client, path).await,
                (StatusCode::Unimplemented, String::new()),
                "production DaemonRouter must not mount {path} for {caller:?}"
            );
        }
    }
    assert_eq!(daemon.router.state().runtime.active_pid(), None);

    // 2. Even if mounted explicitly, DaemonAuthorizer unconditionally rejects every caller.
    let state_dir = PathBuf::from("/tmp").join(format!("sigo-rpc-internal-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&state_dir).unwrap();
    let environment_id = Uuid::new_v4().to_string();
    let state = make_rpc_state(&state_dir, &environment_id);
    let mounted = Daemon {
        router: DaemonRouter::new_with(
            state,
            RuntimeInternalServiceServer::new(StubRuntimeInternal),
        ),
        passed: Capabilities::default(),
        state_dir,
        environment_id,
        identity: Arc::new(EnvironmentSigner::generate().unwrap()),
        stop: watch::channel(false).0,
    };
    for caller in CALLERS {
        let client = mounted.connect(caller).await;
        for path in internal_methods {
            assert_eq!(
                call(&client, path).await,
                (StatusCode::PermissionDenied, "permission_denied".to_owned()),
                "DaemonAuthorizer must reject {path} for {caller:?}"
            );
        }
    }
}

#[tokio::test]
async fn runtime_services_and_live_preview_reject_unauthorized_callers_without_booting_runtime() {
    let daemon = Daemon::start(false);
    let runtime_methods = [
        bots_service::methods::LIST_BOTS,
        bots_service::methods::OPEN_LIVE_PREVIEW,
        bots_service::methods::WAKE_LIVE_PREVIEW,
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
        let client = daemon.connect(caller).await;
        for path in runtime_methods {
            assert_eq!(call(&client, path).await, expected, "{path} for {caller:?}");
        }
    }
    assert_eq!(daemon.router.state().runtime.active_pid(), None);
}

//! Every policy against every caller kind, over the code path of each transport.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner as _};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_rpc::{
    RpcAuthorizer as _, RpcCall, RpcCallOptions, RpcCapability, RpcClient, RpcError,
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

#[tokio::test]
async fn computer_and_workspace_replica_reject_non_owners_before_reading_request() {
    use sigo_protocol::environment::v1::computer_service;
    use sigo_protocol::workspaces::v1::workspace_replica_service;

    let daemon = Daemon::start(true);
    let paths = [
        computer_service::methods::MUTATE_COMPUTER,
        computer_service::methods::REFRESH_LINK,
        computer_service::methods::LIST_LOCAL_DEVICES,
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
        let client = daemon.connect(caller).await;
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
async fn conversations_enforces_policies_before_request_and_supports_split_bidi_client() {
    use sigo_protocol::conversations::v1::{
        ChannelEndReason, ChannelRequest, ConversationsServiceClient, channel_response,
        conversations_service,
    };

    let daemon = Daemon::start(true);
    let checks = [
        (
            Caller::UnixForeignUser,
            conversations_service::methods::CHANNEL,
            (StatusCode::PermissionDenied, "owner_only"),
        ),
        (
            Caller::UntrustedDevice,
            conversations_service::methods::CHANNEL,
            (StatusCode::Unauthenticated, "session_required"),
        ),
        (
            Caller::UnixForeignUser,
            conversations_service::methods::GET_CALLER_CONTEXT,
            (StatusCode::PermissionDenied, "owner_only"),
        ),
        (
            Caller::TrustedDevice,
            conversations_service::methods::GET_CALLER_CONTEXT,
            (StatusCode::PermissionDenied, "owner_only"),
        ),
        (
            Caller::UntrustedDevice,
            conversations_service::methods::GET_CALLER_CONTEXT,
            (StatusCode::PermissionDenied, "owner_only"),
        ),
    ];
    for (caller, path, (status, code)) in checks {
        let client = daemon.connect(caller).await;
        let outcome = tokio::time::timeout(Duration::from_secs(2), call(&client, path))
            .await
            .unwrap_or_else(|_| panic!("{path} for {caller:?} waited for request body"));
        assert_eq!(outcome, (status, code.to_owned()), "{path} for {caller:?}");
    }

    // Exercise typed `BidiStream::split()` on an allowed caller.
    let client = ConversationsServiceClient::new(daemon.connect(Caller::UnixOwner).await);
    let (sender, mut receiver) = client.channel(RpcCallOptions::default()).unwrap().split();
    sender
        .send(&ChannelRequest {
            id: 0,
            payload: None,
        })
        .await
        .unwrap();
    sender.close();
    let reply = receiver.recv().await.unwrap().expect("end event");
    assert!(matches!(
        reply.payload,
        Some(channel_response::Payload::End(end))
            if end.reason == ChannelEndReason::ProtocolError as i32
    ));
    assert!(receiver.recv().await.unwrap().is_none());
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
        let client = daemon.connect(caller).await;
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

    let owner = FilesServiceClient::new(daemon.connect(Caller::UnixOwner).await);
    let hello = owner
        .files_hello(&FilesHelloRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(hello.version > 0);
}

#[tokio::test]
async fn remote_computer_services_enforce_auth_and_remote_write_before_reading_request() {
    use sigo_protocol::environment::v1::{remote_computer_service, remote_computer_target_service};

    let initiator_paths = [
        remote_computer_service::methods::CONNECT_REMOTE_COMPUTER,
        remote_computer_service::methods::LIST_REMOTE_DEVICES,
        remote_computer_service::methods::CALL_REMOTE_WORKBENCH,
        remote_computer_service::methods::LIST_REMOTE_AGENTS,
        remote_computer_service::methods::WAIT_REMOTE_AGENT,
        remote_computer_service::methods::REPLY_REMOTE_AGENT,
        remote_computer_service::methods::STOP_REMOTE_AGENT,
        remote_computer_service::methods::SEND_REMOTE_TERMINAL_INPUT,
        remote_computer_service::methods::EXEC_REMOTE_TERMINAL_PROGRAM,
        remote_computer_service::methods::UPDATE_REMOTE_COMPUTER,
    ];
    let target_read_paths = [
        remote_computer_target_service::methods::GET_REMOTE_STATUS,
        remote_computer_target_service::methods::GET_REMOTE_WORKBENCH_CATALOG,
        remote_computer_target_service::methods::READ_REMOTE_WORKBENCH_SCREEN,
        remote_computer_target_service::methods::LIST_TARGET_AGENTS,
        remote_computer_target_service::methods::WAIT_TARGET_AGENT,
    ];
    let target_write_paths = [
        remote_computer_target_service::methods::REPLY_TARGET_AGENT,
        remote_computer_target_service::methods::STOP_TARGET_AGENT,
        remote_computer_target_service::methods::SEND_TARGET_TERMINAL_INPUT,
        remote_computer_target_service::methods::EXEC_TARGET_TERMINAL_PROGRAM,
        remote_computer_target_service::methods::APPLY_REMOTE_UPDATE,
    ];

    let daemon = Daemon::start(false);
    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let client = daemon.connect(caller).await;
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

    for caller in [
        Caller::UnixOwner,
        Caller::UnixForeignUser,
        Caller::LoopbackOwner,
        Caller::LocalChannelOwner,
    ] {
        let client = daemon.connect(caller).await;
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

    let untrusted = daemon.connect(Caller::UntrustedDevice).await;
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
    let trusted = daemon.connect(Caller::TrustedDevice).await;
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

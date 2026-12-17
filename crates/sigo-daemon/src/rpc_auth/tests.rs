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
async fn migrated_core_stream_workbench_terminal_and_agent_services_reject_before_request() {
    use sigo_protocol::environment::v1::{
        core_management_service::methods as core_m, environment_stream_service::methods as stream_m,
    };
    use sigo_protocol::terminal::v1::terminal_service::methods as term_m;
    use sigo_protocol::terminals::v1::{
        agent_service::methods as agent_m, workbench_service::methods as wb_m,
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
        (term_m::LIST_CATALOG, "Workbench"),
        (term_m::SEND_INPUT, "LocalOwner"),
        (term_m::EXEC_PROGRAM, "LocalOwner"),
        (term_m::PREPARE_RESTART, "LocalOwner"),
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
        let client = daemon.connect(caller).await;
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
        let client = daemon.connect(caller).await;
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
        (wt_m::GET_AGENT_LIMITS, "Workbench"),
        (wt_m::SUMMON_SCRATCH, "Workbench"),
        (wt_m::REMOVE_SCRATCH, "Workbench"),
    ];

    for caller in [
        Caller::UnixForeignUser,
        Caller::TrustedDevice,
        Caller::UntrustedDevice,
    ] {
        let client = daemon.connect(caller).await;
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

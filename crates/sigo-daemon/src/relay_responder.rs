//! Daemon integration tests for the Relay responder and local channel dispatch.

use crate::peer::PeerCredentials;
use crate::rpc_router::DaemonRouter;
use sigo_access::SessionCaller;
use sigo_access::identify_channel_device;
use sigo_channel::carrier::CarrierParts;
use sigo_channel::session::{MuxSession, SessionOptions};
use sigo_relay_host::{accept_relay_channel_with_token, load_or_rotate_channel_keys};
use sigo_rpc::decode_open_header;
use sigo_service_client::EnvironmentSigner;
use sigo_service_client::RELAY_V2_MAX_FRAME;
use sigo_types::id::EnvironmentId;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
pub(crate) const LOCAL_CHANNEL_FRAME_BYTES: usize = 65_536;

/// Terminates one Noise NK + mux Secure channel responder session over a Relay carrier.
///
/// Supports:
/// - `0x02` certified channel-key selection & refresh certificate replies;
/// - Device trust classification against `access.sqlite` (`trusted`, `untrusted`, `revoked`);
/// - Flight 1 `access.enroll` commitment/challenge negotiation for BootstrapGrant enrollment;
/// - Flight 1 `InboxService/StreamInbox` early subscribe with Protobuf `StreamInboxRequest` payload;
/// - Immediate session and stream teardown via `AccessRevocationWatch` when a device is revoked;
/// - Protobuf RPC streams (`EnvironmentService/{Hello,Ping}`, `DeviceAccessService/*`,
///   `OwnerAccessService/*` [rejected `owner_only`], `EnvironmentStreamService/StreamEnvironment`,
///   `WorkbenchService/GetCatalog`, and Runtime services for trusted devices).
#[cfg(test)]
pub(crate) async fn accept_relay_channel(
    carrier: CarrierParts,
    router: Arc<DaemonRouter>,
    environment_id: EnvironmentId,
    identity: Arc<EnvironmentSigner>,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let session_token = CancellationToken::new();
    let mut accept = std::pin::pin!(accept_relay_channel_with_token(
        carrier,
        crate::relay::host(router),
        environment_id,
        identity,
        session_token.clone(),
    ));
    let mut disconnect_forwarded = false;
    loop {
        tokio::select! {
            () = &mut accept => break,
            _ = disconnect_rx.wait_for(|&v| v), if !disconnect_forwarded => {
                disconnect_forwarded = true;
                session_token.cancel();
            }
        }
    }
}

#[cfg(test)]
pub(crate) async fn serve_mux_session(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    mut disconnect_rx: watch::Receiver<bool>,
) {
    let session_token = CancellationToken::new();
    let mut serve = std::pin::pin!(serve_mux_session_with_token(
        session,
        router,
        peer,
        session_token.clone(),
    ));
    let mut disconnect_forwarded = false;
    loop {
        tokio::select! {
            () = &mut serve => break,
            _ = disconnect_rx.wait_for(|&v| v), if !disconnect_forwarded => {
                disconnect_forwarded = true;
                session_token.cancel();
            }
        }
    }
}

/// Variant of [`serve_mux_session`] bound to `session_token` (`subsystem_token -> session_token ->
/// rpc_call_token`) running every stream inside an owned [`TaskTracker`].
#[cfg(test)]
pub(crate) async fn serve_mux_session_with_token(
    session: MuxSession,
    router: Arc<DaemonRouter>,
    peer: PeerCredentials,
    session_token: CancellationToken,
) {
    let dispatch_caller = Arc::new(SessionCaller::Local(peer));
    let session_tracker = TaskTracker::new();
    let mut cancelled_by_token = false;

    loop {
        tokio::select! {
            biased;
            () = session_token.cancelled() => {
                cancelled_by_token = true;
                break;
            }
            _ = session.closed() => break,
            accepted = session.accept_stream() => {
                let Some(mux_stream) = accepted else {
                    break;
                };
                if decode_open_header(&mux_stream.options().metadata).is_ok() {
                    let (router, caller, call_parent) = (
                        Arc::clone(&router),
                        Arc::clone(&dispatch_caller),
                        session_token.clone(),
                    );
                    session_tracker.spawn(async move {
                        router
                            .dispatch_stream_with_token(mux_stream, &caller, &call_parent)
                            .await;
                    });
                } else {
                    mux_stream.reset();
                }
            }
        }
    }

    session_token.cancel();
    if cancelled_by_token {
        session.close("daemon disconnecting channel");
    }
    session_tracker.close();
    session_tracker.wait().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use prost::Message;
    use sigo_protocol::terminals::v1::{StreamInboxRequest, inbox_service};
    use std::fs;
    use std::path::PathBuf;

    use sigo_channel::carrier::memory_carrier_pair;
    use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner};
    use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
    use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
    use sigo_channel::session::SessionRole;
    use sigo_protocol::access::v1::{
        RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse, device_access_service,
        owner_access_service,
    };
    use sigo_protocol::environment::v1::{
        HelloRequest, HelloResponse, PingRequest, PingResponse, StatusRequest, StatusResponse,
        environment_service,
    };
    use sigo_rpc::{RpcCallOptions, RpcClient};
    use sigo_types::error::codes;
    use uuid::Uuid;

    use crate::access_ports::daemon_access;
    use crate::rpc_router::{DaemonRouter, DaemonWiring};
    use crate::streams::TerminalStreamManager;
    use sigo_access::{AccessPolicy, Config, OfflineAccess};
    use sigo_environment::CoreConfig;
    use sigo_host_state::{SupervisionRegistry, ensure_private_socket_dir};
    use sigo_relay_host::RelayState;

    fn temp_state_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn noise_nk_responder_serves_hello_and_ping_and_rejects_untrusted_privileged_rpcs() {
        let state_dir = temp_state_dir("sigo-relay-resp");
        let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(
            &sigo_environment_store::EnvironmentStore::new(&state_dir),
            &env_id,
            &identity,
        )
        .await
        .unwrap();

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let access_mgr = daemon_access(state_dir.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            "This computer".to_owned(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access_mgr.clone(),
            CancellationToken::new(),
            TaskTracker::new(),
            None,
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        // The recovery command of a damaged store names the state directory.
        fs::write(state_dir.join("bots.sqlite"), b"not a database").unwrap();
        let supervision = SupervisionRegistry::new();
        crate::daemon::supervise_non_core_stores(&state_dir, &supervision).await;
        let access = access_mgr.clone();
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["diagnostics".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision,
            access: access_mgr,
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(
                &state_dir,
                None,
                &CancellationToken::new(),
            ),
            runtime: sigo_runtime_supervisor::RuntimeSupervisor::new(
                sigo_runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: None,
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx,
        ));

        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        init_cfg.request_certificate_refresh = true;
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();

        // Reply indicates untrusted because access.sqlite does not list this device yet.
        assert_eq!(client_session.reply(), br#"{"status":"untrusted"}"#);

        // 1. `EnvironmentService/Ping` works on the Noise NK mux session (even before trust).
        let rpc = RpcClient::new(client_session.clone());
        let _pong: PingResponse = rpc
            .unary(
                environment_service::methods::PING,
                &PingRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();

        // 1b. Legacy JSON `/api/channel/ping` metadata is rejected (reset).
        let legacy_ping = client_session
            .open_stream(
                &StreamOptions::new(StreamPriority::Control)
                    .with_metadata(br#"{"path":"/api/channel/ping"}"#.to_vec()),
            )
            .unwrap();
        legacy_ping.send(b"{}".to_vec()).await.unwrap();
        legacy_ping.close();
        assert!(legacy_ping.recv().await.is_err());

        // 2. `EnvironmentService/Hello` works over Noise NK mux.
        let request = HelloRequest {
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            app_version: "0.1.0".to_owned(),
            features: vec!["diagnostics".to_owned()],
        };
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        // Before trust it carries the negotiated protocol only.
        assert_eq!(
            hello,
            HelloResponse {
                protocol_version: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0],
                app_version: "0.1.0".to_owned(),
                features: vec!["diagnostics".to_owned()],
                daemon: None,
                degraded: vec![],
            }
        );

        // 3. Privileged RPC (`Status`) is rejected for untrusted device.
        let status_err = rpc
            .unary::<StatusRequest, StatusResponse>(
                environment_service::methods::STATUS,
                &StatusRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        match status_err {
            sigo_rpc::RpcError::Status {
                status,
                domain_code,
                ..
            } => {
                assert_eq!(status, sigo_rpc::StatusCode::PermissionDenied as i32);
                assert_eq!(domain_code, codes::OWNER_ONLY);
            }
            other => panic!("expected PermissionDenied, got {other:?}"),
        }

        // 4. The same channel gets the full `Hello` once the device is trusted.
        OfflineAccess::new(Config::new(&state_dir))
            .set_policy(AccessPolicy::Trust)
            .unwrap();
        let redeemed: RedeemAddDeviceCodeResponse = rpc
            .unary(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: access.issue_add_device_code().await.unwrap().code,
                    device: None,
                    supports_approval: false,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(redeemed.trusted);
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(hello.daemon.unwrap().pid, 1);
        assert_eq!(hello.degraded.len(), 1);

        let _ = disc_tx.send(true);
        let _ = responder_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn live_revocation_immediately_tears_down_active_relay_session_and_rejects_reconnect() {
        let state_dir = temp_state_dir("sigo-relay-revoke");
        let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(
            &sigo_environment_store::EnvironmentStore::new(&state_dir),
            &env_id,
            &identity,
        )
        .await
        .unwrap();
        let access = daemon_access(state_dir.clone());

        let device = AwsLcDeviceSigner::generate().unwrap();
        let device_id = identify_channel_device(&device.public_key()).unwrap();
        crate::test_support::trust_device(&state_dir, &access, &device_id).await;

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            "This computer".to_owned(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            CancellationToken::new(),
            TaskTracker::new(),
            None,
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(
                &state_dir,
                None,
                &CancellationToken::new(),
            ),
            runtime: sigo_runtime_supervisor::RuntimeSupervisor::new(
                sigo_runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: None,
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx.clone(),
        ));

        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        init_cfg.request_certificate_refresh = true;
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(client_session.reply(), br#"{"status":"trusted"}"#);

        // Verify DeviceAccessService/ListDevices works and reports device online, while OwnerAccessService returns owner_only.
        let rpc = RpcClient::new(client_session.clone());
        let listed: sigo_protocol::access::v1::ListDevicesResponse = rpc
            .unary(
                device_access_service::methods::LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.current_device_id, device_id.to_string());
        assert_eq!(listed.devices.len(), 1);
        assert!(listed.devices[0].online);

        let owner_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListOwnerDevicesRequest,
                sigo_protocol::access::v1::ListOwnerDevicesResponse,
            >(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            owner_err,
            sigo_rpc::RpcError::Status { domain_code, .. }
            if domain_code == codes::OWNER_ONLY
        ));

        // Signing out revokes the calling device: the reply arrives before the live session closes.
        let revoked: sigo_protocol::access::v1::RevokeDeviceResponse = rpc
            .unary(
                device_access_service::methods::REVOKE_DEVICE,
                &sigo_protocol::access::v1::RevokeDeviceRequest {
                    device_id: device_id.to_string(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(revoked.revoked);
        tokio::time::timeout(Duration::from_secs(1), client_session.closed())
            .await
            .expect("active Noise NK session must close immediately on revocation");
        let _ = tokio::time::timeout(Duration::from_secs(1), responder_task)
            .await
            .expect("responder task must exit immediately on revocation");

        let _ = disc_tx.send(true);
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn serve_mux_session_exposes_owner_access_and_rejects_device_access() {
        let state_dir = temp_state_dir("sigo-local-mux-access");
        let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
        let access = daemon_access(state_dir.clone());
        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            "This computer".to_owned(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            CancellationToken::new(),
            TaskTracker::new(),
            None,
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(
                &state_dir,
                None,
                &CancellationToken::new(),
            ),
            runtime: sigo_runtime_supervisor::RuntimeSupervisor::new(
                sigo_runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id,
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: None,
        });

        let (client_carrier, server_carrier) = memory_carrier_pair(LOCAL_CHANNEL_FRAME_BYTES);
        let (disc_tx, disc_rx) = watch::channel(false);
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
        let owner_peer = PeerCredentials {
            uid: 0,
            pid: 1,
            start_time_us: 1,
            is_local_owner: true,
            origin: crate::peer::PeerOrigin::UnixSocket,
        };
        let server_task = tokio::spawn(serve_mux_session(
            server_session,
            DaemonRouter::new(&rpc_state),
            owner_peer,
            disc_rx,
        ));

        let rpc = RpcClient::new(client_session.clone());
        let listed: sigo_protocol::access::v1::ListOwnerDevicesResponse = rpc
            .unary(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &sigo_protocol::access::v1::ListOwnerDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(listed.policy, "approve");

        let set_policy: sigo_protocol::access::v1::SetOwnerPolicyResponse = rpc
            .unary(
                owner_access_service::methods::SET_OWNER_POLICY,
                &sigo_protocol::access::v1::SetOwnerPolicyRequest {
                    policy: "approve".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(set_policy.policy, "approve");

        let device_err = rpc
            .unary::<
                sigo_protocol::access::v1::ListDevicesRequest,
                sigo_protocol::access::v1::ListDevicesResponse,
            >(
                device_access_service::methods::LIST_DEVICES,
                &sigo_protocol::access::v1::ListDevicesRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            device_err,
            sigo_rpc::RpcError::Status {
                status,
                domain_code,
                ..
            } if status == sigo_rpc::StatusCode::PermissionDenied as i32
                && domain_code == codes::DEVICE_ONLY
        ));

        let _ = disc_tx.send(true);
        let _ = server_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn trusted_device_receives_early_inbox_stream_id_2_and_untrusted_receives_none() {
        let state_dir = temp_state_dir("sigo-relay-early-inbox");
        let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let keys = load_or_rotate_channel_keys(
            &sigo_environment_store::EnvironmentStore::new(&state_dir),
            &env_id,
            &identity,
        )
        .await
        .unwrap();
        let access = daemon_access(state_dir.clone());

        let trusted_device = AwsLcDeviceSigner::generate().unwrap();
        let trusted_id = identify_channel_device(&trusted_device.public_key()).unwrap();
        crate::test_support::trust_device(&state_dir, &access, &trusted_id).await;

        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.clone(), core_config.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            env_id.clone(),
            "This computer".to_owned(),
            &state_dir,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            CancellationToken::new(),
            TaskTracker::new(),
            None,
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state_dir,
            &streams,
            &agents,
            TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state_dir.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access: access.clone(),
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                TaskTracker::new(),
            ),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(
                &state_dir,
                None,
                &CancellationToken::new(),
            ),
            runtime: sigo_runtime_supervisor::RuntimeSupervisor::new(
                sigo_runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.clone(),
                    env_id.clone(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: None,
        });

        // 1. Trusted device sends Flight 1 early inbox subscribe -> immediately receives even stream ID 2.
        let (client_carrier, server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (disc_tx, disc_rx) = watch::channel(false);
        let responder_task = tokio::spawn(accept_relay_channel(
            server_carrier,
            DaemonRouter::new(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            disc_rx,
        ));

        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            trusted_device,
        );
        init_cfg.request_certificate_refresh = true;
        init_cfg.early_data = Some(sigo_channel::handshake::EarlyIntent {
            operation: inbox_service::methods::STREAM_INBOX.to_owned(),
            payload: StreamInboxRequest::default().encode_to_vec(),
        });
        let client_session =
            MuxSession::open_initiator(client_carrier, init_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(client_session.reply(), br#"{"status":"trusted"}"#);

        let rpc = RpcClient::new(client_session.clone());
        let early_stream = tokio::time::timeout(Duration::from_secs(3), rpc.accept_server_stream())
            .await
            .expect("trusted device must receive early inbox push stream")
            .expect("early stream must exist");
        assert_eq!(early_stream.stream_id(), 2);
        assert_eq!(
            early_stream.header().method,
            inbox_service::methods::STREAM_INBOX
        );
        assert_eq!(early_stream.header().trace_id, "early-subscribe");

        let _ = disc_tx.send(true);
        let _ = responder_task.await;

        // 2. Untrusted device sending the same Flight 1 early intent MUST NOT receive any server stream.
        let untrusted_device = AwsLcDeviceSigner::generate().unwrap();
        let (u_client_carrier, u_server_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (u_disc_tx, u_disc_rx) = watch::channel(false);
        let u_responder = tokio::spawn(accept_relay_channel(
            u_server_carrier,
            DaemonRouter::new(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            u_disc_rx,
        ));
        let mut u_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id,
                public_key: keys.current.static_key.public_key,
            },
            untrusted_device,
        );
        u_cfg.request_certificate_refresh = true;
        u_cfg.early_data = Some(sigo_channel::handshake::EarlyIntent {
            operation: inbox_service::methods::STREAM_INBOX.to_owned(),
            payload: StreamInboxRequest::default().encode_to_vec(),
        });
        let u_session =
            MuxSession::open_initiator(u_client_carrier, u_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(u_session.reply(), br#"{"status":"untrusted"}"#);
        let u_rpc = RpcClient::new(u_session);
        let no_stream =
            tokio::time::timeout(Duration::from_millis(200), u_rpc.accept_server_stream()).await;
        assert!(
            no_stream.is_err(),
            "untrusted device must never receive an early inbox stream"
        );

        let _ = u_disc_tx.send(true);
        let _ = u_responder.await;
        let _ = fs::remove_dir_all(&state_dir);
    }
}

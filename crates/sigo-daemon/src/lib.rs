//! Resident Rust Host daemon library (ADR-0062, ADR-0068, ADR-0072, ADR-0082).

mod access_ports;
mod account_link;
mod clock;
mod cloud_host;
mod computer;
mod conversations_port;
mod core_log_rpc;
mod core_manage;
mod core_probe;
mod daemon;
mod drain;
mod environment_service;
mod explainer_follow_ups;
mod explainer_native;
mod explainer_outbox;
mod files_wiring;
mod foreground;
mod handoff;
mod inbox_wiring;
mod live_preview;
mod notifications_wiring;
mod peer;
mod peer_environment_wiring;
mod relay_channel_keys;
mod relay_link;
mod relay_responder;
mod rpc_auth;
mod rpc_router;
mod rpc_server;
mod runtime_supervisor;
mod session_prompts;
mod snapshot_key_rotation;
mod source_comparison_rpc;
mod source_registry;
mod streams;
mod supervision;
mod supervision_rpc;
#[cfg(test)]
mod test_support;
mod workbench;
mod workbench_wiring;
mod workspace_replica_wiring;

#[cfg(test)]
mod cloud_host_tests;
#[cfg(test)]
mod relay_channel_tests;
#[cfg(test)]
mod secret_redaction_tests;
#[cfg(test)]
mod structured_concurrency_tests;

/// Schema plans of the databases that the Host daemon opens itself.
pub fn schema_plans() -> Vec<sigo_store::SchemaPlan> {
    daemon::owned_stores().map(|store| store.plan).to_vec()
}

/// Every module that the Host daemon can report as degraded by itself. Clients have a name for each
/// of them; `sigo`'s `module_names` test compares the lists.
pub fn supervised_modules() -> Vec<&'static str> {
    ["core", "relay", runtime_supervisor::RUNTIME_MODULE_NAME]
        .into_iter()
        .chain(daemon::owned_stores().map(|store| store.module))
        .chain(
            daemon::SUPERVISED_NON_CORE_STORES
                .iter()
                .map(|&(module, _)| module),
        )
        .collect()
}

pub use core_probe::CoreConfig;
pub use daemon::{
    DaemonOptions, DaemonRestartOutcome, ReplicaCredentialProvider, ReplicaCredentialReader,
    RestartError, RestartReceipt, RunningDaemon, start_daemon, start_daemon_speaking,
};
pub use drain::{DrainConfig, DrainDeadline};
pub use foreground::{
    DegradedProbe, ForegroundFailure, ForegroundFailureKind, ForegroundOutput,
    ForegroundReadyRecord, run_foreground,
};
pub(crate) use workspace_replica_wiring::new_workspace_replica_manager;

#[cfg(test)]
mod tests {
    /// Older peers stop at the Environment hello, with their update action, instead of misreading
    /// terminal records (ADR-0095). Raise both numbers together.
    #[test]
    fn terminal_records_revision_moves_with_the_environment_protocol() {
        assert_eq!(sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS, [3]);
        assert_eq!(sigo_records::records::TERMINAL_RECORDS_VERSION, 10);
    }

    use std::fs;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::environment::v1::{
        DegradedCapabilityCode, HelloRequest, HelloResponse, StatusRequest, environment_service,
    };
    use sigo_rpc::{RpcCallOptions, RpcClient};
    use sigo_types::error::codes;
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use crate::core_probe::CoreConfig;
    use crate::daemon::{DaemonOptions, DaemonRestartOutcome, start_daemon, start_daemon_speaking};
    use crate::peer::PeerCredentials;
    use crate::relay_link::RelayState;
    use crate::relay_responder::serve_mux_session;
    use crate::rpc_router::DaemonRouter;
    use crate::rpc_router::DaemonWiring;
    use sigo_daemon_client::{LocalClientError, LocalDaemonClient, LocalHost};
    use sigo_host_state::{SupervisionRegistry, ensure_private_socket_dir};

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
    async fn daemon_start_to_hello_status_and_diagnostics_work_over_unix_socket() {
        let state = temp_state_dir("sigo-daemon-e2e");
        let started = Instant::now();
        let outcome = start_daemon(DaemonOptions {
            state_dir: state.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            managed: true,
            core_config: CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                sockets: vec![state.join("missing-core.sock")],
            },
            handoff_path: None,
            inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
            remote_updater: None,
        })
        .await;

        let daemon = match outcome {
            DaemonRestartOutcome::Started(d) => d,
            DaemonRestartOutcome::AlreadyRunning(_) => {
                panic!("expected daemon to start, got unexpected outcome: already_running")
            }
            DaemonRestartOutcome::Failed { message, .. } => {
                panic!("expected daemon to start, got unexpected outcome: {message}")
            }
        };

        let client = LocalDaemonClient::connect(&state, Duration::from_secs(2))
            .await
            .unwrap();
        let hello =
            sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
                .hello(
                    &HelloRequest {
                        protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                        app_version: "0.1.0".to_owned(),
                        features: vec!["diagnostics".to_owned()],
                    },
                    RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
        let elapsed = started.elapsed();

        assert_eq!(
            hello.protocol_version,
            sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0]
        );
        assert_eq!(hello.app_version, "0.1.0");
        assert_eq!(hello.features, vec!["diagnostics".to_owned()]);
        assert_eq!(
            hello.daemon.as_ref().unwrap().pid,
            u64::from(std::process::id())
        );
        // Debug build should still be fast; release budget (<= 50 ms) is measured separately.
        assert!(
            elapsed < Duration::from_secs(2),
            "start->hello took {elapsed:?}"
        );

        let status =
            sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
                .status(
                    &StatusRequest {},
                    RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
        assert_eq!(status.link_state, "not_linked");
        assert_eq!(status.workbench_origin, "");

        assert!(LocalHost::account_link(&state).await.is_none());
        let service = sigo_service_client::ServiceOrigin::parse("https://api.sigo.test").unwrap();
        let account = "acct-1".parse().unwrap();
        let origin = LocalHost::reported_environment_origin(&state, &service, &account)
            .await
            .unwrap();
        let timeout = Duration::from_secs(2);
        assert_eq!(
            origin,
            client
                .reported_environment_origin(&service, &account, timeout)
                .await
                .unwrap()
        );
        let other = sigo_service_client::ServiceOrigin::parse("https://other.sigo.test").unwrap();
        assert_ne!(
            origin,
            client
                .reported_environment_origin(&other, &account, timeout)
                .await
                .unwrap()
        );
        assert_ne!(
            origin,
            client
                .reported_environment_origin(&service, &"acct-2".parse().unwrap(), timeout)
                .await
                .unwrap()
        );
        assert!(LocalHost::account_link(&state).await.is_none());

        let diag =
            sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
                .diagnostics(
                    &sigo_protocol::environment::v1::DiagnosticsRequest {},
                    RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
        assert_eq!(
            diag.core.unwrap().state,
            sigo_protocol::environment::v1::CoreHealthState::Unreachable as i32
        );
        assert_eq!(
            diag.relay,
            sigo_protocol::environment::v1::RelayHealthState::Unconfigured as i32
        );

        client.close();
        daemon.stop().await;
        let _ = fs::remove_dir_all(&state);
    }

    /// Web is released before people update their computers (ADR-0098): it asks a computer of the
    /// previous protocol for the workbench only, and needs a refusal that names the update.
    #[tokio::test]
    async fn a_computer_of_the_previous_protocol_names_its_update_and_serves_the_rest() {
        let state = temp_state_dir("sigo-daemon-protocol-1");
        let DaemonRestartOutcome::Started(daemon) = start_daemon_speaking(
            DaemonOptions {
                state_dir: state.clone(),
                app_version: "0.0.1".to_owned(),
                host: "cli".to_owned(),
                managed: true,
                core_config: CoreConfig {
                    source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                    sockets: vec![state.join("missing.sock")],
                },
                handoff_path: None,
                inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
                replica_credential_reader: None,
                remote_updater: None,
            },
            &[1],
        )
        .await
        else {
            panic!("the daemon must start")
        };
        let client = LocalDaemonClient::connect(&state, Duration::from_secs(2))
            .await
            .unwrap();
        let hello = |versions: &[u32]| {
            let request = HelloRequest {
                protocol_versions: versions.to_vec(),
                app_version: "web".to_owned(),
                features: vec![],
            };
            let rpc = client.rpc().clone();
            async move {
                rpc.unary::<HelloRequest, HelloResponse>(
                    environment_service::methods::HELLO,
                    &request,
                    RpcCallOptions::default(),
                )
                .await
            }
        };

        let refused = hello(&[2]).await.unwrap_err();
        assert!(matches!(
            refused,
            sigo_rpc::RpcError::Status { ref domain_code, .. }
                if domain_code == codes::UPDATE_DAEMON
        ));
        // The refusal ends no session: other calls need no hello.
        sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
            .status(
                &StatusRequest {},
                RpcCallOptions {
                    deadline_ms: 2_000,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(hello(&[1]).await.unwrap().protocol_version, 1);

        client.close();
        daemon.stop().await;
        let _ = fs::remove_dir_all(&state);
    }

    #[tokio::test]
    async fn corrupt_non_core_store_degrades_only_that_module_and_daemon_stays_alive() {
        let state = temp_state_dir("sigo-daemon-degraded");
        let corrupt_bots = state.join("bots.sqlite");
        fs::write(&corrupt_bots, b"corrupt-sqlite-bytes-not-a-db").unwrap();

        let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
            state_dir: state.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            managed: true,
            core_config: CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                sockets: vec![state.join("missing.sock")],
            },
            handoff_path: None,
            inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
            remote_updater: None,
        })
        .await
        else {
            panic!("daemon must stay alive when a non-core store is corrupt")
        };

        let client = LocalDaemonClient::connect(&state, Duration::from_secs(2))
            .await
            .unwrap();
        let hello =
            sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
                .hello(
                    &HelloRequest {
                        protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                        app_version: "0.1.0".to_owned(),
                        features: vec![],
                    },
                    RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();

        let degraded = hello
            .degraded
            .iter()
            .find(|d| d.module == "bots_store")
            .expect("bots_store must be reported as degraded in HelloResponse");
        assert_eq!(degraded.code, DegradedCapabilityCode::StoreDegraded as i32);
        assert!(degraded.recovery_action.contains("bots.sqlite"));

        client.close();
        daemon.stop().await;
        let _ = fs::remove_dir_all(&state);
    }

    #[tokio::test]
    async fn non_local_owner_can_call_hello_but_is_rejected_on_privileged_status() {
        let state = temp_state_dir("sigo-daemon-acl");
        let (server_sock, client_sock) = UnixStream::pair().unwrap();

        let server_session = MuxSession::open_local_unix(
            server_sock,
            SessionRole::Responder,
            SessionOptions::default(),
        )
        .unwrap();
        let client_session = MuxSession::open_local_unix(
            client_sock,
            SessionRole::Initiator,
            SessionOptions::default(),
        )
        .unwrap();

        let streams = crate::streams::TerminalStreamManager::new(
            state.clone(),
            CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
                sockets: vec![],
            },
        );
        let access = crate::access_ports::daemon_access(state.clone());
        let inbox_stack = crate::inbox_wiring::wire_inbox_default(
            "env-test".parse().unwrap(),
            "This computer".to_owned(),
            &state,
            &streams,
            SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            access.clone(),
            tokio::sync::watch::channel(false).1,
            tokio_util::task::TaskTracker::new(),
        );
        let agents = inbox_stack.agents;
        let inbox = inbox_stack.inbox;
        let notifications = inbox_stack.notifications;
        let operation_approvals = inbox_stack.operation_approvals;
        let wb_config = crate::workbench_wiring::workbench_config(
            &state,
            &streams,
            &agents,
            tokio_util::task::TaskTracker::new(),
            false,
        );
        let (layout, terminal_directory, worktree) =
            crate::workbench_wiring::build_managers(wb_config, &streams);
        let rpc_state = Arc::new(DaemonWiring {
            state_dir: state.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
            features: vec![],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test".parse().unwrap(),
                tokio_util::task::TaskTracker::new(),
            ),
            streams,
            agents,
            inbox,
            operation_approvals,
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::new_workspace_replica_manager(&state, None),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state.clone(),
                    "env-test".parse().unwrap(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            remote_updater: None,
            claude_home: sigo_conversations::resolve_claude_home(),
            explainer_outbox: Arc::new(std::sync::OnceLock::new()),
            follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
        });

        let foreign_peer = PeerCredentials {
            uid: 999_999,
            pid: 12345,
            start_time_us: 1,
            is_local_owner: false,
            origin: crate::peer::PeerOrigin::UnixSocket,
        };

        let (_disconnect_tx, disconnect_rx) = tokio::sync::watch::channel(false);
        let dispatch = tokio::spawn(serve_mux_session(
            server_session,
            DaemonRouter::new(&rpc_state),
            foreign_peer,
            disconnect_rx,
        ));

        let client = RpcClient::new(client_session);
        let hello: HelloResponse = client
            .unary(
                environment_service::methods::HELLO,
                &HelloRequest {
                    protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                    app_version: "0.1.0".to_owned(),
                    features: vec![],
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(
            hello.protocol_version,
            sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0]
        );

        let status_err = client
            .unary::<StatusRequest, sigo_protocol::environment::v1::StatusResponse>(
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

        // Also confirm LocalClientError mapping works for missing socket.
        let missing_err = LocalDaemonClient::connect(&state, Duration::from_millis(200))
            .await
            .err()
            .unwrap();
        assert!(matches!(missing_err, LocalClientError::Permissions(_)));

        dispatch.abort();
        let _ = fs::remove_dir_all(&state);
    }
}

//! Resident Rust Host daemon library (ADR-0062, ADR-0068, ADR-0072).

#![forbid(unsafe_code)]

pub mod access;
pub mod account_link;
pub mod agent_context;
pub mod agents;
pub mod chat_bridge;
pub mod clock;
pub mod cloud_host;
pub mod computer;
pub mod conversations;
pub mod core_manage;
pub mod core_probe;
pub mod daemon;
mod diff_support;
pub mod environment_projection;
pub mod environment_service;
pub mod explainer_follow_ups;
mod explainer_native;
mod files_wiring;
pub mod git_support;
pub use files_wiring::new_files_manager;
pub mod explainer_outbox;
pub mod explainer_sources;
pub mod handoff;
pub mod layout;
pub mod live_preview;
pub mod loopback;
pub mod notifications;
pub mod operation_approvals;
pub mod peer;
pub mod relay_link;
pub mod relay_responder;
pub mod remote_computer;
pub mod resume_ring;
pub mod rpc_auth;
pub mod rpc_router;
pub mod rpc_server;
pub mod runtime_supervisor;
mod source_comparison_rpc;
pub mod streams;
pub mod terminal_directory;
pub mod terminal_images;
#[cfg(test)]
mod test_support;
pub mod workbench;
pub mod workspace_replica;
pub mod worktree;

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::environment::v1::{
        DegradedCapabilityCode, HelloRequest, HelloResponse, StatusRequest, environment_service,
    };
    use sigo_rpc::RpcClient;
    use sigo_types::error::codes;
    use tokio::net::UnixStream;
    use uuid::Uuid;

    use crate::core_probe::CoreConfig;
    use crate::daemon::{DaemonOptions, StartOutcome, start_daemon};
    use crate::peer::PeerCredentials;
    use crate::relay_link::RelayState;
    use crate::relay_responder::serve_mux_session;
    use crate::rpc_router::DaemonRouter;
    use crate::rpc_server::DaemonRpcState;
    use sigo_host_core::{
        LocalClientError, LocalDaemonClient, SupervisionRegistry, ensure_private_socket_dir,
    };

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
            port: 0,
            managed: true,
            core_config: CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                sockets: vec![state.join("missing-core.sock")],
            },
            handoff_path: None,
            inbox_snooze_ms: crate::agents::inbox_store::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
        })
        .await;

        let daemon = match outcome {
            StartOutcome::Started(d) => d,
            other => panic!(
                "expected daemon to start, got unexpected outcome: {}",
                match other {
                    StartOutcome::AlreadyRunning(_) => "already_running",
                    StartOutcome::Failed { message, .. } => Box::leak(message.into_boxed_str()),
                    StartOutcome::Started(_) => unreachable!(),
                }
            ),
        };

        let client = LocalDaemonClient::connect(&state, Duration::from_secs(2))
            .await
            .unwrap();
        let hello = client
            .hello(
                "0.1.0",
                vec!["diagnostics".to_owned()],
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        let elapsed = started.elapsed();

        assert_eq!(hello.protocol_version, 1);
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

        let status = client.status(Duration::from_secs(2)).await.unwrap();
        assert_eq!(status.link_state, "not_linked");
        assert_eq!(status.workbench_origin, daemon.origin);

        let diag = client.diagnostics(Duration::from_secs(2)).await.unwrap();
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

    #[tokio::test]
    async fn corrupt_non_core_store_degrades_only_that_module_and_daemon_stays_alive() {
        let state = temp_state_dir("sigo-daemon-degraded");
        let corrupt_bots = state.join("bots.sqlite");
        fs::write(&corrupt_bots, b"corrupt-sqlite-bytes-not-a-db").unwrap();

        let daemon = match start_daemon(DaemonOptions {
            state_dir: state.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            port: 0,
            managed: true,
            core_config: CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Explicit,
                sockets: vec![state.join("missing.sock")],
            },
            handoff_path: None,
            inbox_snooze_ms: crate::agents::inbox_store::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
        })
        .await
        {
            StartOutcome::Started(d) => d,
            _ => panic!("daemon must stay alive when a non-core store is corrupt"),
        };

        let client = LocalDaemonClient::connect(&state, Duration::from_secs(2))
            .await
            .unwrap();
        let hello = client
            .hello("0.1.0", vec![], Duration::from_secs(2))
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
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state.clone(),
            CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
                sockets: vec![],
            },
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            &state,
            "env-test".to_owned(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let access = crate::access::AccessManager::new(state.clone());
        let handoff = crate::notifications::handoff::DesktopHandoffTracker::new(
            "env-test".to_owned(),
            agents.clone(),
            streams.clone(),
        );
        let notifications = crate::notifications::NotificationsManager::new(
            state.clone(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            handoff,
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let (_shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
        let operation_approvals = crate::operation_approvals::OperationApprovals::new(
            state.clone(),
            streams.clone(),
            shutdown_rx,
        );
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state.clone(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        let rpc_state = Arc::new(DaemonRpcState {
            state_dir: state.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec![],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config: CoreConfig {
                source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
                sockets: vec![],
            },
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
            files: crate::files_wiring::new_files_manager(
                &streams,
                &agents,
                "env-test",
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
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state.clone(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state.clone(),
                    "env-test".to_owned(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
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
            DaemonRouter::new(rpc_state),
            foreign_peer,
            disconnect_rx,
        ));

        let client = RpcClient::new(client_session);
        let hello: HelloResponse = client
            .unary(
                environment_service::methods::HELLO,
                &HelloRequest {
                    protocol_versions: vec![1],
                    app_version: "0.1.0".to_owned(),
                    features: vec![],
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(hello.protocol_version, 1);

        let status_err = client
            .unary::<StatusRequest, sigo_protocol::environment::v1::StatusResponse>(
                environment_service::methods::STATUS,
                &StatusRequest {},
                Default::default(),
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

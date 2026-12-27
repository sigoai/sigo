//! End-to-end authorization through the daemon's generated Core management router.
use crate::streams::TerminalStreamManager;
use sigo_environment::{CoreConfig, CoreManager};
use sigo_host_state::{SupervisionRegistry, ensure_private_socket_dir};
use sigo_protocol::environment::v1::CoreSourceKind as WireSourceKind;
use std::{fs, path::PathBuf, sync::Arc};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

#[tokio::test]
async fn core_management_rpcs_enforce_local_owner_and_reject_trusted_devices() {
    use prost::Message;
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::environment::v1::{
        CoreManagementServiceClient, CorePowerEventKind, CorePowerState, CoreSelectOutcome,
        GetAccountLinkStatusRequest, GetCoreLogRequest, GetCoreStateRequest,
        GetHostDaemonStatusRequest, GetLocalEnvironmentRequest,
        GetReportedEnvironmentOriginRequest, LinkAccountRequest, ReportCorePowerRequest,
        SelectCoreRequest, core_management_service::methods as core_methods,
    };
    use sigo_rpc::{RpcCallOptions, RpcClient, StatusCode};
    use sigo_types::error::codes;
    use tokio::net::UnixStream;

    let dir = temp_dir("sigo-core-rpc-acl");
    let core_config = CoreConfig {
        source: WireSourceKind::Explicit,
        sockets: vec![dir.join("missing.sock")],
    };
    let supervision = SupervisionRegistry::new();
    let relay_state = sigo_relay_host::RelayState::new();
    let shutdown_rx = CancellationToken::new();
    let core_manager = CoreManager::new(dir.clone(), &core_config, supervision.clone());
    let account_linker =
        sigo_environment::AccountLinker::new(dir.clone(), relay_state.clone(), shutdown_rx.clone());
    let streams = TerminalStreamManager::with_services(
        dir.clone(),
        core_config.clone(),
        core_manager,
        account_linker,
        &shutdown_rx,
    );
    let router = Arc::new(crate::test_support::test_router(
        &dir,
        &streams.local_environment_id().await,
        &streams,
        supervision,
        &[],
        false,
        None,
    ));

    let all_methods: &[(&str, Vec<u8>)] = &[
        (
            core_methods::GET_LOCAL_ENVIRONMENT,
            GetLocalEnvironmentRequest {}.encode_to_vec(),
        ),
        (
            core_methods::GET_ACCOUNT_LINK_STATUS,
            GetAccountLinkStatusRequest {}.encode_to_vec(),
        ),
        (
            core_methods::GET_REPORTED_ENVIRONMENT_ORIGIN,
            GetReportedEnvironmentOriginRequest {
                service: "https://api.sigo.test".into(),
                account_id: "acct-1".into(),
            }
            .encode_to_vec(),
        ),
        (
            core_methods::LINK_ACCOUNT,
            LinkAccountRequest {
                service: "http://127.0.0.1:9".to_owned(),
                bearer: None,
                replaces: None,
            }
            .encode_to_vec(),
        ),
        (
            core_methods::GET_CORE_STATE,
            GetCoreStateRequest {}.encode_to_vec(),
        ),
        (
            core_methods::SELECT_CORE,
            SelectCoreRequest {
                socket: "/tmp/test.sock".to_owned(),
            }
            .encode_to_vec(),
        ),
        (
            core_methods::GET_CORE_LOG,
            GetCoreLogRequest {}.encode_to_vec(),
        ),
        (
            core_methods::REPORT_CORE_POWER,
            ReportCorePowerRequest {
                event: CorePowerEventKind::Suspend as i32,
                at_ms: 1000,
            }
            .encode_to_vec(),
        ),
        (
            core_methods::GET_HOST_DAEMON_STATUS,
            GetHostDaemonStatusRequest {}.encode_to_vec(),
        ),
    ];

    // 1. Remote Trusted device (`SessionCaller::Relay`) must be rejected with
    //    PermissionDenied + domain_code `owner_only` on all CoreManagement RPCs.
    {
        let (client_io, server_io) = UnixStream::pair().unwrap();
        let client_session = MuxSession::open_local(
            sigo_channel::carrier::unix_stream_carrier(client_io, 65_536).unwrap(),
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let server_session = MuxSession::open_local(
            sigo_channel::carrier::unix_stream_carrier(server_io, 65_536).unwrap(),
            SessionRole::Responder,
            SessionOptions::default(),
        );
        let (relay_ctx, _logout_rx, _rev_rx) = sigo_access::RelayDeviceContext::new(
            "4444444444444444444444444444444444444444444444444444444444444444"
                .parse()
                .unwrap(),
            [0x04; sigo_channel::limits::POINT_SIZE],
            "env-key".to_owned(),
            None,
            None,
            None,
        );
        let caller = sigo_access::SessionCaller::Relay(relay_ctx);
        let r = Arc::clone(&router);
        let srv_task = tokio::spawn(async move {
            while let Some(stream) = server_session.accept_stream().await {
                let (r, c) = (Arc::clone(&r), caller.clone());
                tokio::spawn(async move {
                    r.dispatch_stream(stream, &c).await;
                });
            }
        });

        let rpc = RpcClient::new(client_session.clone());
        for (method, payload) in all_methods {
            let err = rpc
                .unary_bytes(*method, payload.clone(), RpcCallOptions::default())
                .await
                .unwrap_err();
            match err {
                sigo_rpc::RpcError::Status {
                    status,
                    domain_code,
                    ..
                } => {
                    assert_eq!(
                        status,
                        StatusCode::PermissionDenied as i32,
                        "method {method}"
                    );
                    assert_eq!(domain_code, codes::OWNER_ONLY, "method {method}");
                }
                other => panic!("expected PermissionDenied for {method}, got {other:?}"),
            }
        }
        client_session.close("done");
        srv_task.abort();
    }

    // 2. Local owner (`SessionCaller::Local` with `is_local_owner == true`) succeeds on local-only RPCs.
    {
        let (client_io, server_io) = UnixStream::pair().unwrap();
        let client_session = MuxSession::open_local(
            sigo_channel::carrier::unix_stream_carrier(client_io, 65_536).unwrap(),
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let server_session = MuxSession::open_local(
            sigo_channel::carrier::unix_stream_carrier(server_io, 65_536).unwrap(),
            SessionRole::Responder,
            SessionOptions::default(),
        );
        let local_peer = crate::peer::PeerCredentials {
            uid: sigo_platform::host::effective_user_id(),
            pid: std::process::id(),
            start_time_us: 1,
            is_local_owner: true,
            origin: crate::peer::PeerOrigin::UnixSocket,
        };
        let caller = sigo_access::SessionCaller::Local(local_peer);
        let r = Arc::clone(&router);
        let srv_task = tokio::spawn(async move {
            while let Some(stream) = server_session.accept_stream().await {
                let (r, c) = (Arc::clone(&r), caller.clone());
                tokio::spawn(async move {
                    r.dispatch_stream(stream, &c).await;
                });
            }
        });

        let core_client = CoreManagementServiceClient::new(RpcClient::new(client_session.clone()));
        let env_resp = core_client
            .get_local_environment(&GetLocalEnvironmentRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert_ne!(env_resp.id, "");

        let status_resp = core_client
            .get_host_daemon_status(&GetHostDaemonStatusRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert_eq!(status_resp.pid, u64::from(crate::test_support::TEST_PID));
        assert_eq!(status_resp.host, "cli");

        let report = core_client
            .get_core_state(&GetCoreStateRequest {}, RpcCallOptions::default())
            .await
            .unwrap()
            .current
            .unwrap();
        assert_eq!(report.state, "unreachable");
        assert_eq!(report.core_ids, Vec::<String>::new());
        let source = report.source.unwrap();
        assert_eq!(source.kind, "explicit");
        assert_eq!(
            source.sockets,
            vec![dir.join("missing.sock").to_string_lossy()]
        );

        let selection = core_client
            .select_core(
                &SelectCoreRequest {
                    socket: "/tmp/test.sock".into(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(selection.outcome, CoreSelectOutcome::Explicit as i32);

        let power = core_client
            .report_core_power(
                &ReportCorePowerRequest {
                    event: CorePowerEventKind::Suspend as i32,
                    at_ms: 1000,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(power.ok);
        assert_eq!(power.state, CorePowerState::Suspended as i32);
        let log = core_client
            .get_core_log(&GetCoreLogRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(
            log.entries
                .iter()
                .any(|entry| entry.code.as_deref() == Some("power_suspend"))
        );

        for (service, account) in [("invalid", "acct-1"), ("https://api.sigo.test", "")] {
            let error = core_client
                .get_reported_environment_origin(
                    &GetReportedEnvironmentOriginRequest {
                        service: service.into(),
                        account_id: account.into(),
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap_err();
            assert!(
                matches!(error, sigo_rpc::RpcError::Status { domain_code, .. } if domain_code == codes::INVALID_REQUEST)
            );
        }

        client_session.close("done");
        srv_task.abort();
    }

    let _ = fs::remove_dir_all(&dir);
}

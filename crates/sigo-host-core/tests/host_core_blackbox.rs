use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use prost::Message;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_host_core::{
    DAEMON_SOCKET_FILE, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, DaemonExitClass,
    DegradedCode, LOCAL_OWNER_KEY_FILE, LOCAL_TOKEN_TTL_MS, LocalClientError, LocalDaemonClient,
    LocalOwnerAuth, LogRotationConfig, RuntimeStoreTransaction, RuntimeVersion,
    STARTUP_HEALTH_FILE, ServiceController, ServiceManagerKind, ServiceRegistration, ServiceState,
    StartupHealth, SupervisionRegistry, build_daemon_subscriber, daemon_log_path,
    degraded_code_str, ensure_private_socket_dir, has_remote_updater, inspect_native_socket,
    installed_runtime_version, is_valid_version_link, load_or_create_local_owner_secret,
    noop_platform_verifier, read_daemon_log_tail, read_local_owner_info, read_startup_health,
    record_startup_failure, record_startup_serving, register_remote_updater,
    resolve_runtime_store_web_assets_in, resolve_socket_endpoint, stage_bundled_release,
    startup_retry_delay_ms_with_bounds,
};
#[cfg(unix)]
use sigo_platform::service::{FakeServiceManager, ServiceAction};
use sigo_protocol::environment::v1::{PingResponse, environment_service};
use sigo_rpc::{Trailer, decode_open_header, encode_message_frame, encode_trailer_frame};
use tokio::net::UnixListener;
use tracing::subscriber::with_default;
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

#[test]
fn paths_health_and_supervision_work_through_public_facade() {
    let dir = temp_dir("sigo-hc-paths");

    let endpoint = resolve_socket_endpoint(&dir).unwrap();
    assert!(!endpoint.is_fallback);
    assert!(endpoint.path.ends_with(DAEMON_SOCKET_FILE));
    assert!(inspect_native_socket(&dir).is_err());

    // Startup health tracks failure streak, keeps 0600 permissions, and resets on serving.
    assert_eq!(read_startup_health(&dir).unwrap(), None);
    let fail1 =
        record_startup_failure(&dir, "1.2.3", Some("store_corrupt"), "bad db", 1_000).unwrap();
    assert!(matches!(
        fail1,
        StartupHealth::Failed {
            consecutive_failures: 1,
            first_failure_at: 1_000,
            last_failure_at: 1_000,
            ..
        }
    ));
    let fail2 =
        record_startup_failure(&dir, "1.2.3", Some("store_corrupt"), "bad db", 5_000).unwrap();
    assert!(matches!(
        fail2,
        StartupHealth::Failed {
            consecutive_failures: 2,
            first_failure_at: 1_000,
            last_failure_at: 5_000,
            ..
        }
    ));
    #[cfg(unix)]
    {
        let mode = fs::metadata(dir.join(STARTUP_HEALTH_FILE))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }
    record_startup_serving(&dir, "1.2.3", 9_000).unwrap();
    assert!(matches!(
        read_startup_health(&dir).unwrap(),
        Some(StartupHealth::Serving { since: 9_000, .. })
    ));

    assert_eq!(
        startup_retry_delay_ms_with_bounds(2, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
        10_000
    );
    assert_eq!(DaemonExitClass::CleanShutdown.exit_code(), 0);
    assert_eq!(DaemonExitClass::UsageError.exit_code(), 2);
    assert!(RuntimeVersion::is_downgrade(
        RuntimeVersion::parse("1.0.0").unwrap(),
        RuntimeVersion::parse("1.1.0").unwrap(),
    ));

    // Supervision isolates errors and panics per module.
    let supervision = SupervisionRegistry::new();
    let failed: Option<()> =
        supervision.supervise_sync("store", DegradedCode::StoreDegraded, "sigo doctor", || {
            Err("io failure")
        });
    assert!(failed.is_none());
    let panicked: Option<()> = supervision.supervise_sync(
        "watcher",
        DegradedCode::WatcherDegraded,
        "sigo daemon restart",
        || -> Result<(), &str> { panic!("boom") },
    );
    assert!(panicked.is_none());
    let snap = supervision.snapshot();
    assert_eq!(snap.len(), 2);
    assert_eq!(degraded_code_str(snap[0].code), "store_degraded");
    supervision.recover("store");
    assert!(!supervision.is_degraded("store"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn local_owner_auth_web_assets_and_redacting_logs_work_through_public_facade() {
    let dir = temp_dir("sigo-hc-owner");
    let secret = load_or_create_local_owner_secret(&dir).unwrap();
    assert!(dir.join(LOCAL_OWNER_KEY_FILE).is_file());

    let auth = LocalOwnerAuth::new(dir.clone(), secret).unwrap();
    auth.publish("http://127.0.0.1:41234").unwrap();
    let info = read_local_owner_info(&dir).unwrap();
    assert_eq!(info.origin, "http://127.0.0.1:41234");

    let now = 1_760_000_000_000u64;
    let token = auth.issue_token(now);
    let session = auth.redeem(token.expose_secret(), now + 500).unwrap();
    assert!(auth.redeem(token.expose_secret(), now + 501).is_none());
    let expired = auth.issue_token(now - LOCAL_TOKEN_TTL_MS - 1_000);
    assert!(auth.redeem(expired.expose_secret(), now).is_none());
    let cookie = format!("{}={}", auth.cookie_name(), session.expose_secret());
    assert!(auth.verify_cookie(Some(&cookie)).is_some());
    auth.close();
    assert!(read_local_owner_info(&dir).is_none());

    // Web assets resolution ignores legacy layout and resolves canonical runtime store.
    let runtime_root = dir.join("runtime-store");
    let version_web = runtime_root.join("versions/1.0.0/web");
    fs::create_dir_all(&version_web).unwrap();
    fs::write(version_web.join("index.html"), "<html>ok</html>").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        runtime_root.join("versions/1.0.0"),
        runtime_root.join("current"),
    )
    .unwrap();
    let resolved = resolve_runtime_store_web_assets_in(&dir, Some(&runtime_root)).unwrap();
    assert_eq!(resolved, runtime_root.join("current/web"));

    // Rotating redacting log writer strips secrets at the sink boundary.
    let subscriber =
        build_daemon_subscriber(LogRotationConfig::for_state_dir(&dir), Some("info")).unwrap();
    with_default(subscriber, || {
        tracing::info!(
            "auth header Authorization: Bearer super-secret-token-12345 pat=sigo_pat_abcd1234"
        );
    });
    assert!(daemon_log_path(&dir).is_file());
    let tail = read_daemon_log_tail(&dir, 10).unwrap();
    assert!(!tail.contains("super-secret-token-12345"), "{tail}");
    assert!(!tail.contains("sigo_pat_abcd1234"), "{tail}");
    assert!(tail.contains("[REDACTED]"), "{tail}");

    let _ = fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn os_service_facade_drives_fake_service_manager_end_to_end() {
    let root = temp_dir("sigo-hc-svc");
    let home = root.join("home");
    let state = root.join("state");
    ensure_private_socket_dir(&home).unwrap();
    ensure_private_socket_dir(&state).unwrap();

    // Populate a valid staged executable in <home>/.sigo-host/runtime/versions/1.0.0/sigo.
    let runtime_root = home.join(".sigo-host/runtime");
    let v1_dir = runtime_root.join("versions/1.0.0");
    fs::create_dir_all(&v1_dir).unwrap();
    let exe = v1_dir.join("sigo");
    fs::write(&exe, b"#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
    std::os::unix::fs::symlink("versions/1.0.0", runtime_root.join("current")).unwrap();

    // Seed a legacy sh.sigo.daemon.* plist to verify idempotent cleanup on install.
    let launch_agents = home.join("Library/LaunchAgents");
    fs::create_dir_all(&launch_agents).unwrap();
    let legacy_plist = launch_agents.join("sh.sigo.daemon.legacy123.plist");
    fs::write(&legacy_plist, "<plist/>").unwrap();

    let reg = ServiceRegistration {
        home,
        state_directory: state.clone(),
        label: "sh.sigo.host.test.unit".to_owned(),
        definition: launch_agents.join("sh.sigo.host.test.unit.plist"),
        log_file: state.join("logs/sh.sigo.host.test.unit.log"),
        manager: ServiceManagerKind::Launchd,
        service_origin: "https://api.sigo.test".to_owned(),
    };

    // Unsigned binary is rejected before writing definition.
    let rejecting = FakeServiceManager::rejecting_signatures();
    assert!(
        ServiceController::with_manager(&reg, &rejecting)
            .install()
            .is_err()
    );
    assert!(!reg.definition.exists());

    // Signed binary installs definition, removes legacy service, and registers unit.
    let fake = FakeServiceManager::default();
    let controller = ServiceController::with_manager(&reg, &fake);
    let outcome = controller.install().unwrap();
    assert_eq!(outcome.status.state, ServiceState::Running);
    assert_eq!(outcome.status.pid, Some(std::process::id()));
    assert_eq!(
        outcome.removed_legacy_services,
        vec!["sh.sigo.daemon.legacy123".to_owned()]
    );
    assert!(reg.definition.is_file());
    assert!(!legacy_plist.exists());

    controller.restart().unwrap();
    let stopped = controller.stop().unwrap();
    assert_eq!(stopped.state, ServiceState::Stopped);
    let started = controller.start().unwrap();
    assert_eq!(started.state, ServiceState::Running);

    fake.refuse(ServiceAction::Stop);
    assert!(controller.stop().is_err());
    let uninstalled = controller.uninstall().unwrap();
    assert!(!uninstalled.installed);
    assert_eq!(uninstalled.state, ServiceState::NotInstalled);

    let calls = fake.calls();
    assert!(calls.iter().any(|c| c.starts_with("register ")));
    assert!(calls.iter().any(|c| c.starts_with("restart ")));
    assert!(calls.iter().any(|c| c.starts_with("stop ")));
    assert!(calls.iter().any(|c| c.starts_with("start ")));
    assert!(calls.iter().any(|c| c.starts_with("unregister ")));

    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[tokio::test]
async fn local_daemon_client_connects_over_unix_socket_and_executes_ping() {
    let dir = temp_dir("sigo-hc-client");

    // Missing socket reports permission/missing error cleanly.
    let missing = LocalDaemonClient::connect(&dir, Duration::from_millis(200))
        .await
        .err()
        .unwrap();
    assert!(matches!(missing, LocalClientError::Permissions(_)));

    let sock_path = dir.join(DAEMON_SOCKET_FILE);
    let listener = UnixListener::bind(&sock_path).unwrap();
    fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600)).unwrap();

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let session =
            MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())
                .unwrap();
        let rpc_stream = session.accept_stream().await.unwrap();
        let header = decode_open_header(&rpc_stream.options().metadata).unwrap();
        assert_eq!(header.method, environment_service::methods::PING);
        let _req_frame = rpc_stream.recv().await.unwrap();

        let body = PingResponse {}.encode_to_vec();
        rpc_stream.send(encode_message_frame(&body)).await.unwrap();
        rpc_stream
            .send(encode_trailer_frame(&Trailer::ok()))
            .await
            .unwrap();
        rpc_stream.close();
    });

    let client = LocalDaemonClient::connect(&dir, Duration::from_secs(2))
        .await
        .unwrap();
    let _pong = client.ping(Duration::from_secs(2)).await.unwrap();
    client.close();
    server.await.unwrap();

    let _ = fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn updater_primitives_stage_release_and_manage_remote_updater_guard() {
    let root = temp_dir("sigo-hc-updater");
    let home = root.join("home");
    let state = root.join("state");
    ensure_private_socket_dir(&home).unwrap();
    ensure_private_socket_dir(&state).unwrap();

    assert!(is_valid_version_link("versions/1.2.3"));
    assert!(!is_valid_version_link("../1.2.3"));
    assert_eq!(installed_runtime_version(&home), None);

    let src_exe = root.join("sigo-src");
    fs::write(&src_exe, b"#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&src_exe, fs::Permissions::from_mode(0o700)).unwrap();

    let tx = RuntimeStoreTransaction::acquire(&home).unwrap();
    let staged =
        stage_bundled_release(&tx, "1.2.3", &src_exe, None, &noop_platform_verifier()).unwrap();
    assert!(staged.is_file());
    tx.swap_current_link("versions/1.2.3").unwrap();
    drop(tx);

    assert_eq!(
        installed_runtime_version(&home).map(|v| v.to_string()),
        Some("1.2.3".to_owned())
    );

    assert!(!has_remote_updater(&state));
    let guard = register_remote_updater(&state, Arc::new(|_| Box::pin(async { Ok(()) })));
    assert!(has_remote_updater(&state));
    drop(guard);
    assert!(!has_remote_updater(&state));

    let _ = fs::remove_dir_all(&root);
}

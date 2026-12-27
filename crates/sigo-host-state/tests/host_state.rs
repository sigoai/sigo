use sigo_host_state::{
    DAEMON_SOCKET_FILE, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, DaemonExitClass,
    DegradedCode, RuntimeVersion, STARTUP_HEALTH_FILE, StartupHealth, SupervisionRegistry,
    degraded_code_str, ensure_private_socket_dir, inspect_native_socket, read_startup_health,
    record_startup_failure, record_startup_serving, resolve_socket_endpoint,
    startup_retry_delay_ms_with_bounds,
};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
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
    let health_path = dir.join(STARTUP_HEALTH_FILE);
    fs::write(
        &health_path,
        r#"{"outcome":"serving","schemaVersion":2,"version":"1.2.3","since":0}"#,
    )
    .unwrap();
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
    assert_eq!(
        fs::read_to_string(&health_path).unwrap(),
        r#"{"outcome":"failed","schemaVersion":1,"version":"1.2.3","code":"store_corrupt","message":"bad db","consecutiveFailures":1,"firstFailureAt":1000,"lastFailureAt":1000}"#
    );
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
    assert_eq!(degraded_code_str(snap[0].code as i32), "store_degraded");
    assert_eq!(degraded_code_str(99), "degraded");
    supervision.recover("store");
    assert!(!supervision.is_degraded("store"));

    let _ = fs::remove_dir_all(&dir);
}

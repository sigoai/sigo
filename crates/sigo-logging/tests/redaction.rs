use std::fs;
use std::path::PathBuf;

use sigo_logging::{
    LogRotationConfig, build_daemon_subscriber, daemon_log_path, read_daemon_log_tail,
};
use tracing::subscriber::with_default;
use uuid::Uuid;

#[test]
fn redacting_logs_work_through_public_facade() {
    let dir = PathBuf::from("/tmp").join(format!("sigo-log-owner-{}", Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    }

    // Rotating redacting log writer strips secrets at the sink boundary.
    let subscriber =
        build_daemon_subscriber(LogRotationConfig::for_state_dir(&dir), Some("info")).unwrap();
    let bearer = "super-secret-token-12345";
    with_default(subscriber, || {
        tracing::info!("auth header Authorization: Bearer {bearer} pat=sigo_pat_abcd1234");
    });
    assert!(daemon_log_path(&dir).is_file());
    let tail = read_daemon_log_tail(&dir, 10).unwrap();
    assert!(!tail.contains(bearer), "{tail}");
    assert!(!tail.contains("sigo_pat_abcd1234"), "{tail}");
    assert!(tail.contains("[REDACTED]"), "{tail}");

    let _ = fs::remove_dir_all(&dir);
}

//! Device revocation through the Host's real Access and Runtime services.
use sigo_runtime_supervisor::{RuntimeSupervisor, rotate_snapshot_keys};
use tokio_util::sync::CancellationToken;

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::Duration;

use sigo_access::DeviceId;
use sigo_host_state::SupervisionRegistry;
use sigo_protocol::runtime::v1::RuntimeStateSnapshot;
use sigo_protocol::runtime_state::write_runtime_state;

use crate::access_ports::daemon_access;
use crate::test_support::trust_device;
use sigo_runtime_supervisor::RuntimeSupervisorConfig;

/// Revokes a device and reports whether the Runtime executable was started for it.
async fn revocation_starts_runtime(state_dir: &Path, device: char, wait: Duration) -> bool {
    let started = state_dir.join("started");
    let executable = state_dir.join("runtime");
    let script = format!("#!/bin/sh\ntouch '{}'\n", started.display());
    fs::write(&executable, script).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let mut config =
        RuntimeSupervisorConfig::from_env(state_dir.to_path_buf(), "env-test".parse().unwrap());
    config.executable = Some(executable);
    let access = daemon_access(state_dir);
    let device = DeviceId::try_from(device.to_string().repeat(64)).unwrap();
    trust_device(state_dir, &access, &device).await;
    let stop = CancellationToken::new();
    let shutdown = stop.clone();
    let rotation = tokio::spawn(rotate_snapshot_keys(
        access.clone(),
        RuntimeSupervisor::new(config, SupervisionRegistry::new()),
        state_dir.to_path_buf(),
        shutdown,
    ));
    tokio::task::yield_now().await;
    assert!(access.revoke_known_device(&device).unwrap());
    let seen = tokio::time::timeout(wait, async {
        while !started.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .is_ok();
    stop.cancel();
    rotation.abort();
    seen
}

#[tokio::test]
async fn a_revocation_starts_the_runtime_only_when_there_are_bots() {
    let dir = std::env::temp_dir().join(format!("sigo-key-rotation-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    assert!(!revocation_starts_runtime(&dir, 'a', Duration::from_millis(300)).await);

    let snapshot = RuntimeStateSnapshot {
        revision: 1,
        has_configured_work: true,
        ..Default::default()
    };
    write_runtime_state(&dir, &snapshot, None).unwrap();
    assert!(revocation_starts_runtime(&dir, 'b', Duration::from_secs(10)).await);
    let _ = fs::remove_dir_all(&dir);
}

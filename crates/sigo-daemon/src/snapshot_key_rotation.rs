//! Wakes the Runtime after a revocation, so it replaces the snapshot key that the revoked device holds
//! and uploads the Bot snapshots again under the new one.

use std::path::PathBuf;

use sigo_access::{AccessEvent, AccessManager};
use tokio::sync::{broadcast, watch};

use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeWakeSource};
use sigo_runtime_supervisor::has_configured_work;

/// Runs until `shutdown`. A revocation that this loop misses, for example one made while the daemon
/// was stopped, takes effect when the Runtime starts next and before it uploads anything.
pub(crate) async fn run(
    access: AccessManager,
    runtime: RuntimeSupervisor,
    state_dir: PathBuf,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut events = access.subscribe_events();
    loop {
        let event = tokio::select! {
            biased;
            _ = shutdown.wait_for(|stop| *stop) => return,
            event = events.recv() => event,
        };
        match event {
            Ok(AccessEvent::DeviceRevoked(_)) | Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => return,
        }
        // Without a Bot there is no snapshot to protect.
        if !has_configured_work(&state_dir) {
            continue;
        }
        if let Err(error) = runtime.wake(RuntimeWakeSource::Request, None).await {
            tracing::warn!(
                %error,
                "The Runtime did not start to replace the Bot snapshot key"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::Path;
    use std::time::Duration;

    use sigo_access::DeviceId;
    use sigo_host_state::SupervisionRegistry;
    use sigo_protocol::runtime::v1::RuntimeStateSnapshot;
    use sigo_protocol::runtime_state::write_runtime_state;

    use super::*;
    use crate::access_ports::daemon_access;
    use crate::runtime_supervisor::RuntimeSupervisorConfig;
    use crate::test_support::trust_device;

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
        let (stop, shutdown) = watch::channel(false);
        let rotation = tokio::spawn(run(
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
        stop.send(true).unwrap();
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
}

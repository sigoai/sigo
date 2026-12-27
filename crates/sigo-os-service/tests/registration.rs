#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use sigo_host_state::ensure_private_socket_dir;
use sigo_os_service::{ServiceController, ServiceManagerKind, ServiceRegistration, ServiceState};
use sigo_platform::service::{FakeServiceManager, ServiceAction};

fn temp_dir(prefix: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&path).unwrap();
    path
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the registration lock port can fail"
)]
fn lock(path: &Path) -> Result<Box<dyn Send>, sigo_types::RegistrationLockError> {
    assert!(path.ends_with(".sigo-host/daemon-registration.lock"));
    Ok(Box::new(()))
}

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
        ServiceController::with_manager(&reg, &rejecting, lock)
            .install()
            .is_err()
    );
    assert!(!reg.definition.exists());

    // Signed binary installs definition, removes legacy service, and registers unit.
    let fake = FakeServiceManager::default();
    let controller = ServiceController::with_manager(&reg, &fake, lock);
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
    assert_eq!(stopped.state, ServiceState::TurnedOff);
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

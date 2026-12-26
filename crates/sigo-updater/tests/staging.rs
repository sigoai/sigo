#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use sigo_host_state::ensure_private_socket_dir;
use sigo_os_service::installed_runtime_version;
use sigo_updater::{
    RuntimeStoreTransaction, is_valid_version_link, noop_platform_verifier, stage_bundled_release,
};

fn temp_dir(prefix: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&path).unwrap();
    path
}

#[test]
fn updater_primitives_stage_release_and_select_runtime() {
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

    let _ = fs::remove_dir_all(&root);
}

use super::*;
use sigo_environment_client::{
    ComputerOrigin, EnvironmentConnectionSnapshot, RemoteAccess, VersionMismatchInfo,
};

fn entry(id: &str, origin: ComputerOrigin, access: RemoteAccess) -> ComputerSessionEntry {
    let mut entry = ComputerSessionEntry::new(id.parse().unwrap(), id.to_owned(), origin);
    entry.access = access;
    entry
}

#[test]
fn offline_non_self_computer_is_removable_while_online_and_self_are_not() {
    let local = entry("env-self", ComputerOrigin::Local, RemoteAccess::Offline);
    assert!(local.can_create());
    assert!(!local.can_remove());
    let online = entry("env-remote", ComputerOrigin::Remote, RemoteAccess::Online);
    assert!(online.can_create());
    assert!(!online.can_remove());
    let mut offline = entry("env-other", ComputerOrigin::Remote, RemoteAccess::Offline);
    assert!(!offline.can_create());
    assert!(offline.can_remove());
    offline.service_online = true;
    assert!(!offline.can_remove());
    let pending = entry(
        "env-pending",
        ComputerOrigin::Remote,
        RemoteAccess::PendingApproval {
            verification_code: "1234".into(),
            expires_at_ms: 100,
        },
    );
    assert!(!pending.can_create());
    assert_eq!(
        pending.to_snapshot().approval.unwrap().verification_code,
        "1234"
    );
}

#[test]
fn an_incompatible_computer_says_which_side_to_update_and_is_not_connecting() {
    let mut entry = entry(
        "env-tokyo",
        ComputerOrigin::Remote,
        RemoteAccess::Connecting,
    );
    entry.service_online = true;
    let refused = |update_desktop| EnvironmentConnectionSnapshot {
        state_label: "failed",
        version_mismatch: Some(VersionMismatchInfo {
            update_desktop,
            daemon_version: None,
        }),
        ..Default::default()
    };
    entry.observe(&refused(false));
    assert_eq!(entry.status().label(), "update_computer");
    entry.observe(&refused(true));
    assert_eq!(entry.status().label(), "update_app");
    assert!(!entry.can_create());
    entry.observe(&EnvironmentConnectionSnapshot::default());
    assert_eq!(entry.status().label(), "connecting");
    assert!(entry.to_snapshot().approval.is_none());
}

#[test]
fn a_release_build_lists_development_instances_in_settings_only() {
    let mut state = ComputersState {
        listing: ComputerListing::Listed,
        ..Default::default()
    };
    for (id, origin, development) in [
        ("self", ComputerOrigin::Local, true),
        ("studio", ComputerOrigin::Remote, false),
        ("worktree", ComputerOrigin::Remote, true),
    ] {
        let mut entry = entry(id, origin, RemoteAccess::Online);
        entry.development = development;
        state.computers.insert(entry.environment_id.clone(), entry);
    }
    let ids = |entries: &[ComputerEntrySnapshot]| {
        entries
            .iter()
            .map(|entry| entry.environment_id.to_string())
            .collect::<Vec<_>>()
    };
    let release = state.build_snapshot();
    assert_eq!(ids(&release.computers), ["self", "studio"]);
    assert_eq!(ids(&release.settings_only), ["worktree"]);
    state.shows_development = true;
    let development = state.build_snapshot();
    assert_eq!(ids(&development.computers), ["self", "studio", "worktree"]);
    assert_eq!(development.settings_only.len(), 0);
}

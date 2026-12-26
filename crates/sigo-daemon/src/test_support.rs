//! Shared test-only Host daemon state construction.

use std::path::Path;
use std::sync::Arc;

use sigo_access::{
    AccessManager, AccessPolicy, Config, DeviceId, OfflineAccess, TicketRedemptionOutcome,
};
use sigo_host_state::SupervisionRegistry;
use sigo_protocol::environment::v1::CoreSourceKind;
use tokio_util::task::TaskTracker;

use crate::access_ports::daemon_access;
use crate::core_probe::CoreConfig;
use crate::relay_link::RelayState;
use crate::rpc_router::DaemonWiring;
use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use crate::streams::TerminalStreamManager;

pub(crate) fn make_test_wiring(state_dir: &Path) -> Arc<DaemonWiring> {
    let core_config = CoreConfig {
        source: CoreSourceKind::Scanned,
        sockets: vec![],
    };
    let streams = TerminalStreamManager::new(state_dir.to_path_buf(), core_config);
    let access = daemon_access(state_dir);
    let inbox_stack = crate::inbox_wiring::wire_inbox_default(
        "env-test".parse().unwrap(),
        "This computer".to_owned(),
        state_dir,
        &streams,
        SupervisionRegistry::new(),
        sigo_inbox::DEFAULT_SNOOZE_MS,
        access.clone(),
        tokio::sync::watch::channel(false).1,
        TaskTracker::new(),
    );
    let agents = inbox_stack.agents;
    let inbox = inbox_stack.inbox;
    let notifications = inbox_stack.notifications;
    let operation_approvals = inbox_stack.operation_approvals;
    let wb_config = crate::workbench_wiring::workbench_config(
        state_dir,
        &streams,
        &agents,
        TaskTracker::new(),
        false,
    );
    let (layout, terminal_directory, worktree) =
        crate::workbench_wiring::build_managers(wb_config, &streams);
    let files = crate::files_wiring::new_files_manager(
        &streams,
        &agents,
        "env-test".parse().unwrap(),
        TaskTracker::new(),
    );
    Arc::new(DaemonWiring {
        state_dir: state_dir.to_path_buf(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        pid: 1,
        started_at_ms: 1000,
        protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
        features: vec!["files".to_owned()],
        workbench_origin: "http://127.0.0.1:1".to_owned(),
        relay_state: RelayState::new(),
        supervision: SupervisionRegistry::new(),
        access,
        files,
        streams,
        agents,
        inbox,
        operation_approvals,
        notifications,
        layout,
        terminal_directory,
        worktree,
        workspace_replica: crate::new_workspace_replica_manager(state_dir, None),
        runtime: RuntimeSupervisor::new(
            RuntimeSupervisorConfig::from_env(state_dir.to_path_buf(), "env-test".parse().unwrap()),
            SupervisionRegistry::new(),
        ),
        restart_tx: None,
        allow_remote_writes: false,
        remote_updater: None,
        claude_home: sigo_conversations::resolve_claude_home(),
        explainer_outbox: Arc::new(std::sync::OnceLock::new()),
        follow_ups_wake: Arc::new(tokio::sync::Notify::new()),
    })
}

/// Trusts one device for a test whose subject is not New-device approval, which is on by default.
pub(crate) async fn trust_device(state_dir: &Path, access: &AccessManager, device_id: &DeviceId) {
    OfflineAccess::new(Config::new(state_dir))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
    let ticket = access.issue_add_device_code().await.unwrap().code;
    assert_eq!(
        access.redeem_channel_ticket(device_id, &ticket, None).await,
        TicketRedemptionOutcome::Trusted
    );
}

//! Shared test-only Host daemon state construction.

use std::path::Path;
use std::sync::Arc;

use sigo_host_core::SupervisionRegistry;
use sigo_protocol::environment::v1::CoreSourceKind;
use tokio_util::task::TaskTracker;

use crate::access::AccessManager;
use crate::agents::projection::AgentProjectionManager;
use crate::core_probe::CoreConfig;
use crate::layout::LayoutManager;
use crate::relay_link::RelayState;
use crate::rpc_server::DaemonRpcState;
use crate::runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use crate::streams::TerminalStreamManager;
use crate::workspace_replica::WorkspaceReplicaManager;

pub(crate) fn make_test_rpc_state(state_dir: &Path) -> Arc<DaemonRpcState> {
    let core_config = CoreConfig {
        source: CoreSourceKind::Scanned,
        sockets: vec![],
    };
    let streams = TerminalStreamManager::new(state_dir.to_path_buf(), core_config.clone());
    let agents = AgentProjectionManager::new(
        state_dir.to_path_buf(),
        core_config.clone(),
        streams.clone(),
    );
    let layout = LayoutManager::new(streams.clone(), agents.clone());
    let terminal_directory =
        crate::terminal_directory::TerminalDirectoryManager::new(streams.clone(), layout.clone());
    let marks = crate::agents::inbox_store::InboxMarksStore::new(
        state_dir,
        "env-test".to_owned(),
        SupervisionRegistry::new(),
    );
    let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
    let access = AccessManager::new(state_dir.to_path_buf());
    let notifications = crate::notifications::NotificationsManager::new(
        state_dir.to_path_buf(),
        agents.clone(),
        marks,
        access.clone(),
        streams.clone(),
        crate::notifications::handoff::DesktopHandoffTracker::new(
            "env-test".to_owned(),
            agents.clone(),
            streams.clone(),
        ),
    );
    let worktree = crate::worktree::WorktreeManager::new(
        state_dir.to_path_buf(),
        streams.clone(),
        agents.clone(),
        layout.clone(),
    );
    let files =
        crate::files_wiring::new_files_manager(&streams, &agents, "env-test", TaskTracker::new());
    Arc::new(DaemonRpcState {
        state_dir: state_dir.to_path_buf(),
        app_version: "0.1.0-test".to_owned(),
        host: "cli".to_owned(),
        pid: 1,
        started_at_ms: 1000,
        features: vec!["files".to_owned()],
        workbench_origin: "http://127.0.0.1:1".to_owned(),
        core_config,
        relay_state: RelayState::new(),
        supervision: SupervisionRegistry::new(),
        access,
        files,
        streams: streams.clone(),
        agents,
        inbox,
        operation_approvals: crate::operation_approvals::OperationApprovals::new(
            state_dir.to_path_buf(),
            streams,
            tokio::sync::watch::channel(false).1,
        ),
        notifications,
        layout,
        terminal_directory,
        worktree,
        workspace_replica: WorkspaceReplicaManager::new(state_dir.to_path_buf(), None),
        runtime: RuntimeSupervisor::new(
            RuntimeSupervisorConfig::from_env(state_dir.to_path_buf(), "env-test".to_owned()),
            SupervisionRegistry::new(),
        ),
        restart_tx: None,
        allow_remote_writes: false,
        claude_home: crate::conversations::rpc::resolve_claude_home(),
    })
}

//! Host daemon wiring and narrow Port adapters for the Layer 3 `sigo-workbench` crate.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sigo_terminal_streams::resolve_local_environment_id;
use sigo_workbench::{
    AgentChatHook, AgentLaunchHookPort, AgentProjectionPort, Config, CoreStatePort,
    DocInvalidatedEvent, EnvironmentProjectionHub, EnvironmentScopePort, LocalEnvironment,
};
use tokio::sync::{broadcast, watch};
use tokio_util::task::TaskTracker;

use crate::account_link::AccountLinker;
use crate::agents::projection::AgentProjectionManager;
use crate::core_manage::CoreManager;
use crate::relay_link::read_environment_snapshot;
use crate::streams::TerminalStreamManager;

/// CoreManager adapter for the workbench `CoreStatePort`.
pub struct DaemonCoreState {
    core_manager: CoreManager,
}

impl CoreStatePort for DaemonCoreState {
    fn selection_generation(&self) -> u64 {
        self.core_manager.selection_generation()
    }

    fn is_suspended(&self) -> bool {
        self.core_manager.is_suspended()
    }

    fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.core_manager.subscribe_selection_changes()
    }
}

/// EnvironmentStore/account-link adapter for the workbench `EnvironmentScopePort`.
pub struct DaemonEnvironmentScope {
    state_dir: PathBuf,
    account_linker: AccountLinker,
}

impl EnvironmentScopePort for DaemonEnvironmentScope {
    fn local_environment(&self) -> LocalEnvironment {
        let info = self.account_linker.local_environment();
        LocalEnvironment {
            id: info.id,
            name: info.name,
        }
    }

    fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| resolve_local_environment_id(&self.state_dir))
    }
}

/// AgentProjectionManager adapter for the workbench `AgentProjectionPort`.
impl AgentProjectionPort for AgentProjectionManager {
    fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent> {
        AgentProjectionManager::subscribe_doc_invalidations(self)
    }

    fn terminal_cwds(&self, core_id: &str) -> HashMap<String, String> {
        AgentProjectionManager::terminal_cwds(self, core_id)
    }
}

/// Host daemon adapter for the workbench `AgentLaunchHookPort` over `sigo-conversations`.
pub struct DaemonAgentLaunchHooks;

impl AgentLaunchHookPort for DaemonAgentLaunchHooks {
    fn prepare_agent_chat_hook(&self, agent: &str, state_dir: &Path) -> Option<AgentChatHook> {
        let reports = state_dir.join("codex-chat");
        let hook = sigo_conversations::prepare_agent_chat_hook(agent, &reports, &[])?;
        Some(AgentChatHook {
            args: hook.args,
            label_key: hook.label_key.to_owned(),
            label_value: hook.label_value,
        })
    }

    fn shell_quote(&self, arg: &str) -> String {
        sigo_conversations::shell_quote(arg)
    }
}

pub fn core_state(core_manager: &CoreManager) -> Arc<dyn CoreStatePort> {
    Arc::new(DaemonCoreState {
        core_manager: core_manager.clone(),
    })
}

pub fn environment_scope(
    state_dir: &Path,
    account_linker: &AccountLinker,
) -> Arc<dyn EnvironmentScopePort> {
    Arc::new(DaemonEnvironmentScope {
        state_dir: state_dir.to_path_buf(),
        account_linker: account_linker.clone(),
    })
}

/// Builds the shared Environment projection hub with CoreManager and AccountLinker adapters.
pub fn new_environment_hub(
    state_dir: &Path,
    core_manager: &CoreManager,
    account_linker: &AccountLinker,
) -> EnvironmentProjectionHub {
    EnvironmentProjectionHub::new(
        core_state(core_manager),
        environment_scope(state_dir, account_linker),
    )
}

/// Builds the three Workbench managers over one shared configuration and stream handle.
pub fn build_managers(
    config: Config,
    streams: &TerminalStreamManager,
) -> (
    sigo_workbench::LayoutManager,
    sigo_workbench::TerminalDirectoryManager,
    sigo_workbench::WorktreeManager,
) {
    let handle = streams.stream_handle();
    let layout = sigo_workbench::LayoutManager::new(config.clone(), handle.clone());
    let terminal_directory = sigo_workbench::TerminalDirectoryManager::new(
        config.clone(),
        handle.clone(),
        streams.environment_projection().clone(),
        layout.clone(),
    );
    let worktree = sigo_workbench::WorktreeManager::new(config, handle, layout.clone());
    (layout, terminal_directory, worktree)
}

/// Builds the Workbench service configuration over the daemon's core, environment, and agents.
pub fn workbench_config(
    state_dir: &Path,
    streams: &TerminalStreamManager,
    agents: &AgentProjectionManager,
    tasks: TaskTracker,
    allow_remote_writes: bool,
) -> Config {
    let core_state = core_state(streams.core_manager());
    let environment_scope = environment_scope(state_dir, streams.account_linker());
    let agent_projection: Arc<dyn AgentProjectionPort> = Arc::new(agents.clone());
    let agent_launch_hooks: Arc<dyn AgentLaunchHookPort> = Arc::new(DaemonAgentLaunchHooks);
    Config::new(
        state_dir.to_path_buf(),
        tasks,
        core_state,
        environment_scope,
        agent_projection,
        agent_launch_hooks,
    )
    .with_allow_remote_writes(allow_remote_writes)
}

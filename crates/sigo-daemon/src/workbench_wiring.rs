//! Host daemon wiring and narrow Port adapters for the Layer 3 `sigo-workbench` crate.

use sigo_types::BoxFuture;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sigo_inbox::{AgentProjectionManager, DocInvalidatedEvent as InboxDocInvalidatedEvent};
use sigo_terminal_streams::resolve_local_environment_id;
use sigo_workbench::{
    AgentChatHook, AgentLaunchHookPort, AgentProjectionPort, Config, CoreStatePort,
    DocInvalidatedEvent, EnvironmentProjectionHub, EnvironmentScopePort, LocalEnvironment,
};
use tokio::sync::{broadcast, watch};
use tokio_util::task::TaskTracker;

use crate::account_link::AccountLinker;
use crate::conversations_port::REPORTS;
use crate::core_manage::CoreManager;
use crate::relay_link::read_environment_snapshot;
use crate::streams::TerminalStreamManager;

/// CoreManager adapter for the workbench `CoreStatePort`.
pub(crate) struct DaemonCoreState {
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

    fn source_roots(&self) -> Vec<PathBuf> {
        self.core_manager.source_roots()
    }
}

/// EnvironmentStore/account-link adapter for the workbench `EnvironmentScopePort`.
pub(crate) struct DaemonEnvironmentScope {
    state_dir: PathBuf,
    account_linker: AccountLinker,
}

impl EnvironmentScopePort for DaemonEnvironmentScope {
    fn local_environment(&self) -> BoxFuture<'_, LocalEnvironment> {
        Box::pin(async move {
            let info = self.account_linker.local_environment().await;
            LocalEnvironment {
                id: info.id,
                name: info.name,
            }
        })
    }

    fn environment_id(&self) -> BoxFuture<'_, String> {
        Box::pin(async move {
            match read_environment_snapshot(&self.state_dir)
                .await
                .ok()
                .flatten()
                .map(|s| s.environment_id)
                .filter(|s| !s.is_empty())
            {
                Some(id) => id,
                None => resolve_local_environment_id(&self.state_dir).await,
            }
        })
    }
}

/// AgentProjectionManager adapter for the workbench `AgentProjectionPort`.
pub(crate) struct DaemonAgentProjectionPort {
    agents: AgentProjectionManager,
    tasks: TaskTracker,
}

impl AgentProjectionPort for DaemonAgentProjectionPort {
    fn subscribe_doc_invalidations(&self) -> broadcast::Receiver<DocInvalidatedEvent> {
        self.agents.ensure_started();
        let mut source = AgentProjectionManager::subscribe_doc_invalidations(&self.agents);
        let (tx, rx) = broadcast::channel(64);
        self.tasks.spawn(async move {
            loop {
                let event = tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    event = source.recv() => event,
                };
                let Ok(event) = event else {
                    break;
                };
                if tx.send(map_doc_event(event)).is_err() {
                    break;
                }
            }
        });
        rx
    }

    fn terminal_cwds(&self, core_id: &str) -> HashMap<String, String> {
        self.agents.terminal_cwds(core_id)
    }
}

fn map_doc_event(event: InboxDocInvalidatedEvent) -> DocInvalidatedEvent {
    DocInvalidatedEvent {
        core_id: event.core_id,
        doc_name: event.doc_name,
        version: event.version,
        reason: match event.reason {
            sigo_inbox::DocInvalidationReason::Event => {
                sigo_workbench::DocInvalidationReason::Event
            }
            sigo_inbox::DocInvalidationReason::Missed => {
                sigo_workbench::DocInvalidationReason::Missed
            }
            sigo_inbox::DocInvalidationReason::Reconnect => {
                sigo_workbench::DocInvalidationReason::Reconnect
            }
        },
    }
}

/// Host daemon adapter for the workbench `AgentLaunchHookPort` over `sigo-conversations`.
struct DaemonAgentLaunchHooks {
    claude_home: PathBuf,
}

impl AgentLaunchHookPort for DaemonAgentLaunchHooks {
    fn prepare_agent_chat_hook(
        &self,
        agent: &str,
        state_dir: &Path,
        cwd: &Path,
    ) -> Option<AgentChatHook> {
        let reports = state_dir.join(REPORTS);
        let hook =
            sigo_conversations::prepare_agent_chat_hook(agent, &reports, cwd, &self.claude_home)?;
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

pub(crate) fn core_state(core_manager: &CoreManager) -> Arc<dyn CoreStatePort> {
    Arc::new(DaemonCoreState {
        core_manager: core_manager.clone(),
    })
}

pub(crate) fn environment_scope(
    state_dir: &Path,
    account_linker: &AccountLinker,
) -> Arc<dyn EnvironmentScopePort> {
    Arc::new(DaemonEnvironmentScope {
        state_dir: state_dir.to_path_buf(),
        account_linker: account_linker.clone(),
    })
}

/// Builds the shared Environment projection hub with CoreManager and AccountLinker adapters.
pub(crate) fn new_environment_hub(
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
pub(crate) fn build_managers(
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
pub(crate) fn workbench_config(
    state_dir: &Path,
    streams: &TerminalStreamManager,
    agents: &AgentProjectionManager,
    tasks: TaskTracker,
    allow_remote_writes: bool,
) -> Config {
    let core_state = core_state(streams.core_manager());
    let environment_scope = environment_scope(state_dir, streams.account_linker());
    let agent_projection: Arc<dyn AgentProjectionPort> = Arc::new(DaemonAgentProjectionPort {
        agents: agents.clone(),
        tasks: tasks.clone(),
    });
    let agent_launch_hooks: Arc<dyn AgentLaunchHookPort> = Arc::new(DaemonAgentLaunchHooks {
        claude_home: sigo_conversations::resolve_claude_home(),
    });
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

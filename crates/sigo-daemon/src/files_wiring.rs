//! Host daemon wiring for the Layer 3 `sigo-files` crate: narrow port adapters over the
//! terminal-stream manager and agent projection, plus the service construction helper.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use herdr_client::types::{AgentStatusState, TerminalListParams, TerminalState};
use sigo_files::{
    ActiveAgentTerminal, AgentActivityPort, Config, CoreSessionRef, FilesManager, TerminalRootPort,
};
use sigo_types::time::SystemClock;
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;
use sigo_inbox::AgentProjectionManager;
use sigo_inbox::AgentState;

/// Resolves the environment ID used by Files roots from the linked snapshot or local fallback.
pub(crate) fn resolve_environment_id(
    state_dir: &std::path::Path,
    streams: &TerminalStreamManager,
) -> String {
    crate::relay_link::read_environment_snapshot(state_dir)
        .ok()
        .flatten()
        .map(|s| s.environment_id)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| streams.local_environment_id())
}

struct DaemonTerminalRootPort {
    streams: TerminalStreamManager,
}

impl TerminalRootPort for DaemonTerminalRootPort {
    fn list_core_sessions(&self) -> Pin<Box<dyn Future<Output = Vec<CoreSessionRef>> + Send + '_>> {
        Box::pin(async move {
            self.streams
                .list_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }
}

struct DaemonAgentActivityPort {
    streams: TerminalStreamManager,
    agents: AgentProjectionManager,
}

const MAX_AGENT_NAME_LENGTH: usize = 128;

fn sanitize_agent_name(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.len() > MAX_AGENT_NAME_LENGTH {
        let mut end = MAX_AGENT_NAME_LENGTH;
        while !trimmed.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        Some(trimmed[..end].to_owned())
    } else {
        Some(trimmed.to_owned())
    }
}

async fn resolve_local_working_agents(
    streams: &TerminalStreamManager,
    agents: &AgentProjectionManager,
) -> Vec<ActiveAgentTerminal> {
    let core_sessions = streams.list_core_sessions().await;
    if core_sessions.is_empty() {
        return Vec::new();
    }
    let local_core_ids: std::collections::HashSet<String> =
        core_sessions.iter().map(|(id, _, _)| id.clone()).collect();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut active = Vec::new();

    if let Some(projected) = agents.current() {
        for entry in projected.inbox.entries {
            if !local_core_ids.contains(entry.reference.core_id.as_str()) {
                continue;
            }
            if entry.reference.address.as_str().contains('/') {
                continue;
            }
            let key = format!("{}:{}", entry.reference.core_id, entry.reference.address);
            seen.insert(key.clone());
            if entry.state != Some(AgentState::Working) {
                continue;
            }
            let cwd = entry.cwd.or_else(|| {
                agents
                    .terminal_cwds(entry.reference.core_id.as_str())
                    .remove(entry.reference.address.as_str())
            });
            let Some(cwd) = cwd.filter(|c| !c.is_empty()) else {
                continue;
            };
            let name = sanitize_agent_name(entry.agent.as_deref())
                .or_else(|| sanitize_agent_name(Some(entry.title.as_str())));
            active.push(ActiveAgentTerminal { id: key, cwd, name });
        }
    }

    // Fallback for Bot-owned terminals or environments before AgentProjection catches up.
    for (core_id, _, session) in core_sessions {
        let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(false),
                labels: None,
            })
            .await
        else {
            continue;
        };
        for term in list.terminals {
            if term.address.contains('/') || term.state != TerminalState::Live {
                continue;
            }
            let key = format!("{core_id}:{}", term.address);
            if seen.contains(&key) {
                continue;
            }
            let Some(ref status) = term.status else {
                continue;
            };
            if status.state != AgentStatusState::Working {
                continue;
            }
            let cwd = term
                .foreground
                .as_ref()
                .map(|fg| fg.cwd.as_str())
                .filter(|c| !c.is_empty())
                .or_else(|| (!term.cwd.is_empty()).then_some(term.cwd.as_str()));
            let Some(cwd) = cwd else {
                continue;
            };
            let name = sanitize_agent_name(status.app.as_deref())
                .or_else(|| sanitize_agent_name(term.name.as_deref()))
                .or_else(|| sanitize_agent_name(status.title.as_deref()))
                .or_else(|| sanitize_agent_name(Some(term.title.as_str())));
            active.push(ActiveAgentTerminal {
                id: key,
                cwd: cwd.to_owned(),
                name,
            });
        }
    }

    active
}

impl AgentActivityPort for DaemonAgentActivityPort {
    fn working_agents(
        &self,
    ) -> Pin<Box<dyn Future<Output = Vec<ActiveAgentTerminal>> + Send + '_>> {
        Box::pin(async move { resolve_local_working_agents(&self.streams, &self.agents).await })
    }
}

pub(crate) fn new_files_manager(
    streams: &TerminalStreamManager,
    agents: &AgentProjectionManager,
    environment_id: impl Into<String>,
    tasks: TaskTracker,
) -> FilesManager {
    let config = Config::new(environment_id, tasks).with_clock(Arc::new(SystemClock));
    FilesManager::new(
        config,
        Arc::new(DaemonTerminalRootPort {
            streams: streams.clone(),
        }),
        Arc::new(DaemonAgentActivityPort {
            streams: streams.clone(),
            agents: agents.clone(),
        }),
    )
}

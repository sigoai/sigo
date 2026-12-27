//! Fresh on-demand projection reads independent of event subscription lag.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use herdr_client::session::CoreSession;
use herdr_client::types::{Terminal as CoreTerminal, TerminalListParams};

use crate::inbox::{CoreTerminals, ProjectedInbox, project_inbox};

use super::AgentProjectionManager;

impl AgentProjectionManager {
    /// Reads fresh terminal lists directly from all reachable local `herdr-core` sessions,
    /// independent of event subscription lag (used for authoritative verification in `reply`/`stop`).
    pub async fn read_inbox_fresh(
        &self,
    ) -> Option<(ProjectedInbox, HashMap<sigo_types::id::CoreId, CoreSession>)> {
        let cores = self.inner.core.list_core_sessions().await;
        if cores.is_empty() {
            return None;
        }
        let mut targets = Vec::with_capacity(cores.len());
        let mut sessions = HashMap::with_capacity(cores.len());
        for crate::ports::CoreSessionRef { core_id, session } in cores {
            let Ok(list) = session
                .terminal_list(TerminalListParams {
                    all: Some(true),
                    labels: None,
                })
                .await
            else {
                continue;
            };
            let local_terminals: Vec<CoreTerminal> = list
                .terminals
                .into_iter()
                .filter(|t| !t.address.contains('/'))
                .collect();
            let placed = read_placed_terminals(&session).await;
            targets.push(CoreTerminals {
                core_id: core_id.clone(),
                core_name: session.core_name().map(ToOwned::to_owned),
                terminals: local_terminals,
                placed,
                machine: None,
            });
            sessions.insert(core_id, session);
        }
        if targets.is_empty() {
            return None;
        }
        let env_id = self.inner.core.local_environment_id().await;
        Some((project_inbox(&env_id, &targets), sessions))
    }

    /// Waits briefly for the background event watcher to publish its first snapshot, or falls back
    /// to an on-demand fresh read if no snapshot has arrived yet.
    pub async fn ensure_projected(&self) -> Option<ProjectedInbox> {
        self.ensure_started();
        if let Some(current) = self.current() {
            return Some(current);
        }
        let mut rx = self.inner.version_tx.subscribe();
        let _ = tokio::time::timeout(Duration::from_millis(300), rx.changed()).await;
        if let Some(current) = self.current() {
            return Some(current);
        }
        let (fresh, _) = self.read_inbox_fresh().await?;
        Some(fresh)
    }
}

/// Always returns `Some(set)` (empty when `herdr-app` is absent, null, or unreadable) so unplaced
/// background terminals are marked `detached: true` consistently with TS `AgentProjection`.
pub(super) async fn read_placed_terminals(session: &CoreSession) -> Option<HashSet<String>> {
    let mut placed = HashSet::new();
    if let Ok(result) = session
        .doc_get(herdr_client::layout::HERDR_APP_DOC_NAME)
        .await
        && !result.value.is_null()
    {
        extract_placed_from_layout(&result.value, &mut placed);
    }
    Some(placed)
}

fn extract_placed_from_layout(doc: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(spaces) = doc.get("spaces").and_then(serde_json::Value::as_array) else {
        return;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(serde_json::Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_terminals(root, into);
            }
        }
    }
}

fn collect_node_terminals(node: &serde_json::Value, into: &mut HashSet<String>) {
    let Some(obj) = node.as_object() else {
        return;
    };
    match obj.get("type").and_then(serde_json::Value::as_str) {
        Some("row" | "column") => {
            if let Some(children) = obj.get("children").and_then(serde_json::Value::as_array) {
                for child in children {
                    collect_node_terminals(child, into);
                }
            }
        }
        Some("block") => {
            if let Some(terminal) = obj
                .get("content")
                .and_then(|c| c.get("terminal"))
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
            {
                into.insert(terminal.to_owned());
            }
        }
        _ => {}
    }
}

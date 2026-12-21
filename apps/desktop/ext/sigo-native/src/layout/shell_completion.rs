//! Retains fresh core completion proofs until their exact layout binding is observable.

use std::collections::BTreeMap;

use sigo_environment_client::{
    DirectoryFreshnessKind, EnvironmentClient, EnvironmentStreamEvent, ProjectedTerminalInfo,
};
use sigo_layout_client::{LayoutIntent, LayoutModel, LayoutSceneView};

#[derive(Default)]
pub(super) struct ShellCompletions {
    environment: Option<EnvironmentClient>,
    cores: BTreeMap<String, CoreCompletions>,
}

#[derive(Default)]
struct CoreCompletions {
    fresh: bool,
    terminals: BTreeMap<String, Completion>,
}

#[derive(PartialEq, Eq)]
struct Completion {
    pane_id: String,
    created_ms: u64,
    finished_ms: u64,
    attempted: bool,
}

impl CoreCompletions {
    fn ingest(&mut self, terminal: &ProjectedTerminalInfo) {
        let proof = terminal.shell_completion.as_ref().and_then(|completion| {
            Some(Completion {
                pane_id: completion.pane_id.clone(),
                created_ms: completion.created_ms,
                finished_ms: u64::try_from(terminal.finished_at_ms?).ok()?,
                attempted: false,
            })
        });
        if let Some(mut proof) = proof {
            if let Some(previous) = self.terminals.get(&terminal.terminal_id) {
                proof.attempted = previous.attempted
                    && previous.pane_id == proof.pane_id
                    && previous.created_ms == proof.created_ms
                    && previous.finished_ms == proof.finished_ms;
            }
            self.terminals.insert(terminal.terminal_id.clone(), proof);
        } else if !self
            .terminals
            .get(&terminal.terminal_id)
            .is_some_and(|previous| {
                terminal.state == "finished"
                    && terminal
                        .finished_at_ms
                        .and_then(|ms| u64::try_from(ms).ok())
                        == Some(previous.finished_ms)
            })
        {
            // Host deltas omit repeated proofs for the same finished terminal.
            self.terminals.remove(&terminal.terminal_id);
        }
    }

    fn take_matches(&mut self, model: &LayoutModel) -> Vec<LayoutIntent> {
        if !self.fresh {
            return Vec::new();
        }
        self.terminals
            .iter_mut()
            .filter_map(|(terminal, completion)| {
                if completion.attempted {
                    return None;
                }
                let (space, tab, pane) = model.locate_pane(&completion.pane_id)?;
                if pane.terminal_id() != Some(terminal) {
                    return None;
                }
                completion.attempted = true;
                Some(LayoutIntent::CollapseFinishedShell {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    terminal: terminal.clone(),
                    created_ms: completion.created_ms,
                    finished_ms: completion.finished_ms,
                })
            })
            .collect()
    }
}

impl ShellCompletions {
    pub(super) fn ingest(&mut self, env: &EnvironmentClient, event: &EnvironmentStreamEvent) {
        if !self
            .environment
            .as_ref()
            .is_some_and(|active| active.same_client(env))
        {
            self.environment = Some(env.clone());
            self.cores.clear();
        }
        match event {
            EnvironmentStreamEvent::Snapshot {
                directory: Some(directory),
                ..
            } => {
                self.cores
                    .retain(|id, _| directory.cores.iter().any(|core| &core.core_id == id));
                for core in &directory.cores {
                    let retained = self.cores.entry(core.core_id.clone()).or_default();
                    retained.fresh = core.freshness == DirectoryFreshnessKind::Fresh;
                    if retained.fresh {
                        retained.terminals.retain(|id, _| {
                            core.terminals.iter().any(|term| &term.terminal_id == id)
                        });
                        for terminal in &core.terminals {
                            retained.ingest(terminal);
                        }
                    }
                }
            }
            EnvironmentStreamEvent::Delta {
                core_id,
                freshness,
                upserts,
                removes,
                remove_core,
                core,
                ..
            } => {
                if *remove_core {
                    self.cores.remove(core_id);
                    return;
                }
                let retained = self.cores.entry(core_id.clone()).or_default();
                retained.fresh = *freshness == DirectoryFreshnessKind::Fresh;
                if retained.fresh {
                    if let Some(core) = core {
                        for terminal in &core.terminals {
                            retained.ingest(terminal);
                        }
                    }
                    for removed in removes {
                        retained.terminals.remove(removed);
                    }
                    for terminal in upserts {
                        retained.ingest(terminal);
                    }
                }
            }
            EnvironmentStreamEvent::Snapshot {
                directory: None, ..
            } => {
                for core in self.cores.values_mut() {
                    core.fresh = false;
                }
            }
            EnvironmentStreamEvent::StatusUpdate { freshness, .. }
                if *freshness != DirectoryFreshnessKind::Fresh =>
            {
                for core in self.cores.values_mut() {
                    core.fresh = false;
                }
            }
            _ => {}
        }
    }

    pub(super) fn take_matches(
        &mut self,
        env: &EnvironmentClient,
        view: &LayoutSceneView,
    ) -> Vec<LayoutIntent> {
        if !self
            .environment
            .as_ref()
            .is_some_and(|active| active.same_client(env))
        {
            return Vec::new();
        }
        self.cores
            .get_mut(&view.core_id)
            .map_or_else(Vec::new, |core| core.take_matches(&view.model))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sigo_layout_client::VersionedLayoutDocument;

    use super::*;

    fn model(pane: &str, terminal: Option<&str>) -> LayoutModel {
        let mut root = json!({"id": pane, "type": "block"});
        if let Some(terminal) = terminal {
            root["content"] = json!({"terminal": terminal});
        }
        VersionedLayoutDocument::from_value(
            1,
            Some(json!({
                "spaces": [{
                    "id": "sp",
                    "tabs": [{
                        "id": "tb",
                        "root": root
                    }]
                }]
            })),
        )
        .unwrap()
        .model
    }

    #[test]
    fn completion_waits_for_exact_pane_and_terminal_and_consumes_proof_once() {
        let mut retained = CoreCompletions {
            fresh: true,
            ..CoreCompletions::default()
        };
        let completion = ProjectedTerminalInfo {
            terminal_id: String::from("t19"),
            title: String::from("Shell"),
            state: String::from("finished"),
            finished_at_ms: Some(757),
            exit_code: Some(0),
            shell_completion: Some(sigo_environment_client::ProjectedShellCompletionInfo {
                pane_id: String::from("origin"),
                created_ms: 413,
            }),
            name: None,
            cwd: None,
            program: None,
            chat_hook: false,
            scratch: None,
        };
        retained.ingest(&completion);
        assert!(retained.take_matches(&model("origin", None)).is_empty());
        assert!(
            retained
                .take_matches(&model("origin", Some("t20")))
                .is_empty()
        );
        assert!(
            retained
                .take_matches(&model("copy", Some("t19")))
                .is_empty()
        );

        let confirmed = model("origin", Some("t19"));
        let mut duplicate_delta = completion.clone();
        duplicate_delta.shell_completion = None;
        retained.ingest(&duplicate_delta);
        retained.fresh = false;
        assert!(retained.take_matches(&confirmed).is_empty());
        retained.fresh = true;
        assert!(matches!(retained.take_matches(&confirmed).as_slice(), [
            LayoutIntent::CollapseFinishedShell { space_id, tab_id, pane_id, terminal, created_ms: 413, finished_ms: 757 }
        ] if space_id == "sp" && tab_id == "tb" && pane_id == "origin" && terminal == "t19"));
        retained.ingest(&completion);
        assert!(retained.take_matches(&confirmed).is_empty());
    }
}

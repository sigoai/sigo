//! Retains fresh core completion proofs until their exact layout binding is observable.

use sigo_types::id::{CoreId, PaneId, TabId, TerminalId};
use std::collections::BTreeMap;

use sigo_environment_client::{
    DirectoryFreshnessKind, EnvironmentClient, EnvironmentStreamEvent, ProjectedTerminalInfo,
};
use sigo_layout_client::{LayoutIntent, LayoutModel, LayoutSceneView};

#[derive(Default)]
pub(super) struct ShellCompletions {
    environment: Option<EnvironmentClient>,
    cores: BTreeMap<CoreId, CoreCompletions>,
}

#[derive(Default)]
struct CoreCompletions {
    fresh: bool,
    terminals: BTreeMap<TerminalId, Completion>,
}

#[derive(PartialEq, Eq)]
struct Completion {
    pane_id: PaneId,
    created_ms: u64,
    finished_ms: u64,
    disposition: Disposition,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Disposition {
    #[default]
    Available,
    Claimed,
    Dispatched,
}

impl CoreCompletions {
    fn ingest(&mut self, terminal: &ProjectedTerminalInfo) {
        let proof = terminal.shell_completion.as_ref().and_then(|completion| {
            Some(Completion {
                pane_id: completion.pane_id.clone(),
                created_ms: completion.created_ms,
                finished_ms: u64::try_from(terminal.finished_at_ms?).ok()?,
                disposition: Disposition::Available,
            })
        });
        if let Some(mut proof) = proof {
            if let Some(previous) = self.terminals.get(&terminal.terminal_id)
                && previous.pane_id == proof.pane_id
                && previous.created_ms == proof.created_ms
                && previous.finished_ms == proof.finished_ms
            {
                proof.disposition = previous.disposition;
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

    fn take_matches(
        &mut self,
        model: &LayoutModel,
        active_tab: Option<&TabId>,
    ) -> Vec<LayoutIntent> {
        if !self.fresh {
            return Vec::new();
        }
        self.terminals
            .iter_mut()
            .filter_map(|(terminal, completion)| {
                if completion.disposition != Disposition::Available {
                    return None;
                }
                let (space, tab, pane) = model.locate_pane(&completion.pane_id)?;
                if Some(&tab.id) != active_tab || pane.terminal_id() != Some(terminal) {
                    return None;
                }
                completion.disposition = Disposition::Claimed;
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

    fn update_claim(&mut self, intent: &LayoutIntent, dispatch: bool) -> bool {
        let LayoutIntent::CollapseFinishedShell {
            terminal,
            pane_id,
            created_ms,
            finished_ms,
            ..
        } = intent
        else {
            return false;
        };
        let Some(proof) = self.terminals.get_mut(terminal).filter(|proof| {
            proof.pane_id == *pane_id
                && proof.created_ms == *created_ms
                && proof.finished_ms == *finished_ms
                && proof.disposition == Disposition::Claimed
        }) else {
            return false;
        };
        if dispatch && self.fresh {
            proof.disposition = Disposition::Dispatched;
            return true;
        }
        proof.disposition = Disposition::Available;
        false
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
                for retained in self.cores.values_mut() {
                    retained.fresh = false;
                }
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
                let retained = self.cores.entry(core_id.clone()).or_default();
                if *remove_core {
                    retained.fresh = false;
                    return;
                }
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

    fn core_for(
        &mut self,
        env: &EnvironmentClient,
        core_id: &CoreId,
    ) -> Option<&mut CoreCompletions> {
        self.environment
            .as_ref()
            .filter(|active| active.same_client(env))?;
        self.cores.get_mut(core_id)
    }

    pub(super) fn take_matches(
        &mut self,
        env: &EnvironmentClient,
        view: &LayoutSceneView,
    ) -> Vec<LayoutIntent> {
        self.core_for(env, &view.core_id)
            .map_or_else(Vec::new, |core| {
                core.take_matches(&view.model, view.active_tab_id.as_ref())
            })
    }

    pub(super) fn update_claim(
        &mut self,
        env: &EnvironmentClient,
        core_id: &CoreId,
        intent: &LayoutIntent,
        dispatch: bool,
    ) -> bool {
        self.core_for(env, core_id)
            .is_some_and(|core| core.update_claim(intent, dispatch))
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
            terminal_id: TerminalId::from_static("t19"),
            title: String::from("Shell"),
            state: String::from("finished"),
            finished_at_ms: Some(757),
            exit_code: Some(0),
            shell_completion: Some(sigo_environment_client::ProjectedShellCompletionInfo {
                pane_id: PaneId::from_static("origin"),
                created_ms: 413,
            }),
            name: None,
            cwd: None,
            program: None,
            chat_hook: false,
            scratch: None,
        };
        retained.ingest(&completion);
        assert_eq!(
            retained.take_matches(&model("origin", None), Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );
        assert_eq!(
            retained.take_matches(
                &model("origin", Some("t20")),
                Some(&TabId::from_static("tb"))
            ),
            Vec::<LayoutIntent>::new()
        );
        assert_eq!(
            retained.take_matches(&model("copy", Some("t19")), Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );

        let confirmed = model("origin", Some("t19"));
        let mut duplicate_delta = completion.clone();
        duplicate_delta.shell_completion = None;
        retained.ingest(&duplicate_delta);
        retained.fresh = false;
        assert_eq!(
            retained.take_matches(&confirmed, Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );
        retained.fresh = true;
        assert!(
            matches!(retained.take_matches(&confirmed, Some(&TabId::from_static("tb"))).as_slice(), [
            LayoutIntent::CollapseFinishedShell { space_id, tab_id, pane_id, terminal, created_ms: 413, finished_ms: 757 }
        ] if space_id.as_str() == "sp" && tab_id.as_str() == "tb" && pane_id.as_str() == "origin" && terminal.as_str() == "t19")
        );
        retained.ingest(&completion);
        assert_eq!(
            retained.take_matches(&confirmed, Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );

        // An unsent claim can be selected again, but only while the proof is fresh.
        let intent = LayoutIntent::CollapseFinishedShell {
            space_id: "sp".parse().unwrap(),
            tab_id: "tb".parse().unwrap(),
            pane_id: "origin".parse().unwrap(),
            terminal: "t19".parse().unwrap(),
            created_ms: 413,
            finished_ms: 757,
        };
        retained.fresh = false;
        assert!(!retained.update_claim(&intent, true));
        assert_eq!(
            retained.take_matches(&confirmed, Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );
        retained.fresh = true;
        assert_eq!(
            retained.take_matches(&confirmed, Some(&TabId::from_static("other-tab"))),
            Vec::<LayoutIntent>::new()
        );
        assert_eq!(
            retained
                .take_matches(&confirmed, Some(&TabId::from_static("tb")))
                .len(),
            1
        );
        assert!(retained.update_claim(&intent, true));
        assert!(!retained.update_claim(&intent, false));
        retained.ingest(&completion);
        assert_eq!(
            retained.take_matches(&confirmed, Some(&TabId::from_static("tb"))),
            Vec::<LayoutIntent>::new()
        );
    }
}

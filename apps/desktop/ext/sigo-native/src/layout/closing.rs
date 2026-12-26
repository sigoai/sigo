//! What closing a pane, a tab or a Space leads to: one question while an agent in it is busy, and
//! the end of its programs once nobody can undo it any more (decision 0184).

use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};
use std::collections::HashSet;

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::{CloseDisposition, LayoutClient, LayoutModel, LayoutSceneView};
use sigo_shell_client::{InboxEntrySlice, SliceReceiver};
use tokio::task::JoinSet;

use super::row_actions::terminal_at;
use super::{LayoutController, LayoutShellIntent, LayoutTarget, pane_to_close};
use crate::state::ShellError;

/// Asks before a close that would end an agent at work.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct CloseQuestionVm {
    /// Names the question in the answer.
    pub seq: u32,
    /// `"pane"`, `"tab"` or `"space"`.
    pub kind: String,
    /// Name of the Space, when one closes.
    pub name: String,
    /// Titles of the agents that work.
    pub working: Vec<String>,
    /// Titles of the agents that wait for the person.
    pub waiting: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct CloseQuestions {
    seq: u32,
    open: Option<OpenQuestion>,
}

#[derive(Debug)]
struct OpenQuestion {
    question: CloseQuestionVm,
    close: LayoutShellIntent,
    /// The target in front when it was asked. Its ids can mean something else at another one.
    at: Option<LayoutTarget>,
}

/// Whether `intent` closes something and leaves its programs to end. Fills in every id, so a later
/// answer closes the same thing.
fn resolve_close(intent: &mut LayoutShellIntent, view: &LayoutSceneView) -> bool {
    let (space_id, tab_id, disposition) = match intent {
        LayoutShellIntent::CloseSpace { .. } => return true,
        LayoutShellIntent::CloseTab {
            space_id,
            tab_id,
            disposition,
        } => (space_id, tab_id, disposition),
        LayoutShellIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            disposition,
        } => {
            let front = (
                view.active_space_id.clone(),
                view.active_tab_id.clone(),
                view.focused_pane_id.clone(),
            );
            let named = (space_id.clone(), tab_id.clone(), pane_id.clone());
            if let Ok((space, tab, pane)) = pane_to_close(&view.model, named, front) {
                (*space_id, *tab_id, *pane_id) = (Some(space), Some(tab), Some(pane));
            }
            (space_id, tab_id, disposition)
        }
        _ => return false,
    };
    if space_id.is_none() {
        space_id.clone_from(&view.active_space_id);
    }
    if tab_id.is_none() {
        tab_id.clone_from(&view.active_tab_id);
    }
    disposition.unwrap_or(CloseDisposition::Keep) == CloseDisposition::Keep
}

/// Terminals that no pane shows any more after `close`.
fn terminals_to_end<'a>(
    model: &'a LayoutModel,
    close: &LayoutShellIntent,
) -> HashSet<&'a TerminalId> {
    let closes = |space: &SpaceId, tab: &TabId, pane: &PaneId| match close {
        LayoutShellIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        } => {
            space_id.as_ref() == Some(space)
                && tab_id.as_ref() == Some(tab)
                && pane_id.as_ref() == Some(pane)
        }
        LayoutShellIntent::CloseTab {
            space_id, tab_id, ..
        } => space_id.as_ref() == Some(space) && tab_id.as_ref() == Some(tab),
        LayoutShellIntent::CloseSpace { space_id, .. } => space_id == space,
        _ => false,
    };
    let mut closing = HashSet::new();
    let mut shown = HashSet::new();
    for space in &model.spaces {
        for tab in &space.tabs {
            for pane in tab.panes() {
                if let Some(terminal_id) = pane.terminal_id() {
                    if closes(&space.id, &tab.id, &pane.id) {
                        closing.insert(terminal_id);
                    } else {
                        shown.insert(terminal_id);
                    }
                }
            }
        }
    }
    closing.retain(|id| !shown.contains(id));
    closing
}

/// What to ask before `close`, or `None` when nothing in it is busy.
fn question_before(
    close: &LayoutShellIntent,
    model: &LayoutModel,
    at: &LayoutTarget,
    agents: &[InboxEntrySlice],
) -> Option<CloseQuestionVm> {
    let terminals = terminals_to_end(model, close);
    let titles = |states: &[&str]| -> Vec<String> {
        agents
            .iter()
            .filter(|agent| {
                terminal_at(at, agent).is_some_and(|id| terminals.contains(id))
                    && states.contains(&agent.state.as_str())
            })
            .map(|agent| agent.title.clone())
            .collect()
    };
    let (working, waiting) = (titles(&["In progress"]), titles(&["Needs you", "Error"]));
    if working.is_empty() && waiting.is_empty() {
        return None;
    }
    let (kind, name) = match close {
        LayoutShellIntent::ClosePane { .. } => ("pane", None),
        LayoutShellIntent::CloseSpace { space_id, .. } => (
            "space",
            model.space(space_id).and_then(|space| space.name.clone()),
        ),
        _ => ("tab", None),
    };
    Some(CloseQuestionVm {
        seq: 0,
        kind: kind.to_owned(),
        name: name.unwrap_or_default(),
        working,
        waiting,
    })
}

impl LayoutController {
    fn close_questions(&self) -> std::sync::MutexGuard<'_, CloseQuestions> {
        self.inner
            .close_questions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn close_question(&self) -> Option<CloseQuestionVm> {
        let questions = self.close_questions();
        questions.open.as_ref().map(|open| open.question.clone())
    }

    /// The intent to carry out now. `None` when it has to be asked first, or was answered with no.
    pub(super) fn ask_before_closing(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<Option<LayoutShellIntent>, ShellError> {
        let front = self.active_layout();
        if let LayoutShellIntent::AnswerCloseQuestion { seq, close } = intent {
            let mut questions = self.close_questions();
            let asked = questions.open.take_if(|open| open.question.seq == seq);
            let Some(asked) = asked.filter(|_| close) else {
                return Ok(None);
            };
            if front.map(|(at, ..)| at) != asked.at {
                return Err(ShellError::Notice(String::from(
                    "Another Computer is in front now. Go back and close it again.",
                )));
            }
            return Ok(Some(asked.close));
        }
        let Some((at, _, client)) = front else {
            return Ok(Some(intent));
        };
        let view = client.snapshot();
        let mut close = intent;
        if !resolve_close(&mut close, &view) {
            return Ok(Some(close));
        }
        let inbox = self.inner.sidebar_inbox.get();
        let agents = inbox
            .map(SliceReceiver::borrow_clone)
            .unwrap_or_default()
            .entries;
        let Some(question) = question_before(&close, &view.model, &at, &agents) else {
            return Ok(Some(close));
        };
        let mut questions = self.close_questions();
        questions.seq += 1;
        let seq = questions.seq;
        questions.open = Some(OpenQuestion {
            question: CloseQuestionVm { seq, ..question },
            close,
            at: Some(at),
        });
        Ok(None)
    }

    /// Ends the programs of the closes that nobody can undo any more.
    pub(super) fn end_closed_programs(
        &self,
        at: LayoutTarget,
        env: EnvironmentClient,
        client: LayoutClient,
    ) {
        let Some(spawner) = self.inner.spawner.get() else {
            return;
        };
        let terminals = client.start_ending();
        if terminals.is_empty() {
            return;
        }
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            let mut ending = JoinSet::new();
            for terminal_id in terminals {
                let (env, at) = (env.clone(), at.clone());
                ending.spawn(async move {
                    let ended = env
                        .end_terminal(&at.environment_id, &at.core_id, &terminal_id)
                        .await;
                    ended
                        .inspect_err(|error| tracing::warn!(%error, "A closed program did not end"))
                        .is_err()
                        .then_some(terminal_id)
                });
            }
            let failed: Vec<TerminalId> = ending.join_all().await.into_iter().flatten().collect();
            if !failed.is_empty() {
                client.ending_failed(&failed);
                controller.reconcile_and_publish().await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sigo_layout_client::VersionedLayoutDocument;
    use sigo_shell_client::{InboxTarget, TerminalTarget};

    use super::*;

    fn model() -> LayoutModel {
        let pane = |id: &str, terminal: &str| json!({"type": "block", "id": id, "content": {"terminal": terminal}});
        VersionedLayoutDocument::from_value(
            1,
            Some(json!({"spaces": [
                {"id": "sp-1", "name": "sigo", "tabs": [
                    {"id": "tb-1", "root": {"type": "row", "id": "s1",
                        "children": [pane("p1", "t1"), pane("p2", "t2")]}},
                    {"id": "tb-2", "root": pane("p3", "t3")}
                ]},
                {"id": "sp-2", "tabs": [{"id": "tb-3", "root": pane("p4", "t3")}]}
            ]})),
        )
        .unwrap()
        .model
    }

    fn at(environment_id: &str, core_id: &str) -> LayoutTarget {
        LayoutTarget {
            environment_id: environment_id.parse().unwrap(),
            core_id: core_id.parse().unwrap(),
        }
    }

    fn agent(terminal_id: &str, state: &str) -> InboxEntrySlice {
        InboxEntrySlice {
            target: InboxTarget::Terminal(TerminalTarget {
                environment_id: "here".parse().unwrap(),
                core_id: "core".parse().unwrap(),
                terminal_id: terminal_id.parse().unwrap(),
            }),
            bot_avatar: None,
            computer_name: String::new(),
            computer_offline: false,
            space_name: String::new(),
            group: state.to_owned(),
            state: state.to_owned(),
            title: format!("agent {terminal_id}"),
            agent: String::new(),
            kind: String::new(),
            message: None,
            progress: None,
            cwd: String::new(),
            parent_core_id: None,
            parent_terminal_id: None,
            depth: 0,
            unread: false,
            muted: false,
            snoozed: false,
            pinned: false,
            since: 0,
            turn: 0,
            request: None,
            permission: None,
        }
    }

    fn close_tab(tab: &str) -> LayoutShellIntent {
        LayoutShellIntent::CloseTab {
            space_id: Some("sp-1".parse().unwrap()),
            tab_id: Some(tab.parse().unwrap()),
            disposition: None,
        }
    }

    #[test]
    fn it_asks_only_while_an_agent_that_would_end_is_busy() {
        let model = model();
        let agents = [
            agent("t1", "In progress"),
            agent("t2", "Idle"),
            agent("t3", "Needs you"),
        ];
        let ask = |close: &LayoutShellIntent| {
            question_before(close, &model, &at("here", "core"), &agents)
        };

        let question = ask(&close_tab("tb-1")).unwrap();
        assert_eq!(question.kind, "tab");
        assert_eq!(question.working, ["agent t1"]);
        assert_eq!(question.waiting, [""; 0]);
        let idle = LayoutShellIntent::ClosePane {
            space_id: Some("sp-1".parse().unwrap()),
            tab_id: Some("tb-1".parse().unwrap()),
            pane_id: Some("p2".parse().unwrap()),
            disposition: None,
        };
        assert_eq!(ask(&idle), None);
        assert_eq!(ask(&close_tab("tb-2")), None, "another Space shows t3 too");
        for elsewhere in [at("here", "other core"), at("there", "core")] {
            let question = question_before(&close_tab("tb-1"), &model, &elsewhere, &agents);
            assert_eq!(question, None, "ids repeat across cores and computers");
        }

        let space = LayoutShellIntent::CloseSpace {
            target: None,
            space_id: "sp-1".parse().unwrap(),
        };
        let question = ask(&space).unwrap();
        assert_eq!(
            (question.kind.as_str(), question.name.as_str()),
            ("space", "sigo")
        );
    }

    #[test]
    fn an_answer_closes_what_was_asked_about_and_only_once() {
        let controller = LayoutController::new(crate::workbench::WorkbenchManager::new(
            crate::state::ShellStore::new(),
        ));
        let answer = |seq, close| {
            controller.ask_before_closing(LayoutShellIntent::AnswerCloseQuestion { seq, close })
        };
        let ask = |seq, at| {
            controller.close_questions().open = Some(OpenQuestion {
                question: CloseQuestionVm {
                    seq,
                    ..CloseQuestionVm::default()
                },
                close: close_tab("tb-1"),
                at,
            });
        };
        ask(1, None);
        assert_eq!(answer(2, true).unwrap(), None);
        assert_eq!(controller.close_question().map(|asked| asked.seq), Some(1));
        assert_eq!(answer(1, true).unwrap(), Some(close_tab("tb-1")));
        assert_eq!(answer(1, true).unwrap(), None);
        ask(2, None);
        assert_eq!(answer(2, false).unwrap(), None);
        assert_eq!(controller.close_question(), None);
        ask(3, Some(at("there", "core")));
        assert!(answer(3, true).is_err(), "its Computer is not in front");
    }
}

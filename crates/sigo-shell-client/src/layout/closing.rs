//! Bind a close question to its target and the exact pane or tab before asking.

use super::{LayoutActionError, LayoutShellIntent, LayoutTarget};
use crate::InboxEntrySlice;
use sigo_layout_client::{CloseDisposition, LayoutModel, LayoutSceneView};
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CloseKind {
    #[default]
    Pane,
    Tab,
    Space,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CloseQuestion {
    pub seq: u32,
    pub kind: CloseKind,
    pub name: String,
    pub working: Vec<String>,
    pub waiting: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
#[error("Another Computer is in front now. Go back and close it again.")]
pub struct StaleCloseQuestion;

#[derive(Debug, Default)]
pub struct CloseQuestions {
    seq: u32,
    open: Option<OpenQuestion>,
}

#[derive(Debug)]
struct OpenQuestion {
    question: CloseQuestion,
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
) -> Option<CloseQuestion> {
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
        LayoutShellIntent::ClosePane { .. } => (CloseKind::Pane, None),
        LayoutShellIntent::CloseSpace { space_id, .. } => (
            CloseKind::Space,
            model.space(space_id).and_then(|space| space.name.clone()),
        ),
        _ => (CloseKind::Tab, None),
    };
    Some(CloseQuestion {
        seq: 0,
        kind,
        name: name.unwrap_or_default(),
        working,
        waiting,
    })
}

/// The terminal of `agent` when it runs at `at`. Ids of terminals and cores repeat across
/// computers.
pub fn terminal_at<'a>(at: &LayoutTarget, agent: &'a InboxEntrySlice) -> Option<&'a TerminalId> {
    let terminal = agent.target.as_terminal()?;
    (terminal.environment_id == at.environment_id && terminal.core_id == at.core_id)
        .then_some(&terminal.terminal_id)
}

/// The Space, Tab and pane a close is about: what the intent names, then where the layout has that
/// pane, then what is in front. A pane does not have to be in front to be closed by its ID alone.
pub fn pane_to_close(
    model: &LayoutModel,
    named: (Option<SpaceId>, Option<TabId>, Option<PaneId>),
    front: (Option<SpaceId>, Option<TabId>, Option<PaneId>),
) -> Result<(SpaceId, TabId, PaneId), LayoutActionError> {
    let pane = named.2.or(front.2).ok_or(LayoutActionError::NoPane)?;
    let (at_space, at_tab) = model
        .locate_pane(&pane)
        .map(|(space, tab, _)| (space.id.clone(), tab.id.clone()))
        .unzip();
    let space = named
        .0
        .or(at_space)
        .or(front.0)
        .ok_or(LayoutActionError::NoSpace)?;
    let tab = named
        .1
        .or(at_tab)
        .or(front.1)
        .ok_or(LayoutActionError::NoTab)?;
    Ok((space, tab, pane))
}

impl CloseQuestions {
    #[must_use]
    pub fn question(&self) -> Option<&CloseQuestion> {
        self.open.as_ref().map(|open| &open.question)
    }

    /// A stale answer must never affect a newer question or another Computer.
    pub fn check(
        &mut self,
        intent: LayoutShellIntent,
        front: Option<(&LayoutTarget, &LayoutSceneView)>,
        agents: &[InboxEntrySlice],
    ) -> Result<Option<LayoutShellIntent>, StaleCloseQuestion> {
        if let LayoutShellIntent::AnswerCloseQuestion { seq, close } = intent {
            let asked = self.open.take_if(|open| open.question.seq == seq);
            let Some(asked) = asked.filter(|_| close) else {
                return Ok(None);
            };
            if front.map(|(at, _)| at) != asked.at.as_ref() {
                return Err(StaleCloseQuestion);
            }
            return Ok(Some(asked.close));
        }
        let Some((at, view)) = front else {
            return Ok(Some(intent));
        };
        let mut close = intent;
        if !resolve_close(&mut close, view) {
            return Ok(Some(close));
        }
        let Some(mut question) = question_before(&close, &view.model, at, agents) else {
            return Ok(Some(close));
        };
        self.seq = self.seq.wrapping_add(1);
        question.seq = self.seq;
        self.open = Some(OpenQuestion {
            question,
            close,
            at: Some(at.clone()),
        });
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{InboxTarget, TerminalTarget};
    use serde_json::json;
    use sigo_layout_client::VersionedLayoutDocument;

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
            loan: None,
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
        assert_eq!(question.kind, CloseKind::Tab);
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
            (question.kind, question.name.as_str()),
            (CloseKind::Space, "sigo")
        );
    }

    #[test]
    fn an_answer_closes_what_was_asked_about_and_only_once() {
        let mut questions = CloseQuestions::default();
        let answer = |questions: &mut CloseQuestions, seq, close| {
            questions.check(
                LayoutShellIntent::AnswerCloseQuestion { seq, close },
                None,
                &[],
            )
        };
        let ask = |questions: &mut CloseQuestions, seq, at| {
            questions.open = Some(OpenQuestion {
                question: CloseQuestion {
                    seq,
                    ..CloseQuestion::default()
                },
                close: close_tab("tb-1"),
                at,
            });
        };
        ask(&mut questions, 1, None);
        assert_eq!(answer(&mut questions, 2, true).unwrap(), None);
        assert_eq!(questions.question().map(|asked| asked.seq), Some(1));
        assert_eq!(
            answer(&mut questions, 1, true).unwrap(),
            Some(close_tab("tb-1"))
        );
        assert_eq!(answer(&mut questions, 1, true).unwrap(), None);
        ask(&mut questions, 2, None);
        assert_eq!(answer(&mut questions, 2, false).unwrap(), None);
        assert_eq!(questions.question(), None);
        ask(&mut questions, 3, Some(at("there", "core")));
        assert!(
            answer(&mut questions, 3, true).is_err(),
            "its Computer is not in front"
        );
    }
}

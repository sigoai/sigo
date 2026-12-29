//! Everything that waits for the person, in one ordered list (decision 0227).
//!
//! The number of a Place is how many of its things are in the list, and `Next that needs you` goes
//! through the list, so the two never disagree. The browser has the same rules in
//! `apps/web/src/features/inbox/waiting.ts`; both pass
//! `packages/golden-vectors/vectors/inbox/waiting.json`.

use serde::{Deserialize, Serialize};
use sigo_environment_client::LocalTaskWaitKind;
use sigo_types::{
    id::{
        ApprovalRequestId, BotAskId, BotId, DeviceId, EnvironmentId, TaskCommentId, TaskId,
        WorkspaceId, WorkspaceRequestId,
    },
    page_route::Place,
};

use crate::projection::page_route;
use crate::slices::TerminalTarget;

/// How long a new device waits for an answer, so also since when: only its end is known.
/// Independent of the Host's constant, as the table is what holds the clients to it.
pub const DEVICE_REQUEST_LIFETIME_MS: i64 = 10 * 60 * 1000;

/// Where a thing is answered: the table in `docs/design/rules/answering.md`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnswerPlace {
    Terminal,
    Approval,
    BotChat,
    Card,
    Request,
    Task,
}

/// A new device that waits until the owner compared its code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRequest {
    pub device_id: DeviceId,
    pub name: String,
    pub kind: String,
    pub code: String,
    pub expires_at_ms: i64,
}

/// What the owner answers a new device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceDecision {
    /// Lets in the request that showed this code and this end, and no later one.
    Approve { code: String, expires_at_ms: i64 },
    /// Refuses it and blocks the device.
    Deny,
}

/// What a Computer said about new devices.
#[derive(Debug, Clone, Default)]
pub struct DeviceAnswer {
    pub requests: Vec<DeviceRequest>,
    /// Devices that may open it.
    pub trusted: Vec<DeviceId>,
    /// Devices that may not, also those that were denied.
    pub refused: Vec<DeviceId>,
}

/// A new device that no longer waits because somebody answered, on this client or another one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredDevice {
    pub environment_id: EnvironmentId,
    pub device_id: DeviceId,
    pub approved: bool,
}

/// A Computer that answers now. What it asked before and is not in the list any more is over; about
/// every other Computer nobody can say.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweringComputer {
    pub environment_id: EnvironmentId,
    /// Its Inbox is read too, which has the operations.
    pub inbox: bool,
}

/// One question or one Review of a Bot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAsk {
    pub environment_id: EnvironmentId,
    /// `None` when the computer owner supervises the Task.
    pub bot_id: Option<BotId>,
    /// The card, or its name within the Task. `None` until the Computer said which one it is.
    pub ask_id: Option<BotAskId>,
    /// `None` for what the Bot itself asks in its conversation.
    pub task: Option<AskingTask>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskingTask {
    pub id: TaskId,
    pub waits_for: LocalTaskWaitKind,
}

impl BotAsk {
    /// What `decision` calls it in the address of the conversation, as `askDecision` does for the
    /// browser.
    #[must_use]
    pub fn decision(&self) -> Option<String> {
        let id = self.ask_id.as_ref()?;
        Some(
            self.task
                .as_ref()
                .map_or_else(|| id.to_string(), |task| format!("task:{}:{id}", task.id)),
        )
    }

    fn page(&self, answered: AnswerPlace) -> WaitingPage {
        let bot = self.bot_id.as_ref().map_or("", BotId::as_str);
        let mut query = vec![("bot", bot), ("env", self.environment_id.as_str())];
        match &self.task {
            // A Task that its owner supervises has no conversation, so its card is the one place.
            Some(task) if answered == AnswerPlace::Card || self.bot_id.is_none() => {
                query.push(("task", task.id.as_str()));
                WaitingPage {
                    tab: format!("task:{}", task.id),
                    route: page_route(&query),
                }
            }
            _ => {
                let decision = self.decision();
                query.extend(decision.as_deref().map(|id| ("decision", id)));
                WaitingPage {
                    tab: format!("bot:{bot}"),
                    route: page_route(&query),
                }
            }
        }
    }

    fn is_review(&self) -> bool {
        self.task
            .as_ref()
            .is_some_and(|task| task.waits_for == LocalTaskWaitKind::Review)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WaitingPage {
    pub(crate) tab: String,
    pub(crate) route: String,
}

/// What waits, with what is needed to open it. Every kind belongs to exactly one [`Place`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WaitingSubject {
    BotAsk(BotAsk),
    Agent(TerminalTarget),
    Device {
        environment_id: EnvironmentId,
        computer_name: String,
        request: DeviceRequest,
    },
    Operation {
        environment_id: EnvironmentId,
        request_id: ApprovalRequestId,
        /// `None` for a request from outside a terminal.
        terminal: Option<TerminalTarget>,
    },
    /// An invitation, a request to join, or an ownership transfer.
    WorkspaceRequest {
        workspace_id: WorkspaceId,
        request_id: WorkspaceRequestId,
    },
    /// The mentions of one Task that the person has not read.
    Mention {
        workspace_id: WorkspaceId,
        task_key: String,
        comment_id: TaskCommentId,
    },
}

impl WaitingSubject {
    #[must_use]
    pub const fn place(&self) -> Place {
        match self {
            Self::BotAsk(_) => Place::Bots,
            Self::Agent(_) | Self::Device { .. } | Self::Operation { .. } => Place::Terminals,
            Self::WorkspaceRequest { .. } | Self::Mention { .. } => Place::Workspaces,
        }
    }

    #[must_use]
    pub fn answer_place(&self) -> AnswerPlace {
        match self {
            Self::Agent(_) => AnswerPlace::Terminal,
            Self::Device { .. } | Self::Operation { .. } => AnswerPlace::Approval,
            Self::WorkspaceRequest { .. } => AnswerPlace::Request,
            Self::Mention { .. } => AnswerPlace::Task,
            Self::BotAsk(ask) => match ask.task.as_ref().map(|task| task.waits_for) {
                Some(
                    LocalTaskWaitKind::Review
                    | LocalTaskWaitKind::Failure
                    | LocalTaskWaitKind::KeptWorktree,
                ) => AnswerPlace::Card,
                // What was said before is part of an answer to an agent (decision 0208).
                Some(LocalTaskWaitKind::Question | LocalTaskWaitKind::Guardrail) | None => {
                    AnswerPlace::BotChat
                }
            },
        }
    }

    /// The page of the Web surface that answers it, and the tab it is in. `None` for what is answered
    /// natively. The page reads these routes in `parseDesktopWebRoute`.
    pub(crate) fn page(&self) -> Option<WaitingPage> {
        match self {
            Self::Agent(_) | Self::Device { .. } | Self::Operation { .. } => None,
            Self::BotAsk(ask) => Some(ask.page(self.answer_place())),
            Self::WorkspaceRequest { request_id, .. } => Some(WaitingPage {
                tab: format!("request:{request_id}"),
                route: page_route(&[("request", request_id.as_str())]),
            }),
            Self::Mention {
                workspace_id,
                task_key,
                comment_id,
            } => Some(WaitingPage {
                tab: "workspaces".into(),
                route: page_route(&[
                    ("workspaces", workspace_id.as_str()),
                    ("task", task_key),
                    ("taskComment", comment_id.as_str()),
                ]),
            }),
        }
    }

    /// Names it in the whole account. The kind comes first.
    fn key(&self) -> String {
        match self {
            Self::BotAsk(ask) => {
                let kind = if ask.is_review() {
                    "bot_review"
                } else {
                    "bot_question"
                };
                let mut parts = vec![
                    kind,
                    ask.environment_id.as_str(),
                    ask.bot_id.as_ref().map_or("", BotId::as_str),
                ];
                parts.extend(ask.task.as_ref().map(|task| task.id.as_str()));
                parts.extend(ask.ask_id.as_ref().map(BotAskId::as_str));
                parts.join("/")
            }
            Self::Agent(TerminalTarget {
                environment_id,
                core_id,
                terminal_id,
            }) => format!("agent/{environment_id}/{core_id}/{terminal_id}"),
            Self::Device {
                environment_id,
                request,
                ..
            } => format!("device/{environment_id}/{}", request.device_id),
            Self::Operation {
                environment_id,
                request_id,
                ..
            } => format!("operation/{environment_id}/{request_id}"),
            Self::WorkspaceRequest {
                workspace_id,
                request_id,
            } => format!("workspace_request/{workspace_id}/{request_id}"),
            Self::Mention {
                workspace_id,
                task_key,
                ..
            } => format!("mention/{workspace_id}/{task_key}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingThing {
    pub key: String,
    pub since: i64,
    /// What a person knows it by, for `Next: <name>`. Empty for an agent without a title.
    pub name: String,
    /// Program table key of the agent that asks. Empty when no agent does.
    pub agent: String,
    pub subject: WaitingSubject,
}

impl WaitingThing {
    pub(crate) fn new(since: i64, name: &str, agent: &str, subject: WaitingSubject) -> Self {
        Self {
            key: subject.key(),
            since,
            name: name.to_owned(),
            agent: agent.to_owned(),
            subject,
        }
    }

    fn order(&self) -> (i64, &str) {
        (self.since, &self.key)
    }
}

/// How many things wait in each [`Place`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCounts {
    pub bots: u32,
    pub terminals: u32,
    pub workspaces: u32,
}

/// The one list and what is counted from it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingSlice {
    /// The longest wait first; equal ones by key.
    pub things: Vec<WaitingThing>,
    pub counts: PlaceCounts,
    /// Key of the thing that `Next that needs you` opened last, here also so that whoever shows what
    /// comes next hears of it.
    pub last: Option<String>,
    pub answering: Vec<AnsweringComputer>,
    pub answered_devices: Vec<AnsweredDevice>,
}

impl WaitingSlice {
    pub(crate) fn new(mut things: Vec<WaitingThing>, last: Option<String>) -> Self {
        things.sort_by(|a, b| a.order().cmp(&b.order()));
        let mut counts = PlaceCounts::default();
        for thing in &things {
            match thing.subject.place() {
                Place::Bots => counts.bots += 1,
                Place::Terminals => counts.terminals += 1,
                Place::Workspaces => counts.workspaces += 1,
            }
        }
        Self {
            things,
            counts,
            last,
            ..Self::default()
        }
    }
}

/// What the main area shows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InFront {
    pub terminal: Option<TerminalTarget>,
    /// Route of the page in front. Empty while a terminal is.
    pub page: String,
}

/// Where `Next that needs you` was last. It holds the place in the order and not the thing, so the
/// round goes on from there when that thing was settled meanwhile.
#[derive(Debug, Clone)]
pub(crate) struct WaitingCursor {
    since: i64,
    pub(crate) key: String,
    /// What was in front when it was asked for.
    front: InFront,
}

impl WaitingCursor {
    pub(crate) fn new(thing: &WaitingThing, front: InFront) -> Self {
        Self {
            since: thing.since,
            key: thing.key.clone(),
            front,
        }
    }
}

/// The thing after the last one, round and round. A person who went to a waiting terminal by
/// themselves goes on from there.
///
/// `None` when nothing waits, or only the agent in front.
pub(crate) fn next_waiting<'a>(
    things: &'a [WaitingThing],
    last: Option<&WaitingCursor>,
    front: &InFront,
) -> Option<&'a WaitingThing> {
    let shown = |thing: &WaitingThing| matches!(&thing.subject, WaitingSubject::Agent(target) if Some(target) == front.terminal.as_ref());
    let of_last = last.map(|last| (last.since, last.key.as_str()));
    let from = if last.is_some_and(|last| last.front == *front) {
        of_last
    } else {
        things
            .iter()
            .find(|thing| shown(thing))
            .map(WaitingThing::order)
            .or(of_last)
    };
    things
        .iter()
        .find(|thing| from.is_some_and(|from| thing.order() > from))
        .or_else(|| things.first())
        .filter(|next| !shown(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(ask_id: Option<&str>, bot: Option<&str>, waits_for: LocalTaskWaitKind) -> WaitingPage {
        WaitingSubject::BotAsk(BotAsk {
            environment_id: "mac".parse().unwrap(),
            bot_id: bot.map(|bot| bot.parse().unwrap()),
            ask_id: ask_id.map(|id| id.parse().unwrap()),
            task: Some(AskingTask {
                id: "k1".parse().unwrap(),
                waits_for,
            }),
        })
        .page()
        .expect("a page")
    }

    #[test]
    fn a_question_opens_the_conversation_at_it_and_a_review_opens_its_card() {
        let question = page(
            Some("request:q1"),
            Some("iris"),
            LocalTaskWaitKind::Question,
        );
        assert_eq!(question.tab, "bot:iris");
        assert_eq!(
            question.route,
            "/?bot=iris&env=mac&decision=task%3Ak1%3Arequest%3Aq1"
        );
        let unread = page(None, Some("iris"), LocalTaskWaitKind::Question);
        assert_eq!(unread.route, "/?bot=iris&env=mac");
        for kind in [
            LocalTaskWaitKind::Review,
            LocalTaskWaitKind::Failure,
            LocalTaskWaitKind::KeptWorktree,
        ] {
            let card = page(Some("r1"), Some("iris"), kind);
            assert_eq!(card.tab, "task:k1");
            assert_eq!(card.route, "/?bot=iris&env=mac&task=k1");
        }
        // Nobody but its owner supervises it, so there is no conversation.
        let owned = page(Some("request:q1"), None, LocalTaskWaitKind::Question);
        assert_eq!(owned.route, "/?bot=&env=mac&task=k1");
    }

    #[test]
    fn a_mention_opens_its_comment_and_a_request_a_dialog() {
        let mention = WaitingSubject::Mention {
            workspace_id: "pay".parse().unwrap(),
            task_key: "PAY-1".into(),
            comment_id: "c1".parse().unwrap(),
        };
        assert_eq!(
            mention.page().unwrap().route,
            "/?workspaces=pay&task=PAY-1&taskComment=c1"
        );
        let request = WaitingSubject::WorkspaceRequest {
            workspace_id: "pay".parse().unwrap(),
            request_id: "r1".parse().unwrap(),
        };
        assert_eq!(request.page().unwrap().route, "/?request=r1");
    }
}

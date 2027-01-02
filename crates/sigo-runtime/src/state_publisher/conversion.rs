//! Runtime state file and stream projections (ADR-0082).

use std::io;
use std::path::Path;
use std::time::SystemTime;

use sigo_bots::ShownLoan;
use sigo_protocol::bots::v1::open_task_decision::Decision;
use sigo_protocol::bots::v1::{LocalTask, LocalTaskState};
use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeBotPushAlert, RuntimeBotPushOption, RuntimeConnectorDegradation,
    RuntimeLiveActivity, RuntimeRoutine, RuntimeStateSnapshot, RuntimeTerminalLoan,
    WatchRuntimeStateResponse,
};
use sigo_protocol::runtime_state::{diff_runtime_state, write_runtime_state};

use super::alerts::{Alert, AlertSource, ShownTask, TaskAsk};
use super::{RuntimeStatePublisher, Snapshot};
use crate::{namespace, store_modified};

pub(super) fn persist(
    state_dir: &Path,
    snapshot: &Snapshot,
    store_modified: Option<SystemTime>,
) -> io::Result<()> {
    write_runtime_state(state_dir, &snapshot.into(), store_modified)
}

impl RuntimeStatePublisher {
    /// Returns the latest delta turning `previous` into the current snapshot.
    pub(crate) fn delta_from(
        previous: Option<&Snapshot>,
        next: &Snapshot,
    ) -> WatchRuntimeStateResponse {
        diff_runtime_state(
            previous.map(RuntimeStateSnapshot::from).as_ref(),
            &next.into(),
        )
    }
}

impl From<&Snapshot> for RuntimeStateSnapshot {
    fn from(snapshot: &Snapshot) -> Self {
        let activity = &snapshot.live_activity;
        Self {
            revision: snapshot.revision,
            has_configured_work: snapshot.has_unfinished_attempts
                || !snapshot.bots.is_empty()
                || !snapshot.routines.is_empty(),
            has_webhook_endpoints: snapshot.has_webhook_endpoints,
            demand: Some(sigo_protocol::runtime::v1::RuntimeDemand {
                wake_now: snapshot.demand.wake_now,
                next_wake_at_ms: snapshot.demand.next_wake_at_ms,
            }),
            bots: snapshot
                .bots
                .iter()
                .map(|bot| RuntimeBot {
                    id: bot.id.to_string(),
                    name: bot.name.clone(),
                    status: bot.status.clone(),
                    notifications_muted: bot.notifications_muted,
                })
                .collect(),
            routines: snapshot
                .routines
                .iter()
                .map(|routine| RuntimeRoutine {
                    id: routine.id.to_string(),
                    bot_id: routine.bot_id.to_string(),
                    name: routine.name.clone(),
                    enabled: routine.enabled,
                    trigger_kind: routine.trigger_kind.to_owned(),
                    next_run_at_ms: routine.next_run_at_ms,
                })
                .collect(),
            push_alerts: snapshot.push_alerts.iter().map(Into::into).collect(),
            live_activity: Some(RuntimeLiveActivity {
                running: activity.running,
                waiting: activity.waiting,
                front_title: activity.front_title.clone(),
                front_message: activity.front_message.clone(),
                front_since: activity.front_since,
            }),
            degraded_connectors: snapshot
                .degraded_connectors
                .iter()
                .map(|item| RuntimeConnectorDegradation {
                    connection_id: item.connection_id.to_string(),
                    connector_id: item.connector_id.to_string(),
                    display_name: item.display_name.clone(),
                    message: item.message.clone(),
                    recovery_action: item.recovery_action.clone(),
                })
                .collect(),
            bot_turn_running: snapshot.bot_turn_running,
            loans: snapshot.loans.iter().map(shown_loan).collect(),
        }
    }
}

fn shown_loan(loan: &ShownLoan) -> RuntimeTerminalLoan {
    RuntimeTerminalLoan {
        core_id: loan.terminal.core_id.to_string(),
        terminal_id: loan.terminal.terminal_id.to_string(),
        assignee: Some(sigo_protocol::terminals::v1::LocalTaskAssignee::bot(
            loan.bot_id.to_string(),
            loan.bot_name.clone(),
        )),
        avatar_seed: loan.avatar_seed,
        avatar_tone: loan.avatar_tone,
        task_id: loan.task_id.to_string(),
        since: loan.since,
        bot_answers: loan.bot_answers,
        asks_person: loan.asks_person,
    }
}

/// `None` for a Task whose IDs cannot be read.
pub(super) fn shown_task(task: &LocalTask) -> Option<ShownTask> {
    let asks: Vec<_> = task
        .open_decisions
        .iter()
        .filter_map(|open| open.decision.as_ref())
        .filter(|decision| !shown_by_its_terminal(task, decision))
        .filter_map(|decision| task_ask(task, decision))
        .collect();
    Some(ShownTask {
        id: task.id.parse().ok()?,
        bot_id: task.bot_id.parse().ok()?,
        title: task.title.clone(),
        working: task.state() == LocalTaskState::Working,
        needs_you: task.state() == LocalTaskState::NeedsYou && !asks.is_empty(),
        asks,
    })
}

/// What an agent asks in a Lent terminal is on the row of that terminal in `Agents`, with its push.
fn shown_by_its_terminal(task: &LocalTask, decision: &Decision) -> bool {
    let (Decision::QuestionRequestId(id) | Decision::GuardrailRequestId(id)) = decision else {
        return false;
    };
    let request = task.agent_requests.iter().find(|it| it.id == *id);
    request.is_some_and(|request| {
        let mut attempts = task.attempts.iter();
        attempts.any(|it| it.id == request.attempt_id && it.lent_terminal.is_some())
    })
}

fn task_ask(task: &LocalTask, decision: &Decision) -> Option<TaskAsk> {
    let request = |id: &str| task.agent_requests.iter().find(|it| it.id == id);
    match decision {
        Decision::QuestionRequestId(id) => {
            let request = request(id)?;
            let question = request.questions.first().map(|it| it.text.clone());
            Some(TaskAsk {
                category: "question",
                name: format!("request:{id}"),
                subtitle: "question",
                line: question
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| "The agent waits in its terminal.".to_owned()),
                since: request.asked_at,
            })
        }
        // What it would do can be long or secret, and is read in Sigo before anybody approves it.
        Decision::GuardrailRequestId(id) => {
            let request = request(id)?;
            Some(TaskAsk {
                category: "guardrail",
                name: format!("request:{id}"),
                subtitle: "Guardrail",
                line: request
                    .guardrail
                    .clone()
                    .unwrap_or_else(|| "Approval required.".to_owned()),
                since: request.asked_at,
            })
        }
        Decision::ReviewRevision(number) => {
            let revision = task.revisions.iter().find(|it| it.number == *number)?;
            Some(TaskAsk {
                category: "delivery",
                name: format!("r{number}"),
                subtitle: "delivery",
                line: "Ready for your review.".to_owned(),
                since: revision.presented_at,
            })
        }
        Decision::FailedAttemptId(id) => {
            let attempt = task.attempts.iter().find(|it| it.id == *id)?;
            Some(TaskAsk {
                category: "error",
                name: format!("failure:{id}"),
                subtitle: "failed",
                line: "How should it go on?".to_owned(),
                since: attempt.ended_at.unwrap_or(attempt.created_at),
            })
        }
    }
}

impl AlertSource {
    pub(super) fn card_id(&self) -> String {
        match self {
            AlertSource::Pairing(id) => format!("pairing:{id}"),
            AlertSource::Decision(card) => card.to_string(),
            AlertSource::Task(task, name) => format!("task:{task}:{name}"),
            AlertSource::RoutineTurn(routine, turn)
            | AlertSource::Reply {
                hit: Some((routine, turn)),
                ..
            } => format!("routine:{routine}:{turn}"),
            AlertSource::Reply { turn, hit: None } => format!("reply:{turn}"),
        }
    }

    /// The name of the alert within its Bot. An alert is sent once under it.
    fn name(&self) -> String {
        match self {
            AlertSource::Reply { turn, .. } => format!("reply:{turn}"),
            _ => self.card_id(),
        }
    }
}

impl From<&Alert> for RuntimeBotPushAlert {
    fn from(alert: &Alert) -> Self {
        let card_id = alert.source.card_id();
        Self {
            key: format!(
                "bot:{}:{}:{}",
                alert.environment_id,
                alert.bot_id,
                alert.source.name()
            ),
            category: alert.category.to_owned(),
            environment_id: alert.environment_id.to_string(),
            bot_id: alert.bot_id.to_string(),
            bot_name: alert.bot_name.clone(),
            card_id,
            card_version: alert.card_version,
            task_id: alert.task_id.as_ref().map(ToString::to_string),
            task_number: alert.task_number,
            title: alert.bot_name.clone(),
            message: alert.message.clone(),
            tail: alert.tail.clone(),
            options: alert
                .options
                .iter()
                .map(|(key, label)| RuntimeBotPushOption {
                    key: key.clone(),
                    label: label.clone(),
                })
                .collect(),
            created_at: alert.created_at,
            resolved: alert.resolved || alert.muted,
            expires_at_ms: alert.expires_at_ms,
            conversation_id: alert.conversation_id.as_ref().map(ToString::to_string),
        }
    }
}

/// Connector degradations: reads the fresh `runtime-state.pb` snapshot when available and
/// otherwise inspects the Runtime store directly.
pub(crate) fn connector_degradations(state_dir: &Path) -> Vec<sigo_host_state::DegradedCapability> {
    use sigo_host_state::{DegradedCapability, DegradedCode};

    let snapshot_path = sigo_protocol::runtime_state::runtime_state_path(state_dir);
    let snapshot = sigo_protocol::runtime_state::read_runtime_state(state_dir)
        .ok()
        .flatten();
    let snapshot_time = std::fs::metadata(&snapshot_path).and_then(|meta| meta.modified());
    let snapshot_is_fresh = match (snapshot_time, store_modified(state_dir)) {
        (Ok(snapshot), Some(store)) => snapshot >= store,
        (Ok(_), None) => true,
        _ => false,
    };
    if let Some(snapshot) = snapshot.filter(|_| snapshot_is_fresh) {
        return snapshot
            .degraded_connectors
            .into_iter()
            .map(|item| DegradedCapability {
                module: format!("connector:{}", item.connection_id),
                code: DegradedCode::CredentialUnavailable,
                message: item.message,
                recovery_action: item.recovery_action,
            })
            .collect();
    }
    namespace::inspect_connectors(state_dir)
        .into_iter()
        .map(|item| DegradedCapability {
            module: format!("connector:{}", item.connection_id),
            code: DegradedCode::CredentialUnavailable,
            message: item.message,
            recovery_action: item.recovery_action,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::alerts::{build_alerts, build_live_activity};
    use super::super::{Bot, Routine, RuntimeDemand};
    use super::*;
    use crate::wake::RuntimeActivityTracker;
    use sigo_bots::{
        AttemptExecutor, AttemptId, AttemptInput, BotsServiceState, BotsStore, Config,
        DecisionCardView, EffectOutcome, EventId, OwnerScope, PendingEffect,
        SavedCoreSelectionPort, SupervisorCommand, UnreadReply, WorkDirectory,
    };
    use sigo_protocol::bots::v1::{
        AgentRequestQuestion, AgentRequestState, AttemptRequest, BotAvatar, CreateBotRequest,
        LentTerminalRef, OpenTaskDecision, TaskAttempt,
    };
    use sigo_protocol::runtime_state::read_runtime_state;
    use sigo_rpc::generated::Message;
    use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
    use sigo_types::BoxFuture;
    use sigo_types::id::{BotId, ConversationId, TaskId};
    use std::collections::{HashMap, HashSet};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio_util::sync::CancellationToken;
    use tokio_util::task::TaskTracker;

    #[test]
    fn persisted_snapshot_excludes_process_state_but_turn_delta_includes_it() {
        let state_dir = std::env::temp_dir().join(format!("sigo-state-{}", uuid::Uuid::new_v4()));
        let mut snapshot = Snapshot {
            revision: 3,
            has_webhook_endpoints: false,
            has_unfinished_attempts: false,
            demand: RuntimeDemand {
                wake_now: false,
                next_wake_at_ms: Some(42),
            },
            bots: vec![Bot {
                id: "bot".parse().unwrap(),
                name: "Iris".to_owned(),
                status: "active".to_owned(),
                notifications_muted: true,
            }],
            routines: vec![Routine {
                id: "job".parse().unwrap(),
                bot_id: "bot".parse().unwrap(),
                name: "Audit".to_owned(),
                enabled: true,
                trigger_kind: "schedule",
                next_run_at_ms: Some(42),
            }],
            push_alerts: Vec::new(),
            reports: Vec::new(),
            live_activity: build_live_activity(&HashMap::new(), &[], &[]),
            degraded_connectors: Vec::new(),
            bot_turn_running: false,
            loans: Vec::new(),
        };
        let previous = snapshot.clone();
        snapshot.revision = 4;
        snapshot.bot_turn_running = true;
        persist(&state_dir, &snapshot, None).unwrap();
        let bytes = std::fs::read(state_dir.join("runtime-state.pb")).unwrap();
        std::fs::remove_dir_all(state_dir).unwrap();
        assert_eq!(
            bytes,
            b"\x08\x04\x10\x01\x22\x02\x10\x2a\x2a\x15\x0a\x03bot\x12\x04Iris\x1a\x06active\x20\x01\x32\x1f\x0a\x03job\x12\x03bot\x1a\x05Audit\x20\x01\x2a\x08schedule\x30\x2a\x42\x00"
        );
        let delta = RuntimeStatePublisher::delta_from(Some(&previous), &snapshot);
        assert_eq!(delta.encode_to_vec(), b"\x08\x04\x50\x01");
    }

    fn no_sides() -> HashSet<ConversationId> {
        HashSet::new()
    }

    #[test]
    fn an_alert_names_the_side_conversation_of_its_card_and_no_other_conversation() {
        let card = |id: &str, conversation: &str| {
            serde_json::from_value::<DecisionCardView>(serde_json::json!({
                "id": id, "botId": "iris", "conversationId": conversation, "kind": "question",
                "status": "pending", "version": 1, "payload": {}, "createdAt": 9, "updatedAt": 9,
            }))
            .unwrap()
        };
        let bot = Bot {
            id: "iris".parse().unwrap(),
            name: "Iris".to_owned(),
            status: String::new(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let cards = [card("c1", "side_refunds"), card("c2", "iris")];
        let sides = HashSet::from(["side_refunds".parse().unwrap()]);
        let named: Vec<_> = build_alerts(&"env".parse().unwrap(), &bots, &cards, &sides, &[], &[])
            .iter()
            .map(|alert| RuntimeBotPushAlert::from(alert).conversation_id)
            .collect();
        assert_eq!(named, [Some("side_refunds".to_owned()), None]);
    }

    #[test]
    fn decision_alert_preserves_protobuf_identity_and_optional_fields() {
        let card: DecisionCardView = serde_json::from_str(
            r#"{"id":"card1","botId":"bot1","conversationId":"bot1","taskId":"task1","taskNumber":3,"kind":"question","status":"pending","version":1,"payload":{"title":"Why","prompt":"Check"},"createdAt":42,"updatedAt":42}"#,
        ).unwrap();
        let bot = Bot {
            id: "bot1".parse().unwrap(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let alerts = build_alerts(
            &"env".parse().unwrap(),
            &bots,
            &[card],
            &no_sides(),
            &[],
            &[],
        );
        let alert = RuntimeBotPushAlert::from(&alerts[0]);
        assert_eq!(alert.encode_to_vec(), b"\x0a\x12bot:env:bot1:card1\x12\x08question\x1a\x03env\x22\x04bot1\x2a\x04Iris\x32\x05card1\x38\x01\x42\x05task1\x48\x03\x52\x04Iris\x5a\x12#3 Why \xc2\xb7 question\x62\x05Check\x70\x2a");
    }

    #[test]
    fn a_routine_delivery_shows_the_name_and_only_the_first_report_line() {
        let bot = Bot {
            id: "bot1".parse().unwrap(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let report = sigo_routines::PushableRoutineReport {
            conversation_id: "conv_1".parse().unwrap(),
            routine_id: "rtn_1".parse().unwrap(),
            bot_id: bot.id.clone(),
            turn_id: "turn_1".parse().unwrap(),
            routine_name: "Morning brief".to_owned(),
            report: "Three changes.\nDetails follow.".to_owned(),
            is_failure: false,
            created_at: 42,
        };
        let alerts = build_alerts(
            &"env".parse().unwrap(),
            &bots,
            &[],
            &no_sides(),
            &[],
            &[report],
        );
        let alert = RuntimeBotPushAlert::from(&alerts[0]);
        assert_eq!(alert.card_id, "routine:rtn_1:turn_1");
        assert_eq!(alert.message, "Morning brief");
        assert_eq!(alert.tail, ["Three changes."]);
    }

    #[test]
    fn an_unread_answer_names_its_turn_and_leads_to_its_conversation() {
        let bot = Bot {
            id: "bot1".parse().unwrap(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let reply = |turn: &str, conversation: &str, scope, title: Option<&str>| UnreadReply {
            bot_id: bot.id.clone(),
            turn_id: turn.parse().unwrap(),
            conversation_id: conversation.parse().unwrap(),
            scope,
            title: title.map(ToOwned::to_owned),
            task_id: None,
            text: "All done.".to_owned(),
            finished_at: 42,
        };
        let report = sigo_routines::PushableRoutineReport {
            conversation_id: "routine_1".parse().unwrap(),
            routine_id: "rtn_1".parse().unwrap(),
            bot_id: bot.id.clone(),
            turn_id: "turn_hit".parse().unwrap(),
            routine_name: "Morning brief".to_owned(),
            report: "Three changes.".to_owned(),
            is_failure: false,
            created_at: 1,
        };
        let alerts = super::super::alerts::replies(
            &"env".parse().unwrap(),
            &bots,
            &[
                reply("turn_1", "bot1", OwnerScope::Main, None),
                reply("turn_2", "side_1", OwnerScope::Side, Some("Refunds")),
                reply("turn_3", "routine_1", OwnerScope::Routine, None),
            ],
            &[report],
        );
        let alerts: Vec<_> = alerts.iter().map(RuntimeBotPushAlert::from).collect();
        let [main, side, routine] = &alerts[..] else {
            panic!("{alerts:?}")
        };
        assert_eq!(main.key, "bot:env:bot1:reply:turn_1");
        assert_eq!((&*main.category, &*main.message), ("reply", "All done."));
        assert_eq!(main.conversation_id, None);
        assert_eq!(side.conversation_id.as_deref(), Some("side_1"));
        assert_eq!((&*side.message, &*side.tail[0]), ("Refunds", "All done."));
        assert_eq!(routine.key, "bot:env:bot1:reply:turn_3");
        assert_eq!(routine.card_id, "routine:rtn_1:turn_hit");
    }

    #[test]
    fn a_routine_failure_reaches_the_owner_even_when_reports_are_muted() {
        let bot = Bot {
            id: "bot1".parse().unwrap(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: true,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let failure = sigo_routines::PushableRoutineReport {
            conversation_id: "conv_1".parse().unwrap(),
            routine_id: "rtn_1".parse().unwrap(),
            bot_id: bot.id.clone(),
            turn_id: "turn_2".parse().unwrap(),
            routine_name: "Morning brief".to_owned(),
            report: "Linear is unavailable. Open Connectors.".to_owned(),
            is_failure: true,
            created_at: 42,
        };
        let alerts = build_alerts(
            &"env".parse().unwrap(),
            &bots,
            &[],
            &no_sides(),
            &[],
            &[failure],
        );
        let alert = RuntimeBotPushAlert::from(&alerts[0]);
        assert!(!alert.resolved);
        assert_eq!(alert.tail, ["Linear is unavailable. Open Connectors."]);
    }

    struct Outside;

    impl AttemptExecutor for Outside {
        fn carry_out<'a>(&'a self, _effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
            Box::pin(std::future::ready(EffectOutcome::NotYet))
        }
    }

    impl SavedCoreSelectionPort for Outside {
        fn saved_core_socket(
            &self,
        ) -> BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>> {
            Box::pin(std::future::ready(Ok(None)))
        }
    }

    #[test]
    fn what_an_agent_asks_its_owner_is_one_alert_until_it_is_decided() {
        let request = |id: &str, state: AgentRequestState| AttemptRequest {
            id: id.to_owned(),
            state: state.into(),
            command: "git push origin main".to_owned(),
            questions: vec![AgentRequestQuestion {
                text: "Which color?".to_owned(),
                ..AgentRequestQuestion::default()
            }],
            asked_at: 7,
            ..AttemptRequest::default()
        };
        let open = |decision| OpenTaskDecision {
            decision: Some(decision),
        };
        let mut task = LocalTask {
            id: "t1".to_owned(),
            bot_id: "iris".to_owned(),
            title: "Fix the login page".to_owned(),
            state: LocalTaskState::NeedsYou.into(),
            agent_requests: vec![
                request("q1", AgentRequestState::WaitsForOwner),
                AttemptRequest {
                    guardrail: Some("Merge to main".to_owned()),
                    ..request("p1", AgentRequestState::WaitsForOwner)
                },
                // The Bot is still at it, so nobody is asked.
                request("b1", AgentRequestState::WithBot),
            ],
            open_decisions: vec![
                open(Decision::QuestionRequestId("q1".to_owned())),
                open(Decision::GuardrailRequestId("p1".to_owned())),
            ],
            ..LocalTask::default()
        };
        let iris = |notifications_muted| Bot {
            id: "iris".parse().unwrap(),
            name: "Iris".to_owned(),
            status: String::new(),
            notifications_muted,
        };
        let alerts = |task: &LocalTask, bot: &Bot| -> Vec<RuntimeBotPushAlert> {
            let bots = HashMap::from([(&bot.id, bot)]);
            let tasks = [shown_task(task).unwrap()];
            build_alerts(
                &"env".parse().unwrap(),
                &bots,
                &[],
                &no_sides(),
                &tasks,
                &[],
            )
            .iter()
            .map(Into::into)
            .collect()
        };
        let bot = iris(false);
        let bots = HashMap::from([(&bot.id, &bot)]);
        let mut asks = shown_task(&task).unwrap();
        asks.asks.push(TaskAsk {
            category: "delivery",
            name: "r3".to_owned(),
            subtitle: "delivery",
            line: "Ready for your review.".to_owned(),
            since: 8,
        });
        let mut decisions = build_alerts(
            &"env".parse().unwrap(),
            &bots,
            &[],
            &no_sides(),
            &[asks],
            &[],
        );
        decisions[0].tail.clear();
        let question = decisions[0].decision_notice().unwrap();
        assert_eq!(question.card.as_str(), "task:t1:request:q1");
        assert_eq!(question.summary, "Fix the login page · question");
        assert!(matches!(
            question.source,
            sigo_chat_apps::NoticeSource::Task
        ));
        let review = decisions[2].decision_notice().unwrap();
        assert_eq!(review.kind, sigo_chat_apps::NoticeKind::Review);
        assert_eq!(review.card.as_str(), "task:t1:r3");
        assert!(matches!(review.source, sigo_chat_apps::NoticeSource::Task));
        let shown: Vec<_> = alerts(&task, &iris(false))
            .into_iter()
            .map(|it| {
                (
                    it.key,
                    it.category,
                    it.message,
                    it.tail.concat(),
                    it.resolved,
                )
            })
            .collect();
        assert_eq!(
            shown,
            [
                (
                    "bot:env:iris:task:t1:request:q1".to_owned(),
                    "question".to_owned(),
                    "Fix the login page · question".to_owned(),
                    "Which color?".to_owned(),
                    false,
                ),
                (
                    "bot:env:iris:task:t1:request:p1".to_owned(),
                    "guardrail".to_owned(),
                    "Fix the login page · Guardrail".to_owned(),
                    "Merge to main".to_owned(),
                    false,
                ),
            ]
        );
        assert!(alerts(&task, &iris(true)).iter().all(|it| it.resolved));
        let bot = iris(false);
        let bots = HashMap::from([(&bot.id, &bot)]);
        let activity = build_live_activity(&bots, &[shown_task(&task).unwrap()], &[]);
        assert_eq!(activity.front_since, Some(7));
        assert_eq!(activity.waiting, 1);
        // A card about that Task is the same Task, and any other card is one more.
        let card = |task_id: Option<&str>| {
            let card = serde_json::json!({
                "id": "c1", "botId": "iris", "conversationId": "iris", "taskId": task_id, "kind": "question",
                "status": "pending", "version": 1, "payload": {}, "createdAt": 9, "updatedAt": 9,
            });
            serde_json::from_value::<DecisionCardView>(card).unwrap()
        };
        let cards = [card(Some("t1")), card(None)];
        let waiting = |cards: &[DecisionCardView]| {
            build_live_activity(&bots, &[shown_task(&task).unwrap()], cards).waiting
        };
        assert_eq!(waiting(&cards[..1]), 1);
        assert_eq!(waiting(&cards), 2);
        task.open_decisions.clear();
        assert_eq!(alerts(&task, &iris(false)), []);
    }

    #[test]
    fn a_card_about_a_connection_is_pushed_in_its_own_words() {
        let card = serde_json::json!({
            "id": "c1", "botId": "iris", "conversationId": "iris", "kind": "connector", "status": "pending", "version": 1,
            "payload": { "title": "Linear needs you to sign in again", "ask": "reconnect" },
            "createdAt": 9, "updatedAt": 9,
        });
        let card: DecisionCardView = serde_json::from_value(card).unwrap();
        let bot = Bot {
            id: "iris".parse().unwrap(),
            name: "Iris".to_owned(),
            status: String::new(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let cards = [card];
        let alerts = build_alerts(
            &"env".parse().unwrap(),
            &bots,
            &cards,
            &no_sides(),
            &[],
            &[],
        );
        let [alert] = &alerts[..] else {
            panic!("one alert");
        };
        // A category that the phone knows, and that has no answer on the lock screen.
        assert_eq!(alert.category, "guardrail");
        assert_eq!(alert.message, "Linear needs you to sign in again");
        assert_eq!(alert.options, []);
        assert!(!alert.resolved);
        let activity = build_live_activity(&bots, &[], &cards);
        assert_eq!(activity.waiting, 1);
        assert_eq!(
            activity.front_message.as_deref(),
            Some(alert.message.as_str())
        );
    }

    #[test]
    fn a_question_in_a_lent_terminal_is_shown_by_that_terminal_only() {
        let lent = |id: &str, lent_terminal| TaskAttempt {
            id: id.to_owned(),
            lent_terminal,
            ..TaskAttempt::default()
        };
        let request = |id: &str| AttemptRequest {
            id: id.to_owned(),
            attempt_id: "a1".to_owned(),
            ..AttemptRequest::default()
        };
        let open = |decision| OpenTaskDecision {
            decision: Some(decision),
        };
        let mut task = LocalTask {
            id: "t1".to_owned(),
            bot_id: "iris".to_owned(),
            state: LocalTaskState::NeedsYou.into(),
            attempts: vec![lent("a1", Some(LentTerminalRef::default()))],
            agent_requests: vec![request("q1"), request("p1")],
            open_decisions: vec![
                open(Decision::QuestionRequestId("q1".to_owned())),
                open(Decision::GuardrailRequestId("p1".to_owned())),
            ],
            ..LocalTask::default()
        };
        let shown = shown_task(&task).unwrap();
        assert!(shown.asks.is_empty());
        assert!(!shown.needs_you && !shown.working);

        // A failure has no other row.
        task.open_decisions
            .push(open(Decision::FailedAttemptId("a1".to_owned())));
        let shown = shown_task(&task).unwrap();
        assert!(shown.needs_you);
        assert_eq!(shown.asks.len(), 1);
        task.open_decisions.pop();

        // The Bot started this agent itself, so its terminal is not in `Agents`.
        task.attempts = vec![lent("a1", None)];
        assert_eq!(shown_task(&task).unwrap().asks.len(), 2);
    }

    async fn publishes_a_bot(
        name: &str,
        token: &CancellationToken,
        tracker: &TaskTracker,
    ) -> (PathBuf, Arc<BotsServiceState>, BotId, RuntimeStatePublisher) {
        let (state_dir, state, publisher) = publisher(name, token, tracker).await;
        let created = state.create_bot(CreateBotRequest {
            name: "Foreman".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            agent_driver: "claude-code".to_owned(),
            ..CreateBotRequest::default()
        });
        let bot: BotId = created.await.unwrap().bot.unwrap().id.parse().unwrap();
        (state_dir, state, bot, publisher)
    }

    async fn publisher(
        name: &str,
        token: &CancellationToken,
        tracker: &TaskTracker,
    ) -> (PathBuf, Arc<BotsServiceState>, RuntimeStatePublisher) {
        let state_dir = std::env::temp_dir().join(format!("sigo-{name}-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&state_dir).unwrap();
        let config = Config::new(
            &state_dir,
            "env-test".parse().unwrap(),
            None,
            BotsStore::open_in_state_dir(&state_dir).await.unwrap(),
            Arc::new(RuntimeActivityTracker::default()),
            token.clone(),
            token.clone(),
            tracker.clone(),
            Arc::new(Outside),
        )
        .with_attempt_executor(Arc::new(Outside));
        let state = Arc::new(BotsServiceState::open(config).await.unwrap());
        let publisher = RuntimeStatePublisher::new(
            state_dir.clone(),
            "env-test".parse().unwrap(),
            Some(Arc::clone(&state)),
            None,
            None,
        );
        (state_dir, state, publisher)
    }

    #[tokio::test]
    async fn a_personal_attempt_keeps_the_runtime_configured_only_until_it_ends() {
        let (token, tracker) = (CancellationToken::new(), TaskTracker::new());
        let (state_dir, state, publisher) = publisher("personal", &token, &tracker).await;
        let work = state.local_tasks().unwrap();
        let tasks = work.tasks;
        let task = TaskId::from_static("t1");
        let new = NewLocalTask {
            id: task.clone(),
            title: TaskTitle::try_from("Fix it").unwrap(),
            description: TaskDescription::try_from("").unwrap(),
            created_by: TaskAuthor::Person,
        };
        work.attempts
            .sqlite()
            .write(move |conn| {
                tasks.create(conn, &new, 1).unwrap();
                Ok(())
            })
            .unwrap();
        let attempt = AttemptId::from_static("a1");
        let start = AttemptInput::Owner(sigo_bots::OwnerCommand::Start {
            attempt: attempt.clone(),
            place: sigo_bots::StartPlace::Terminal {
                terminal: sigo_bots::LentTerminal(sigo_types::id::TerminalRef {
                    core_id: "core".parse().unwrap(),
                    terminal_id: "terminal".parse().unwrap(),
                }),
                conversation: "session".parse().unwrap(),
                directory: "/repo".into(),
            },
        });
        work.attempts
            .apply(&task, EventId::new("start"), start)
            .await
            .unwrap();
        publisher.publish_now().await;
        let snapshot = read_runtime_state(&state_dir).unwrap().unwrap();
        assert_eq!(snapshot.bots, []);
        assert!(snapshot.has_configured_work);
        assert!(snapshot.demand.unwrap().wake_now);
        let lost = AttemptInput::System(sigo_bots::SystemEvent::TerminalLost { attempt });
        work.attempts
            .apply(&task, EventId::new("lost"), lost)
            .await
            .unwrap();
        publisher.publish_now().await;
        assert!(
            !read_runtime_state(&state_dir)
                .unwrap()
                .is_some_and(|snapshot| snapshot.has_configured_work)
        );
        token.cancel();
        tracker.close();
        tracker.wait().await;
        state.close().await;
        let _ = std::fs::remove_dir_all(&state_dir);
    }

    async fn dispatch(state: &BotsServiceState, bot: &BotId, task: &TaskId) {
        let new = NewLocalTask {
            id: task.clone(),
            title: TaskTitle::try_from("Fix it").unwrap(),
            description: TaskDescription::try_from("").unwrap(),
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        let work = state.local_tasks().unwrap();
        let tasks = work.tasks;
        work.attempts
            .register(task, move |conn, now| Ok(tasks.create(conn, &new, now)?))
            .await
            .unwrap();
        let dispatch = AttemptInput::Supervisor(SupervisorCommand::Dispatch {
            attempt: AttemptId::from_static("a1"),
            directory: WorkDirectory::Named("/repo".into()),
        });
        work.attempts
            .apply(task, EventId::new("e1"), dispatch)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn unchanged_work_retries_a_failed_snapshot_without_publishing_another_revision() {
        let (token, tracker) = (CancellationToken::new(), TaskTracker::new());
        let (state_dir, state, _, publisher) =
            publishes_a_bot("retry-snapshot", &token, &tracker).await;
        let mut updates = publisher.subscribe();
        let path = sigo_protocol::runtime_state::runtime_state_path(&state_dir);
        std::fs::create_dir(&path).unwrap();
        publisher.publish_now().await;
        assert_eq!(updates.borrow_and_update().as_ref().unwrap().revision, 1);
        std::fs::remove_dir(&path).unwrap();

        publisher.publish_now().await;
        assert!(!updates.has_changed().unwrap());
        let saved = read_runtime_state(&state_dir).unwrap().unwrap();
        assert!(saved.has_configured_work);
        assert_eq!(saved.revision, 1);

        state.close().await;
        let _ = std::fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn a_dispatched_attempt_is_written_down_as_a_reason_to_start_again() {
        let (token, tracker) = (CancellationToken::new(), TaskTracker::new());
        let (state_dir, state, bot, publisher) = publishes_a_bot("demand", &token, &tracker).await;
        let mut published = publisher.subscribe();
        publisher.spawn_loop(&tracker, token.clone());
        published.changed().await.unwrap();
        let initial = read_runtime_state(&state_dir).unwrap().unwrap();
        assert!(!initial.demand.unwrap().wake_now);

        dispatch(&state, &bot, &"t1".parse().unwrap()).await;
        // A refresh spanning dispatch can see the new demand with the old task list.
        // The publisher writes the file before notifying subscribers.
        let running = published.wait_for(|snapshot| {
            snapshot
                .as_ref()
                .is_some_and(|s| s.live_activity.running > 0)
        });
        tokio::time::timeout(Duration::from_secs(5), running)
            .await
            .expect("the dispatched attempt is published")
            .unwrap();
        let snapshot = read_runtime_state(&state_dir).unwrap().unwrap();
        assert!(snapshot.demand.unwrap().wake_now);
        assert_eq!(snapshot.live_activity.unwrap().running, 1);

        token.cancel();
        tracker.close();
        tracker.wait().await;
        state.close().await;
        let _ = std::fs::remove_dir_all(&state_dir);
    }

    #[tokio::test]
    async fn work_that_cannot_be_read_is_published_as_it_was_last() {
        let (token, tracker) = (CancellationToken::new(), TaskTracker::new());
        let (state_dir, state, bot, publisher) =
            publishes_a_bot("unreadable", &token, &tracker).await;
        dispatch(&state, &bot, &"t1".parse().unwrap()).await;
        let sqlite = state.local_tasks().unwrap().attempts.sqlite().clone();
        let sql = |text: &'static str| {
            sqlite
                .write(move |conn| Ok(conn.execute_batch(text)?))
                .unwrap();
        };
        sql(
            "INSERT INTO attempt_terminals (task_id, terminal, hold, title, directory, device_label, attached_at,
                drafted, agent)
             VALUES ('t1', '{\"lent\":{\"coreId\":\"main\",\"terminalId\":\"t9\"}}', 'held', 'claude',
                '/repo', '', 1, 1, 'busy')",
        );
        let published = publisher.subscribe();
        let shown = || {
            let snapshot = published.borrow().clone().unwrap();
            (snapshot.live_activity, snapshot.loans.len())
        };
        publisher.publish_now().await;
        let before = shown();
        assert_eq!(before.1, 1);

        sql("UPDATE attempt_terminals SET conversation_id = ''");
        state.open_local_tasks().await.unwrap_err();
        state.terminal_loans().await.unwrap_err();
        publisher.publish_now().await;
        assert!(shown() == before);

        sql("DELETE FROM attempt_terminals WHERE attached_at IS NOT NULL");
        publisher.publish_now().await;
        assert_eq!(shown().1, 0);

        token.cancel();
        tracker.close();
        tracker.wait().await;
        state.close().await;
        let _ = std::fs::remove_dir_all(&state_dir);
    }
}

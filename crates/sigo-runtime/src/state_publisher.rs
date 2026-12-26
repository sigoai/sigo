//! Atomic `runtime-state.pb` snapshot publisher and incremental push broadcaster (ADR-0082).
//!
//! `sigo-runtime` owns the only connection to `bots.sqlite`; the Host daemon consumes the
//! compact snapshot file plus deltas pushed over `RuntimeInternalService/WatchRuntimeState`.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use sigo_bots::{BotsServiceState, DecisionCardView, StreamEventEnvelope};
use sigo_protocol::bots::v1::open_task_decision::Decision;
use sigo_protocol::bots::v1::{LocalTask, LocalTaskState};
use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeBotPushAlert, RuntimeBotPushOption, RuntimeConnectorDegradation,
    RuntimeDemand, RuntimeLiveActivity, RuntimeRoutine, RuntimeStateSnapshot,
};
use sigo_protocol::runtime_state::{diff_runtime_state, write_runtime_state};
use sigo_routines::{RoutineRuntimeSnapshot, RoutinesServiceState};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Notify, broadcast, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

const PUSH_TTL_MS: i64 = 24 * 60 * 60 * 1000;

/// Shared handle to the Runtime snapshot publisher.
#[derive(Clone)]
pub(crate) struct RuntimeStatePublisher {
    inner: Arc<PublisherInner>,
}

struct PublisherInner {
    state_dir: PathBuf,
    environment_id: String,
    /// `None` while the namespace has migration drift: its state is then published as empty.
    bots: Option<Arc<BotsServiceState>>,
    /// `None` while the namespace has migration drift.
    routines: Option<Arc<RoutinesServiceState>>,
    current: Mutex<Option<RuntimeStateSnapshot>>,
    updates: watch::Sender<Option<RuntimeStateSnapshot>>,
    notify: Arc<Notify>,
}

impl RuntimeStatePublisher {
    pub(crate) fn new(
        state_dir: PathBuf,
        environment_id: String,
        bots: Option<Arc<BotsServiceState>>,
        routines: Option<Arc<RoutinesServiceState>>,
    ) -> Self {
        let (updates, _) = watch::channel(None);
        Self {
            inner: Arc::new(PublisherInner {
                state_dir,
                environment_id,
                bots,
                routines,
                current: Mutex::new(None),
                updates,
                notify: Arc::new(Notify::new()),
            }),
        }
    }

    pub(crate) fn notify(&self) {
        self.inner.notify.notify_one();
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<Option<RuntimeStateSnapshot>> {
        self.inner.updates.subscribe()
    }

    /// Spawns the event-driven publisher loop onto the Runtime `TaskTracker`.
    pub(crate) fn spawn_loop(&self, tracker: &TaskTracker, token: CancellationToken) {
        let publisher = self.clone();
        let mut bot_events = publisher.subscribe_bot_events();
        let mut bot_turn_running = publisher
            .inner
            .bots
            .as_ref()
            .map(|bots| bots.turns.watch_running());
        let mut local_work = publisher
            .inner
            .bots
            .as_ref()
            .and_then(|bots| bots.watch_local_work());
        tracker.spawn(async move {
            publisher.publish_now();
            loop {
                tokio::select! {
                    biased;
                    () = token.cancelled() => break,
                    () = publisher.inner.notify.notified() => {}
                    () = changed(&mut bot_turn_running) => {}
                    // Written at once: a crash must not lose who has to be started again.
                    () = changed(&mut local_work) => {}
                    evt = next_bot_event(&mut bot_events) => {
                        if matches!(evt, Err(broadcast::error::RecvError::Closed)) {
                            bot_events = publisher.subscribe_bot_events();
                        }
                    }
                }
                // Coalesce a burst of events before recomputing.
                tokio::select! {
                    biased;
                    () = token.cancelled() => break,
                    () = tokio::time::sleep(Duration::from_millis(10)) => {}
                }
                publisher.publish_now();
            }
        });
    }

    fn subscribe_bot_events(&self) -> Option<broadcast::Receiver<StreamEventEnvelope>> {
        self.inner.bots.as_ref().map(|bots| bots.subscribe_events())
    }

    /// Recomputes the snapshot, persists it atomically, and pushes a delta to subscribers.
    pub(crate) fn publish_now(&self) {
        let now_ms = SystemClock.now().0;
        let previous = self.inner.current.lock_unpoisoned().clone();
        // Taken before the store is read: a change during the computation must make this file stale.
        let store_modified = crate::store_modified(&self.inner.state_dir);
        let mut next = self.compute_snapshot(now_ms);
        let mut comparable = next.clone();
        comparable.revision = previous.as_ref().map_or(0, |snapshot| snapshot.revision);
        if previous
            .as_ref()
            .is_some_and(|previous| *previous == comparable)
        {
            return;
        }
        let revision = previous
            .as_ref()
            .map_or(1, |snapshot| snapshot.revision.saturating_add(1));
        next.revision = revision;
        if let Err(err) = write_runtime_state(&self.inner.state_dir, &next, store_modified) {
            tracing::warn!(%err, "Failed to persist runtime-state.pb");
        }
        *self.inner.current.lock_unpoisoned() = Some(next.clone());
        self.inner.updates.send_replace(Some(next));
    }

    /// Returns the latest delta turning `previous` into the current snapshot.
    pub(crate) fn delta_from(
        previous: Option<&RuntimeStateSnapshot>,
        next: &RuntimeStateSnapshot,
    ) -> sigo_protocol::runtime::v1::WatchRuntimeStateResponse {
        diff_runtime_state(previous, next)
    }

    fn compute_snapshot(&self, now_ms: i64) -> RuntimeStateSnapshot {
        let bots_state = self.inner.bots.as_ref();
        let bots = bots_state
            .and_then(|state| state.list_bots().ok())
            .map(|resp| resp.bots)
            .unwrap_or_default();
        let routines_snapshot = self
            .inner
            .routines
            .as_ref()
            .map(|routines| routines.runtime_snapshot(now_ms))
            .unwrap_or_default();
        let muted: HashSet<String> = routines_snapshot.muted_bot_ids.iter().cloned().collect();
        let tasks = bots_state
            .and_then(|state| state.local_tasks().ok()?.open_tasks().ok())
            .unwrap_or_default();
        let cards = bots_state
            .and_then(|state| state.list_push_decision_cards().ok())
            .unwrap_or_default();

        let bot_entries: Vec<RuntimeBot> = bots
            .iter()
            .map(|bot| RuntimeBot {
                id: bot.id.clone(),
                name: bot.name.clone(),
                status: bot.status.clone(),
                notifications_muted: muted.contains(&bot.id),
            })
            .collect();
        let routine_entries: Vec<RuntimeRoutine> = routines_snapshot
            .routines
            .iter()
            .map(|routine| RuntimeRoutine {
                id: routine.id.clone(),
                bot_id: routine.bot_id.clone(),
                name: routine.name.clone(),
                enabled: routine.enabled,
                trigger_kind: sigo_routines::routine_trigger_kind(routine).to_owned(),
                next_run_at_ms: routine.has_next_run_at.then_some(routine.next_run_at),
            })
            .collect();

        let bots_map: HashMap<String, (String, String)> = bots
            .iter()
            .map(|bot| (bot.id.clone(), (bot.name.clone(), bot.status.clone())))
            .collect();
        let mut push_alerts =
            build_card_alerts(&self.inner.environment_id, &bots_map, &muted, &cards);
        push_alerts.extend(build_task_alerts(
            &self.inner.environment_id,
            &bots_map,
            &muted,
            &tasks,
        ));
        push_alerts.extend(build_routine_alerts(
            &self.inner.environment_id,
            &bots_map,
            &muted,
            &routines_snapshot,
        ));
        let live_activity = build_live_activity(&bots_map, &muted, &tasks, &cards);

        let degraded_connectors: Vec<RuntimeConnectorDegradation> =
            sigo_connectors::ConnectorsServiceState::inspect_connector_degradations(
                &self.inner.state_dir,
            )
            .into_iter()
            .map(|item| RuntimeConnectorDegradation {
                connection_id: item.connection_id,
                connector_id: item.connector_id,
                display_name: item.display_name,
                message: item.message,
                recovery_action: item.recovery_action,
            })
            .collect();

        let bots_pending =
            bots_state.is_some_and(|state| state.has_pending_durable_work().unwrap_or(false));
        let routines_pending = self
            .inner
            .routines
            .as_ref()
            .is_some_and(|routines| routines.has_pending_durable_work());
        // A Routine runs as a turn of its Bot, so without readable Bots none is due.
        let routines_runnable = bots_state.is_some();
        let wake_now =
            bots_pending || (routines_runnable && (routines_pending || routines_snapshot.due_now));
        let has_configured_work = !bot_entries.is_empty() || !routine_entries.is_empty();
        RuntimeStateSnapshot {
            revision: 0,
            has_configured_work,
            has_webhook_endpoints: routines_snapshot.has_webhook_endpoints,
            demand: Some(RuntimeDemand {
                wake_now,
                next_wake_at_ms: routines_snapshot
                    .next_wake_at_ms
                    .filter(|_| routines_runnable),
            }),
            bots: bot_entries,
            routines: routine_entries,
            push_alerts,
            live_activity: Some(live_activity),
            degraded_connectors,
            bot_turn_running: self
                .inner
                .bots
                .as_ref()
                .is_some_and(|bots| *bots.turns.watch_running().borrow()),
            loans: bots_state
                .and_then(|state| state.terminal_loans().ok())
                .unwrap_or_default(),
        }
    }
}

/// The next Bot event; never resolves while the `bots` namespace has no event source.
pub(crate) async fn next_bot_event(
    events: &mut Option<broadcast::Receiver<StreamEventEnvelope>>,
) -> Result<StreamEventEnvelope, broadcast::error::RecvError> {
    match events {
        Some(events) => events.recv().await,
        None => std::future::pending().await,
    }
}

/// Returns at the next change; never without a source, as with migration drift.
async fn changed<T>(source: &mut Option<watch::Receiver<T>>) {
    if let Some(source) = source
        && source.changed().await.is_ok()
    {
        return;
    }
    std::future::pending::<()>().await;
}

fn parse_push_category(kind: &str) -> Option<&'static str> {
    match kind {
        "guardrail" => Some("guardrail"),
        "delivery" => Some("delivery"),
        "error" => Some("error"),
        "question" => Some("question"),
        _ => None,
    }
}

fn format_card_subtitle(category: &str, payload: &Value, task_number: Option<u64>) -> String {
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("Bot decision");
    let prefix = match task_number {
        Some(num) => format!("#{num} "),
        None => String::new(),
    };
    let suffix = match category {
        "guardrail" => "Guardrail",
        "delivery" => "delivery",
        "error" => "failed",
        "question" => "question",
        _ => "alert",
    };
    format!("{prefix}{title} · {suffix}")
}

fn format_card_tail(category: &str, payload: &Value) -> Vec<String> {
    match category {
        "guardrail" => {
            let lead = payload
                .get("detail")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .or_else(|| payload.get("ruleLabel").and_then(Value::as_str))
                .unwrap_or("Approval required.")
                .to_owned();
            vec![lead, "Open Sigo to review, then approve.".to_owned()]
        }
        "delivery" => {
            let first = payload
                .get("summary")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty());
            match first {
                Some(line) => vec![format!("{line} Ready for your review.")],
                None => vec!["Ready for your review.".to_owned()],
            }
        }
        "error" => {
            let summary = payload
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("Bot turn failed.")
                .to_owned();
            vec![summary]
        }
        "question" => {
            let prompt = payload
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("Bot asked a question.")
                .to_owned();
            vec![prompt]
        }
        _ => Vec::new(),
    }
}

fn extract_question_options(category: &str, payload: &Value) -> Vec<RuntimeBotPushOption> {
    if category != "question" {
        return Vec::new();
    }
    let Some(arr) = payload.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter(|item| item.get("typed").and_then(Value::as_bool) != Some(true))
        .take(3)
        .filter_map(|item| {
            let key = item.get("key")?.as_str()?.to_owned();
            let label = item.get("label")?.as_str()?.to_owned();
            Some(RuntimeBotPushOption { key, label })
        })
        .collect()
}

fn build_card_alerts(
    environment_id: &str,
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<String>,
    cards: &[DecisionCardView],
) -> Vec<RuntimeBotPushAlert> {
    let mut alerts = Vec::new();
    for card in cards {
        let Some(category) = parse_push_category(&card.kind) else {
            continue;
        };
        let Some((bot_name, _)) = bots.get(&card.bot_id) else {
            continue;
        };
        let payload = &card.payload;
        let task_number = card.task_number.map(u64::from);
        alerts.push(RuntimeBotPushAlert {
            key: format!("bot:{environment_id}:{}:{}", card.bot_id, card.id),
            category: category.to_owned(),
            environment_id: environment_id.to_owned(),
            bot_id: card.bot_id.clone(),
            bot_name: bot_name.clone(),
            card_id: card.id.clone(),
            card_version: u64::from(card.version.max(1)),
            task_id: card.task_id.clone(),
            task_number,
            title: bot_name.clone(),
            message: format_card_subtitle(category, payload, task_number),
            tail: format_card_tail(category, payload),
            options: extract_question_options(category, payload),
            created_at: u64::try_from(card.created_at).unwrap_or(0),
            resolved: muted.contains(&card.bot_id) || card.status != "pending",
            expires_at_ms: None,
        });
    }
    alerts
}

/// What a Local Task asks its owner, in an alert.
struct TaskAsk {
    category: &'static str,
    /// Names the decision within its Task, so that the next one is another alert.
    id: String,
    subtitle: &'static str,
    line: String,
    since: i64,
}

fn task_ask(task: &LocalTask, decision: &Decision) -> Option<TaskAsk> {
    let request = |id: &str| task.agent_requests.iter().find(|it| it.id == id);
    match decision {
        Decision::QuestionRequestId(id) => {
            let request = request(id)?;
            let question = request.questions.first().map(|it| it.text.clone());
            Some(TaskAsk {
                category: "question",
                id: format!("request:{id}"),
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
                id: format!("request:{id}"),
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
                id: format!("r{number}"),
                subtitle: "delivery",
                line: "Ready for your review.".to_owned(),
                since: revision.presented_at,
            })
        }
        Decision::FailedAttemptId(id) => {
            let attempt = task.attempts.iter().find(|it| it.id == *id)?;
            Some(TaskAsk {
                category: "error",
                id: format!("failure:{id}"),
                subtitle: "failed",
                line: "How should it go on?".to_owned(),
                since: attempt.ended_at.unwrap_or(attempt.created_at),
            })
        }
    }
}

/// One alert for each open decision. It is withdrawn when the decision is gone from the snapshot. It has
/// no options: an answer on the lock screen would go to a decision card, and these have none.
fn build_task_alerts(
    environment_id: &str,
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<String>,
    tasks: &[LocalTask],
) -> Vec<RuntimeBotPushAlert> {
    let mut alerts = Vec::new();
    for task in tasks {
        let Some((bot_name, _)) = bots.get(&task.bot_id) else {
            continue;
        };
        let decisions = task.open_decisions.iter();
        for ask in decisions.filter_map(|open| task_ask(task, open.decision.as_ref()?)) {
            let card_id = format!("task:{}:{}", task.id, ask.id);
            alerts.push(RuntimeBotPushAlert {
                key: format!("bot:{environment_id}:{}:{card_id}", task.bot_id),
                category: ask.category.to_owned(),
                environment_id: environment_id.to_owned(),
                bot_id: task.bot_id.clone(),
                bot_name: bot_name.clone(),
                card_id,
                card_version: 1,
                task_id: Some(task.id.clone()),
                task_number: None,
                title: bot_name.clone(),
                message: format!("{} · {}", task.title, ask.subtitle),
                tail: vec![ask.line],
                options: Vec::new(),
                created_at: u64::try_from(ask.since).unwrap_or(0),
                resolved: muted.contains(&task.bot_id),
                expires_at_ms: None,
            });
        }
    }
    alerts
}

fn build_routine_alerts(
    environment_id: &str,
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<String>,
    routines: &RoutineRuntimeSnapshot,
) -> Vec<RuntimeBotPushAlert> {
    let mut alerts = Vec::new();
    for output in &routines.pushable_outputs {
        let Some((bot_name, bot_status)) = bots.get(&output.bot_id) else {
            continue;
        };
        let token = output
            .turn_id
            .as_deref()
            .filter(|value| !value.is_empty())
            .unwrap_or(&output.output_id);
        let card_id = format!("routine:{}:{token}", output.routine_id);
        let trimmed = output.output_text.trim();
        let tail_line = if trimmed.is_empty() {
            "Routine completed.".to_owned()
        } else {
            trimmed.to_owned()
        };
        let created_at = u64::try_from(output.created_at).unwrap_or(0);
        alerts.push(RuntimeBotPushAlert {
            key: format!("bot:{environment_id}:{}:{card_id}", output.bot_id),
            category: "delivery".to_owned(),
            environment_id: environment_id.to_owned(),
            bot_id: output.bot_id.clone(),
            bot_name: bot_name.clone(),
            card_id,
            card_version: 1,
            task_id: None,
            task_number: None,
            title: bot_name.clone(),
            message: format!("{} · {}", output.routine_name, output.trigger_summary),
            tail: vec![tail_line],
            options: Vec::new(),
            created_at,
            resolved: muted.contains(&output.bot_id) || bot_status == "paused",
            expires_at_ms: Some(created_at.saturating_add(PUSH_TTL_MS as u64)),
        });
    }
    alerts
}

fn build_live_activity(
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<String>,
    tasks: &[LocalTask],
    cards: &[DecisionCardView],
) -> RuntimeLiveActivity {
    let mut running = 0u32;
    let mut waiting = 0u32;
    let mut latest_since: Option<u64> = None;
    let mut front_title: Option<String> = None;
    let mut front_message: Option<String> = None;

    for task in tasks {
        let Some((bot_name, _)) = bots.get(&task.bot_id) else {
            continue;
        };
        if task.state() == LocalTaskState::Working {
            running = running.saturating_add(1);
        } else if task.state() == LocalTaskState::NeedsYou {
            waiting = waiting.saturating_add(1);
            let asks = task.open_decisions.iter();
            let ts = asks
                .filter_map(|open| Some(task_ask(task, open.decision.as_ref()?)?.since))
                .max()
                .and_then(|at| u64::try_from(at).ok())
                .unwrap_or(0);
            if latest_since.is_none_or(|prev| ts > prev) {
                latest_since = Some(ts);
                front_title = Some(bot_name.clone());
                front_message = Some(task.title.clone());
            }
        }
    }

    for card in cards {
        if card.status != "pending" || muted.contains(&card.bot_id) {
            continue;
        }
        let Some(category) = parse_push_category(&card.kind) else {
            continue;
        };
        let Some((bot_name, _)) = bots.get(&card.bot_id) else {
            continue;
        };
        waiting = waiting.saturating_add(1);
        let ts = u64::try_from(card.created_at).unwrap_or(0);
        if latest_since.is_none_or(|prev| ts > prev) {
            let task_number = card.task_number.map(u64::from);
            latest_since = Some(ts);
            front_title = Some(bot_name.clone());
            front_message = Some(format_card_subtitle(category, &card.payload, task_number));
        }
    }

    RuntimeLiveActivity {
        running,
        waiting,
        front_title,
        front_message,
        front_since: latest_since,
    }
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;

    use sigo_bots::{
        AttemptExecutor, AttemptId, AttemptInput, BotCommand, BotsStore, Config, EffectOutcome,
        EventId, PendingEffect, WorkDirectory,
    };
    use sigo_protocol::bots::v1::{
        AgentRequestQuestion, AgentRequestState, AttemptRequest, BotAvatar, CreateBotRequest,
        OpenTaskDecision,
    };
    use sigo_protocol::runtime_state::read_runtime_state;
    use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
    use sigo_types::id::{BotId, TaskId};

    use super::*;
    use crate::wake::RuntimeActivityTracker;

    struct StartsNothing;

    impl AttemptExecutor for StartsNothing {
        fn carry_out<'a>(
            &'a self,
            _effect: &'a PendingEffect,
        ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
            Box::pin(std::future::ready(EffectOutcome::NotYet))
        }
    }

    fn demanded(state_dir: &std::path::Path) -> bool {
        let snapshot = read_runtime_state(state_dir).unwrap();
        snapshot.is_some_and(|it| it.demand.is_some_and(|demand| demand.wake_now))
    }

    #[test]
    fn what_an_agent_asks_its_owner_is_one_alert_until_it_is_decided() {
        let bots = HashMap::from([("iris".to_owned(), ("Iris".to_owned(), String::new()))]);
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
        let alerts = |task: &LocalTask, muted: &HashSet<String>| {
            build_task_alerts("env", &bots, muted, std::slice::from_ref(task))
        };
        let shown: Vec<_> = alerts(&task, &HashSet::new())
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
        let muted = HashSet::from(["iris".to_owned()]);
        assert!(alerts(&task, &muted).iter().all(|it| it.resolved));
        let activity = build_live_activity(&bots, &HashSet::new(), &[task.clone()], &[]);
        assert_eq!(activity.front_since, Some(7));
        task.open_decisions.clear();
        assert_eq!(alerts(&task, &HashSet::new()), []);
    }

    #[tokio::test]
    async fn a_dispatched_attempt_is_written_down_as_a_reason_to_start_again() {
        let state_dir = std::env::temp_dir().join(format!("sigo-demand-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&state_dir).unwrap();
        let (token, tracker) = (CancellationToken::new(), TaskTracker::new());
        let config = Config::new(
            &state_dir,
            "env-test",
            None,
            BotsStore::open_in_state_dir(&state_dir).unwrap(),
            Arc::new(RuntimeActivityTracker::default()),
            token.clone(),
            token.clone(),
            tracker.clone(),
        )
        .with_attempt_executor(Arc::new(StartsNothing));
        let state = Arc::new(BotsServiceState::open(config).unwrap());
        let created = state.create_bot(CreateBotRequest {
            name: "Foreman".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            agent_driver: "claude-code".to_owned(),
            ..CreateBotRequest::default()
        });
        let bot: BotId = created.unwrap().bot.unwrap().id.parse().unwrap();
        let bots = Some(Arc::clone(&state));
        let publisher =
            RuntimeStatePublisher::new(state_dir.clone(), "env-test".to_owned(), bots, None);
        let mut published = publisher.subscribe();
        publisher.spawn_loop(&tracker, token.clone());
        published.changed().await.unwrap();
        // The opening message of the Bot can be on its way.
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!demanded(&state_dir));

        let task: TaskId = "t1".parse().unwrap();
        let new = NewLocalTask {
            id: task.clone(),
            title: TaskTitle::try_from("Fix it").unwrap(),
            description: TaskDescription::try_from("").unwrap(),
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        let work = state.local_tasks().unwrap();
        let tasks = work.tasks;
        work.attempts
            .take_on(&bot, &task, move |conn, now| {
                Ok(tasks.create(conn, &new, now)?)
            })
            .unwrap();
        let dispatch = AttemptInput::Bot(BotCommand::Dispatch {
            attempt: AttemptId::new("a1"),
            directory: WorkDirectory::Named("/repo".into()),
        });
        work.attempts
            .apply(&task, EventId::new("e1"), dispatch)
            .unwrap();
        let written = tokio::time::timeout(Duration::from_secs(5), async {
            while !demanded(&state_dir) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });
        written.await.expect("the demand is written");
        let snapshot = read_runtime_state(&state_dir).unwrap().unwrap();
        assert_eq!(snapshot.live_activity.unwrap().running, 1);

        token.cancel();
        tracker.close();
        tracker.wait().await;
        state.close();
        let _ = std::fs::remove_dir_all(&state_dir);
    }
}

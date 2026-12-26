//! Atomic `runtime-state.pb` snapshot publisher and incremental push broadcaster (ADR-0082).
//!
//! `sigo-runtime` owns the only connection to `bots.sqlite`; the Host daemon consumes the
//! compact snapshot file plus deltas pushed over `RuntimeInternalService/WatchRuntimeState`.

use sigo_types::id::{BotId, EnvironmentId, TaskId};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use sigo_bots::{BotsServiceState, DecisionCardView, StreamEventEnvelope};
use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeBotPushAlert, RuntimeBotPushOption, RuntimeConnectorDegradation,
    RuntimeDemand, RuntimeLiveActivity, RuntimeRoutine, RuntimeStateSnapshot,
};
use sigo_protocol::runtime_state::{diff_runtime_state, write_runtime_state};
use sigo_routines::{RoutineRuntimeSnapshot, RoutinesServiceState};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, broadcast, watch};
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
    environment_id: EnvironmentId,
    /// `None` while the namespace has migration drift: its state is then published as empty.
    bots: Option<Arc<BotsServiceState>>,
    /// `None` while the namespace has migration drift.
    routines: Option<Arc<RoutinesServiceState>>,
    publish_lock: Mutex<()>,
    updates: watch::Sender<Option<RuntimeStateSnapshot>>,
    notify: Arc<Notify>,
}

impl RuntimeStatePublisher {
    pub(crate) fn new(
        state_dir: PathBuf,
        environment_id: EnvironmentId,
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
                publish_lock: Mutex::new(()),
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
        tracker.spawn(async move {
            publisher.publish_now().await;
            loop {
                tokio::select! {
                    biased;
                    () = token.cancelled() => break,
                    () = publisher.inner.notify.notified() => {}
                    () = turn_running_changed(&mut bot_turn_running) => {}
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
                publisher.publish_now().await;
            }
        });
    }

    fn subscribe_bot_events(&self) -> Option<broadcast::Receiver<StreamEventEnvelope>> {
        self.inner.bots.as_ref().map(|bots| bots.subscribe_events())
    }

    /// Recomputes the snapshot, persists it atomically, and pushes a delta to subscribers.
    pub(crate) async fn publish_now(&self) {
        // A direct flush and the background loop must publish revisions in computation order.
        let _guard = self.inner.publish_lock.lock().await;
        let now_ms = SystemClock.now().0;
        // Taken before the store is read: a change during the computation must make this file stale.
        let store_modified = crate::store_modified(&self.inner.state_dir);
        let mut next = self.compute_snapshot(now_ms).await;
        if let Some(previous) = self.inner.updates.borrow().as_ref() {
            next.revision = previous.revision;
            if *previous == next {
                return;
            }
        }
        next.revision = next.revision.saturating_add(1);
        if let Err(err) = write_runtime_state(&self.inner.state_dir, &next, store_modified) {
            tracing::warn!(%err, "Failed to persist runtime-state.pb");
        }
        self.inner.updates.send_replace(Some(next));
    }

    /// Returns the latest delta turning `previous` into the current snapshot.
    pub(crate) fn delta_from(
        previous: Option<&RuntimeStateSnapshot>,
        next: &RuntimeStateSnapshot,
    ) -> sigo_protocol::runtime::v1::WatchRuntimeStateResponse {
        diff_runtime_state(previous, next)
    }

    async fn compute_snapshot(&self, now_ms: i64) -> RuntimeStateSnapshot {
        let bots_state = self.inner.bots.as_ref();
        let (bots, tasks, cards, bots_pending) = match bots_state {
            Some(state) => (
                state
                    .list_bots()
                    .await
                    .map(|resp| resp.bots)
                    .unwrap_or_default(),
                state
                    .task_store()
                    .list_all_tasks()
                    .await
                    .unwrap_or_default(),
                state.list_push_decision_cards().await.unwrap_or_default(),
                state.has_pending_durable_work().await.unwrap_or(false),
            ),
            None => Default::default(),
        };
        let (routines_snapshot, routines_pending) = match self.inner.routines.as_ref() {
            Some(routines) => (
                routines.runtime_snapshot(now_ms).await,
                routines.has_pending_durable_work().await,
            ),
            None => Default::default(),
        };
        let muted: HashSet<BotId> = routines_snapshot.muted_bot_ids.iter().cloned().collect();

        let bot_entries: Vec<RuntimeBot> = bots
            .iter()
            .map(|bot| RuntimeBot {
                id: bot.id.clone(),
                name: bot.name.clone(),
                status: bot.status.clone(),
                notifications_muted: muted.contains(bot.id.as_str()),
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
        push_alerts.extend(build_routine_alerts(
            &self.inner.environment_id,
            &bots_map,
            &muted,
            &routines_snapshot,
        ));
        let live_activity = build_live_activity(&bots_map, &muted, &tasks, &cards);

        let degraded_connectors: Vec<RuntimeConnectorDegradation> =
            sigo_connectors::ConnectorsServiceState::inspect_connector_degradations_async(
                &self.inner.state_dir,
            )
            .await
            .into_iter()
            .map(|item| RuntimeConnectorDegradation {
                connection_id: item.connection_id.into_inner(),
                connector_id: item.connector_id.into_inner(),
                display_name: item.display_name,
                message: item.message,
                recovery_action: item.recovery_action,
            })
            .collect();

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

/// Returns when a Bot turn started or ended; never while the `bots` namespace has migration drift.
async fn turn_running_changed(running: &mut Option<watch::Receiver<bool>>) {
    if let Some(running) = running
        && running.changed().await.is_ok()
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
    environment_id: &EnvironmentId,
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<BotId>,
    cards: &[DecisionCardView],
) -> Vec<RuntimeBotPushAlert> {
    let mut alerts = Vec::new();
    for card in cards {
        let Some(category) = parse_push_category(&card.kind) else {
            continue;
        };
        let Some((bot_name, _)) = bots.get(card.bot_id.as_str()) else {
            continue;
        };
        let payload = &card.payload;
        let task_number = card.task_number.map(u64::from);
        alerts.push(RuntimeBotPushAlert {
            key: format!("bot:{environment_id}:{}:{}", card.bot_id, card.id),
            category: category.to_owned(),
            environment_id: environment_id.to_string(),
            bot_id: card.bot_id.to_string(),
            bot_name: bot_name.clone(),
            card_id: card.id.to_string(),
            card_version: u64::from(card.version.max(1)),
            task_id: card.task_id.as_ref().map(ToString::to_string),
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

fn build_routine_alerts(
    environment_id: &EnvironmentId,
    bots: &HashMap<String, (String, String)>,
    muted: &HashSet<BotId>,
    routines: &RoutineRuntimeSnapshot,
) -> Vec<RuntimeBotPushAlert> {
    let mut alerts = Vec::new();
    for output in &routines.pushable_outputs {
        let Some((bot_name, bot_status)) = bots.get(output.bot_id.as_str()) else {
            continue;
        };
        let token = output
            .turn_id
            .as_ref()
            .map_or(output.output_id.as_str(), |id| id.as_str());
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
            environment_id: environment_id.to_string(),
            bot_id: output.bot_id.to_string(),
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
    muted: &HashSet<BotId>,
    tasks: &[sigo_bots::BotTask],
    cards: &[DecisionCardView],
) -> RuntimeLiveActivity {
    let mut running = 0u32;
    let mut waiting = 0u32;
    let mut latest_since: Option<u64> = None;
    let mut front_title: Option<String> = None;
    let mut front_message: Option<String> = None;
    let mut needs_you_task_ids: HashSet<TaskId> = HashSet::new();

    for task in tasks {
        let Some((bot_name, _)) = bots.get(task.bot_id.as_str()) else {
            continue;
        };
        if task.status == "in_progress" || task.status == "waiting" {
            running = running.saturating_add(1);
        } else if task.status == "needs_you" {
            waiting = waiting.saturating_add(1);
            needs_you_task_ids.insert(task.id.clone());
            let ts = u64::try_from(task.updated_at).unwrap_or(0);
            if latest_since.is_none_or(|prev| ts > prev) {
                latest_since = Some(ts);
                front_title = Some(bot_name.clone());
                front_message = Some(format!("#{} {}", task.number, task.title));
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
        let Some((bot_name, _)) = bots.get(card.bot_id.as_str()) else {
            continue;
        };
        if let Some(task_id) = card.task_id.as_ref()
            && needs_you_task_ids.contains(task_id)
        {
            continue;
        }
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
    use super::*;
    use sigo_rpc::generated::Message;

    #[test]
    fn decision_alert_preserves_protobuf_identity_and_optional_fields() {
        let card: DecisionCardView = serde_json::from_str(
            r#"{"id":"card1","botId":"bot1","taskId":"task1","taskNumber":3,"kind":"question","status":"pending","version":1,"payload":{"title":"Why","prompt":"Check"},"createdAt":42,"updatedAt":42}"#,
        ).unwrap();
        let bots = HashMap::from([("bot1".to_owned(), ("Iris".to_owned(), "active".to_owned()))]);
        let alerts = build_card_alerts(&"env".parse().unwrap(), &bots, &HashSet::new(), &[card]);
        assert_eq!(alerts[0].encode_to_vec(), b"\x0a\x12bot:env:bot1:card1\x12\x08question\x1a\x03env\x22\x04bot1\x2a\x04Iris\x32\x05card1\x38\x01\x42\x05task1\x48\x03\x52\x04Iris\x5a\x12#3 Why \xc2\xb7 question\x62\x05Check\x70\x2a");
    }
}

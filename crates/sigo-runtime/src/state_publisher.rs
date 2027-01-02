//! Atomic `runtime-state.pb` snapshot publisher and incremental push broadcaster (ADR-0082).
//!
//! `sigo-runtime` owns the only connection to `bots.sqlite`; the Host daemon consumes the
//! compact snapshot file plus deltas pushed over `RuntimeInternalService/WatchRuntimeState`.

mod alerts;
pub(crate) mod conversion;
pub(crate) mod notices;

use std::collections::{HashMap, HashSet};
use std::fmt::Display;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_bots::{
    BotSummary, BotsServiceState, DecisionCardView, ShownLoan, StreamEventEnvelope, UnreadReply,
};
use sigo_connectors::ConnectorDegradation;
use sigo_routines::RoutinesServiceState;
use sigo_types::id::{BotId, ConversationId, EnvironmentId, RoutineId};
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, broadcast, watch};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use alerts::{Alert, LiveActivity, ShownTask};

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Snapshot {
    pub(crate) revision: u64,
    has_webhook_endpoints: bool,
    has_unfinished_attempts: bool,
    demand: RuntimeDemand,
    bots: Vec<Bot>,
    routines: Vec<Routine>,
    push_alerts: Vec<Alert>,
    reports: Vec<sigo_chat_apps::RoutineNotice>,
    live_activity: LiveActivity,
    degraded_connectors: Vec<ConnectorDegradation>,
    bot_turn_running: bool,
    loans: Vec<ShownLoan>,
}

#[derive(Clone, PartialEq, Eq)]
struct RuntimeDemand {
    wake_now: bool,
    next_wake_at_ms: Option<i64>,
}

#[derive(Clone, PartialEq, Eq)]
struct Bot {
    id: BotId,
    name: String,
    status: String,
    notifications_muted: bool,
}

#[derive(Clone, PartialEq, Eq)]
struct Routine {
    id: RoutineId,
    bot_id: BotId,
    name: String,
    enabled: bool,
    trigger_kind: &'static str,
    next_run_at_ms: Option<i64>,
}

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
    chat_apps: Option<sigo_store::SqliteStore>,
    /// Held while a revision is computed and published, so that revisions go out in that order.
    last_read: Mutex<LastRead>,
    updates: watch::Sender<Option<Snapshot>>,
    notify: Arc<Notify>,
}

/// What the Bots service said last. A read that fails is logged and changes nothing here: published
/// as empty, it would say that every Task and loan is over.
#[derive(Default)]
struct LastRead {
    // A live revision may have reached subscribers before its file could be written.
    persist_failed: bool,
    bots: Vec<BotSummary>,
    accounts: Vec<sigo_chat_apps::AccountPresence>,
    tasks: Vec<ShownTask>,
    cards: Vec<DecisionCardView>,
    replies: Vec<UnreadReply>,
    side_conversations: HashSet<ConversationId>,
    loans: Vec<ShownLoan>,
    has_pending_work: bool,
    has_unfinished_attempts: bool,
}

impl LastRead {
    async fn refresh(&mut self, state: &BotsServiceState, now_ms: i64) {
        update(&mut self.bots, "Bots", state.summaries().await);
        let tasks = state.open_local_tasks().await;
        let tasks = tasks.map(|tasks| tasks.iter().filter_map(conversion::shown_task).collect());
        update(&mut self.tasks, "Local Tasks", tasks);
        let cards = state.list_push_decision_cards().await;
        update(&mut self.cards, "decision cards", cards);
        let news = i64::try_from(alerts::REPLY_IS_NEWS_MS).unwrap_or(i64::MAX);
        let replies = state.unread_replies(now_ms.saturating_sub(news)).await;
        update(&mut self.replies, "unread replies", replies);
        let sides = state.side_conversations().await;
        update(&mut self.side_conversations, "Side conversations", sides);
        update(&mut self.loans, "loans", state.terminal_loans().await);
        update(
            &mut self.has_unfinished_attempts,
            "unfinished Attempts",
            state.has_unfinished_attempts().await,
        );
        let pending = state.has_pending_durable_work().await;
        update(&mut self.has_pending_work, "pending work", pending);
    }
}

fn update<T, E: Display>(known: &mut T, what: &'static str, read: Result<T, E>) {
    match read {
        Ok(read) => *known = read,
        Err(error) => {
            tracing::error!(%error, what, "Runtime state keeps what was read before");
        }
    }
}

impl RuntimeStatePublisher {
    pub(crate) fn new(
        state_dir: PathBuf,
        environment_id: EnvironmentId,
        bots: Option<Arc<BotsServiceState>>,
        routines: Option<Arc<RoutinesServiceState>>,
        chat_apps: Option<sigo_store::SqliteStore>,
    ) -> Self {
        let (updates, _) = watch::channel(None);
        Self {
            inner: Arc::new(PublisherInner {
                state_dir,
                environment_id,
                bots,
                routines,
                chat_apps,
                last_read: Mutex::default(),
                updates,
                notify: Arc::new(Notify::new()),
            }),
        }
    }

    pub(crate) fn notify(&self) {
        self.inner.notify.notify_one();
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<Option<Snapshot>> {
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
            publisher.publish_now().await;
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
                publisher.publish_now().await;
            }
        });
    }

    fn subscribe_bot_events(&self) -> Option<broadcast::Receiver<StreamEventEnvelope>> {
        self.inner.bots.as_ref().map(|bots| bots.subscribe_events())
    }

    /// Recomputes the snapshot, persists it atomically, and pushes a delta to subscribers.
    pub(crate) async fn publish_now(&self) {
        let mut last_read = self.inner.last_read.lock().await;
        let now_ms = SystemClock.now().0;
        // Taken before the store is read: a change during the computation must make this file stale.
        let store_modified = crate::store_modified(&self.inner.state_dir);
        let mut next = self.compute_snapshot(&mut last_read, now_ms).await;
        let changed = {
            let published = self.inner.updates.borrow();
            if let Some(previous) = published.as_ref() {
                next.revision = previous.revision;
                *previous != next
            } else {
                true
            }
        };
        if !changed && !last_read.persist_failed {
            return;
        }
        if changed {
            next.revision = next.revision.saturating_add(1);
        }
        last_read.persist_failed =
            match conversion::persist(&self.inner.state_dir, &next, store_modified) {
                Ok(()) => false,
                Err(err) => {
                    tracing::warn!(%err, "Failed to persist runtime-state.pb");
                    true
                }
            };
        if changed {
            self.inner.updates.send_replace(Some(next));
        }
    }

    async fn compute_snapshot(&self, last_read: &mut LastRead, now_ms: i64) -> Snapshot {
        let bots_state = self.inner.bots.as_ref();
        if let Some(state) = bots_state {
            last_read.refresh(state, now_ms).await;
        }
        if let Some(sqlite) = &self.inner.chat_apps {
            update(
                &mut last_read.accounts,
                "chat accounts",
                sigo_chat_apps::presence(sqlite).await,
            );
        }
        let LastRead {
            accounts,
            bots,
            tasks,
            cards,
            replies,
            side_conversations,
            loans,
            has_pending_work,
            has_unfinished_attempts,
            ..
        } = &*last_read;
        let (routines_snapshot, routines_pending) = match self.inner.routines.as_ref() {
            Some(routines) => (
                routines.runtime_snapshot(now_ms).await,
                routines.has_pending_durable_work().await,
            ),
            None => Default::default(),
        };
        let muted: HashSet<BotId> = routines_snapshot.muted_bot_ids.into_iter().collect();

        let bot_entries: Vec<Bot> = bots
            .iter()
            .map(|bot| Bot {
                notifications_muted: muted.contains(&bot.id),
                id: bot.id.clone(),
                name: bot.name.clone(),
                status: bot.status.clone(),
            })
            .collect();
        let routine_entries = routines_snapshot
            .routines
            .into_iter()
            .map(|routine| Routine {
                id: routine.id,
                bot_id: routine.bot_id,
                name: routine.name,
                enabled: routine.enabled,
                trigger_kind: routine.trigger.kind(),
                next_run_at_ms: routine.next_run_at,
            })
            .collect();

        let bots_by_id: HashMap<_, _> = bot_entries.iter().map(|bot| (&bot.id, bot)).collect();
        let mut push_alerts = alerts::build_alerts(
            &self.inner.environment_id,
            &bots_by_id,
            cards,
            side_conversations,
            tasks,
            &routines_snapshot.pushable_reports,
        );
        push_alerts.extend(alerts::replies(
            &self.inner.environment_id,
            &bots_by_id,
            replies,
            &routines_snapshot.pushable_reports,
        ));
        // Only the owner chat needs these references. The body stays in Bots.
        let reports = routines_snapshot
            .pushable_reports
            .into_iter()
            .rev()
            .filter_map(|output| {
                let bot = bots_by_id.get(&output.bot_id)?;
                if bot.notifications_muted
                    || bot.status == "paused"
                    || now_ms.saturating_sub(output.created_at).unsigned_abs()
                        >= alerts::PUSH_TTL_MS
                {
                    return None;
                }
                Some(sigo_chat_apps::RoutineNotice {
                    bot: output.bot_id,
                    conversation: output.conversation_id,
                    turn: output.turn_id,
                    name: output.routine_name,
                    failure: output.is_failure.then_some(output.report),
                    created_at: output.created_at,
                })
            })
            .collect();
        let mut chat_demand = false;
        for account in accounts {
            if let Some(bot) = bots_by_id.get(&account.bot) {
                chat_demand |= account.needs_connection(now_ms);
                if let Some(alert) = alerts::pairing(&self.inner.environment_id, bot, account) {
                    push_alerts.push(alert);
                }
            }
        }
        let live_activity = alerts::build_live_activity(&bots_by_id, tasks, cards);
        let degraded_connectors =
            crate::namespace::inspect_connectors_async(&self.inner.state_dir).await;

        // A Routine runs as a turn of its Bot, so without readable Bots none is due.
        let routines_runnable = bots_state.is_some();
        Snapshot {
            revision: 0,
            has_webhook_endpoints: routines_snapshot.has_webhook_endpoints,
            has_unfinished_attempts: *has_unfinished_attempts,
            demand: RuntimeDemand {
                wake_now: chat_demand
                    || *has_pending_work
                    || (routines_runnable && (routines_pending || routines_snapshot.due_now)),
                next_wake_at_ms: routines_snapshot
                    .next_wake_at_ms
                    .filter(|_| routines_runnable),
            },
            bots: bot_entries,
            routines: routine_entries,
            push_alerts,
            reports,
            live_activity,
            degraded_connectors,
            bot_turn_running: bots_state.is_some_and(|bots| *bots.turns.watch_running().borrow()),
            loans: loans.clone(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn unchanged_refresh_keeps_the_initial_revision() {
        let state_dir = std::env::temp_dir().join(format!("sigo-state-{}", uuid::Uuid::new_v4()));
        let publisher =
            RuntimeStatePublisher::new(state_dir, "env".parse().unwrap(), None, None, None);
        let mut updates = publisher.subscribe();
        publisher.publish_now().await;
        assert_eq!(updates.borrow_and_update().as_ref().unwrap().revision, 1);
        publisher.publish_now().await;
        assert!(!updates.has_changed().unwrap());
    }
}

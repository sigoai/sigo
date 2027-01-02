//! Single-owner `TurnSupervisor` Actor owning the active-turn session table and the
//! active-turn [`TaskTracker`] (ADR-0082 section 4).
use sigo_types::id::{BotId, ConversationId, ConversationItemId, TurnId};

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use sigo_types::BoxFuture;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::core::BotCore;
use crate::turns::progress::UNREACHABLE;
use crate::turns::provider::ProviderStreamEvent;

type TurnViewMap = HashMap<ConversationId, ActiveTurnView>;

#[derive(Debug, Clone)]
struct ActiveTurnView {
    kind: crate::ConversationKind,
    bot_id: BotId,
    conversation_id: ConversationId,
    turn_id: TurnId,
    started_at: i64,
    status: String,
    /// What the Bot does now, in words. While there is one, it is what the line says.
    step: Option<String>,
    /// Since when the line says this.
    since: i64,
    reply_text: String,
    reply_part_started: bool,
    activities: Vec<Value>,
    /// The messages that the model took in since it wrote last.
    seen: Vec<ConversationItemId>,
}

impl ActiveTurnView {
    fn seen_part(&self) -> Value {
        serde_json::json!({ "kind": "seen", "id": "seen", "messageIds": self.seen })
    }

    fn status_part(&self) -> Value {
        let (status, step) = match &self.step {
            Some(step) => ("tool", Some(step)),
            None => (self.status.as_str(), None),
        };
        let mut part = serde_json::json!({
            "kind": "status",
            "id": "status",
            "status": status,
            "since": self.since,
        });
        if let Some(step) = step
            && let Some(fields) = part.as_object_mut()
        {
            fields.insert("step".to_owned(), Value::String(step.clone()));
        }
        part
    }

    fn snapshot_json(&self) -> Value {
        let mut parts: Vec<Value> = Vec::new();
        parts.push(self.status_part());
        if !self.activities.is_empty() {
            parts.push(serde_json::json!({
                "kind": "activity",
                "id": "activity_live",
                "entries": self.activities,
            }));
        }
        if !self.seen.is_empty() {
            parts.push(self.seen_part());
        }
        if self.reply_part_started {
            parts.push(serde_json::json!({
                "kind": "text",
                "id": "reply",
                "text": self.reply_text,
            }));
        }
        serde_json::json!({
            "conversationId": self.conversation_id,
            "turnId": self.turn_id,
            "startedAt": self.started_at,
            "parts": parts,
        })
    }
}

struct ActiveTurnState {
    view: ActiveTurnView,
    cancel_tx: watch::Sender<bool>,
    /// Cancelled once this run has settled, so a waiter that arrives late still sees it.
    done: CancellationToken,
}

impl ActiveTurnState {
    fn to_view(&self) -> ActiveTurnView {
        self.view.clone()
    }
}

/// Shared state captured when an active turn finishes (activities + live reply part).
pub(crate) struct TurnFinishSnapshot {
    pub activities: Vec<Value>,
    pub reply_text: Option<String>,
    pub done: CancellationToken,
}

enum StepChange {
    Begin(String),
    /// Other words for the step that runs, which began when it did.
    Reword(String),
    End,
}

enum TurnCommand {
    Register {
        kind: crate::ConversationKind,
        bot_id: BotId,
        conversation_id: ConversationId,
        turn_id: TurnId,
        started_at: i64,
        cancelled: bool,
        reply: oneshot::Sender<(watch::Sender<bool>, watch::Receiver<bool>)>,
    },
    PushActivity {
        bot_id: BotId,
        turn_id: TurnId,
        entry: Value,
    },
    StreamEvent {
        bot_id: BotId,
        turn_id: TurnId,
        event: ProviderStreamEvent,
    },
    ResetReply {
        bot_id: BotId,
        turn_id: TurnId,
    },
    Step {
        bot_id: BotId,
        turn_id: TurnId,
        change: StepChange,
    },
    TakeFinished {
        bot_id: BotId,
        turn_id: TurnId,
        reply: oneshot::Sender<Option<TurnFinishSnapshot>>,
    },
    TakeParked {
        bot_id: BotId,
        turn_id: TurnId,
        reply: oneshot::Sender<Option<CancellationToken>>,
    },
    CancelMatching {
        bot_id: BotId,
        turn_id: TurnId,
        reply: oneshot::Sender<Option<CancellationToken>>,
    },
    CancelMigration {
        bot_id: BotId,
        reply: oneshot::Sender<Vec<CancellationToken>>,
    },
    CancelBot {
        bot_id: BotId,
    },
    WaitIdle {
        bot_id: BotId,
        turn_id: Option<TurnId>,
        reply: oneshot::Sender<Option<CancellationToken>>,
    },
    Spawn {
        future: BoxFuture<'static, ()>,
        reply: oneshot::Sender<JoinHandle<()>>,
    },
    WaitEmpty {
        reply: oneshot::Sender<()>,
    },
}

/// Handle to the single-owner [`TurnSupervisor`] Actor.
#[derive(Clone)]
pub struct TurnSupervisor {
    tx: mpsc::Sender<TurnCommand>,
    stop: CancellationToken,
    view_rx: watch::Receiver<Arc<TurnViewMap>>,
    running_rx: watch::Receiver<bool>,
}

impl TurnSupervisor {
    pub(crate) fn new(
        core: Arc<BotCore>,
        tracker: &TaskTracker,
        shutdown_token: CancellationToken,
    ) -> Self {
        // Backpressure producers without dropping deltas, lifecycle commands or replies.
        // An explicit shutdown must still be able to interrupt a saturated queue.
        let (tx, rx) = mpsc::channel(128);
        let stop = CancellationToken::new();
        let (view_tx, view_rx) = watch::channel(Arc::new(HashMap::new()));
        let (running_tx, running_rx) = watch::channel(false);
        let actor = TurnSupervisorActor {
            core,
            tracker: tracker.clone(),
            sessions: HashMap::new(),
            view_tx,
            running_tx,
            empty_waiters: Vec::new(),
            shutdown_token,
            stop: stop.clone(),
            rx,
        };
        // The actor task is owned by the same Runtime lifecycle tracker as active turns.
        tracker.spawn(async move {
            let mut actor = actor;
            actor.run().await;
        });
        Self {
            tx,
            stop,
            view_rx,
            running_rx,
        }
    }

    pub(crate) async fn register(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
        kind: crate::ConversationKind,
        turn_id: &TurnId,
        started_at: i64,
        cancelled: bool,
    ) -> (watch::Sender<bool>, watch::Receiver<bool>) {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::Register {
                kind,
                conversation_id: conversation_id.clone(),
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                started_at,
                cancelled,
                reply: reply_tx,
            })
            .await;
        reply_rx
            .await
            .unwrap_or_else(|_| (watch::channel(cancelled).0, watch::channel(cancelled).1))
    }

    pub(crate) async fn push_live_activity(&self, bot_id: &BotId, turn_id: &TurnId, entry: Value) {
        let _ = self
            .tx
            .send(TurnCommand::PushActivity {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.clone(),
                entry,
            })
            .await;
    }

    pub(crate) async fn apply_provider_stream_event(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        event: ProviderStreamEvent,
    ) {
        let _ = self
            .tx
            .send(TurnCommand::StreamEvent {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                event,
            })
            .await;
    }

    /// The reply begins again with nothing: its text is in the conversation now.
    pub(crate) async fn reset_reply(&self, bot_id: &BotId, turn_id: &TurnId) {
        let _ = self
            .tx
            .send(TurnCommand::ResetReply {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
            })
            .await;
    }

    /// Says what the turn does until [`end_step`](Self::end_step).
    pub(crate) async fn begin_step(&self, bot: &BotId, turn: &TurnId, words: String) {
        self.change_step(bot, turn, StepChange::Begin(words)).await;
    }

    pub(crate) async fn reword_step(&self, bot: &BotId, turn: &TurnId, words: String) {
        self.change_step(bot, turn, StepChange::Reword(words)).await;
    }

    pub(crate) async fn end_step(&self, bot: &BotId, turn: &TurnId) {
        self.change_step(bot, turn, StepChange::End).await;
    }

    async fn change_step(&self, bot: &BotId, turn: &TurnId, change: StepChange) {
        let _ = self
            .tx
            .send(TurnCommand::Step {
                bot_id: bot.clone(),
                turn_id: turn.clone(),
                change,
            })
            .await;
    }

    pub(crate) async fn finish_snapshot(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Option<TurnFinishSnapshot> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::TakeFinished {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
    }

    pub(crate) async fn take_parked(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Option<CancellationToken> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::TakeParked {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
    }

    pub(crate) async fn cancel_matching(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Option<CancellationToken> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::CancelMatching {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
    }

    pub(crate) async fn cancel_for_migration(&self, bot_id: &BotId) -> Vec<CancellationToken> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::CancelMigration {
                bot_id: bot_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.unwrap_or_default()
    }

    pub(crate) async fn cancel_bot(&self, bot_id: &BotId) {
        let _ = self
            .tx
            .send(TurnCommand::CancelBot {
                bot_id: bot_id.to_owned(),
            })
            .await;
    }

    /// Completion of the Bot's active run, or of `turn_id`'s active run when one is given.
    async fn active_run(
        &self,
        bot_id: &BotId,
        turn_id: Option<&TurnId>,
    ) -> Option<CancellationToken> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::WaitIdle {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.map(ToOwned::to_owned),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
    }

    pub(crate) async fn spawn_task(
        &self,
        future: BoxFuture<'static, ()>,
    ) -> Option<JoinHandle<()>> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::Spawn {
                future,
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok()
    }

    pub(crate) fn shutdown(&self) {
        self.stop.cancel();
    }

    pub(crate) async fn wait_empty(&self) {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::WaitEmpty { reply: reply_tx })
            .await;
        let _ = reply_rx.await;
    }

    pub(crate) fn active_turn_json(&self, bot_id: &BotId, conversation: &ConversationId) -> String {
        let guard = self.view_rx.borrow();
        guard
            .get(conversation)
            .filter(|view| &view.bot_id == bot_id)
            .and_then(|view| serde_json::to_string(&view.snapshot_json()).ok())
            .unwrap_or_default()
    }

    /// Every turn that runs for the Bot, each naming its conversation.
    pub(crate) fn active_turns_value(&self, bot_id: &BotId) -> Value {
        let guard = self.view_rx.borrow();
        let mut turns: Vec<&ActiveTurnView> = guard
            .values()
            .filter(|view| &view.bot_id == bot_id)
            .collect();
        turns.sort_by(|left, right| left.conversation_id.cmp(&right.conversation_id));
        Value::Array(
            turns
                .into_iter()
                .map(ActiveTurnView::snapshot_json)
                .collect(),
        )
    }

    pub(crate) fn active_turn_value(&self, bot_id: &BotId) -> Value {
        let guard = self.view_rx.borrow();
        guard
            .values()
            .find(|view| &view.bot_id == bot_id && view.kind == crate::ConversationKind::MAIN)
            .map_or(Value::Null, ActiveTurnView::snapshot_json)
    }

    /// Whether any Bot has an active turn. It changes only when that answer changes.
    pub(crate) fn watch_running(&self) -> watch::Receiver<bool> {
        self.running_rx.clone()
    }

    pub(crate) fn is_bot_busy(&self, bot_id: &BotId) -> bool {
        self.view_rx
            .borrow()
            .values()
            .any(|view| &view.bot_id == bot_id)
    }

    pub(crate) fn owner_turn_id(&self, bot_id: &BotId) -> Option<TurnId> {
        self.view_rx
            .borrow()
            .values()
            .find(|view| &view.bot_id == bot_id && view.kind == crate::ConversationKind::MAIN)
            .map(|view| view.turn_id.clone())
    }

    pub(crate) async fn wait_for_turn_idle(&self, bot_id: &BotId) {
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(done) = self.active_run(bot_id, None).await {
                done.cancelled().await;
            }
        })
        .await;
    }

    /// Waits until the run that parked `turn_id` has let go of it. The provider deadlines bound
    /// that run, so this needs no timeout of its own.
    pub(crate) async fn wait_for_run_end(&self, bot_id: &BotId, turn_id: &TurnId) {
        if let Some(done) = self.active_run(bot_id, Some(turn_id)).await {
            done.cancelled().await;
        }
    }

    /// Waits until the Bot conversation runs no turn, also none that began meanwhile. The provider deadlines bound
    /// each of them.
    pub(crate) async fn wait_for_active_run(&self, bot_id: &BotId) {
        while let Some(turn) = self.owner_turn_id(bot_id) {
            self.wait_for_run_end(bot_id, &turn).await;
        }
    }

    pub(crate) async fn cancel_active_turn_for_migration(&self, bot_id: &BotId) {
        let runs = self.cancel_for_migration(bot_id).await;
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            for done in runs {
                done.cancelled().await;
            }
        })
        .await;
    }
}

struct TurnSupervisorActor {
    core: Arc<BotCore>,
    tracker: TaskTracker,
    /// Group by Bot for deletion and migration. Live views are indexed by conversation.
    sessions: HashMap<BotId, Vec<ActiveTurnState>>,
    view_tx: watch::Sender<Arc<TurnViewMap>>,
    running_tx: watch::Sender<bool>,
    empty_waiters: Vec<oneshot::Sender<()>>,
    shutdown_token: CancellationToken,
    stop: CancellationToken,
    rx: mpsc::Receiver<TurnCommand>,
}

impl TurnSupervisorActor {
    fn run_mut(&mut self, bot_id: &BotId, turn_id: &TurnId) -> Option<&mut ActiveTurnState> {
        self.sessions
            .get_mut(bot_id)?
            .iter_mut()
            .find(|state| &state.view.turn_id == turn_id)
    }

    fn runs(&self, bot_id: &BotId) -> &[ActiveTurnState] {
        self.sessions.get(bot_id).map_or(&[], Vec::as_slice)
    }

    /// Takes the run of `turn_id` out, shown or not.
    fn take(&mut self, bot_id: &BotId, turn_id: &TurnId) -> Option<ActiveTurnState> {
        let runs = self.sessions.get_mut(bot_id)?;
        let at = runs.iter().position(|run| run.view.turn_id == *turn_id)?;
        let run = runs.remove(at);
        if runs.is_empty() {
            self.sessions.remove(bot_id);
        }
        self.publish_view();
        Some(run)
    }

    async fn run(&mut self) {
        loop {
            let command = tokio::select! {
                biased;
                () = self.stop.cancelled() => break,
                () = self.shutdown_token.cancelled(), if self.sessions.is_empty() => break,
                command = self.rx.recv() => command,
            };
            let Some(command) = command else {
                break;
            };
            match command {
                TurnCommand::Register {
                    kind,
                    bot_id,
                    conversation_id,
                    turn_id,
                    started_at,
                    cancelled,
                    reply,
                } => {
                    let (cancel_tx, _) = watch::channel(cancelled);
                    let state = ActiveTurnState {
                        view: ActiveTurnView {
                            kind,
                            bot_id: bot_id.clone(),
                            conversation_id,
                            turn_id,
                            started_at,
                            status: "thinking".to_owned(),
                            step: None,
                            since: self.core.now_ms(),
                            reply_text: String::new(),
                            reply_part_started: false,
                            activities: Vec::new(),
                            seen: Vec::new(),
                        },
                        cancel_tx: cancel_tx.clone(),
                        done: CancellationToken::new(),
                    };
                    let rx = state.cancel_tx.subscribe();
                    if let Some(earlier) = self.take(&bot_id, &state.view.turn_id) {
                        earlier.done.cancel();
                    }
                    self.sessions.entry(bot_id).or_default().push(state);
                    self.publish_view();
                    let _ = reply.send((cancel_tx, rx));
                }
                TurnCommand::PushActivity {
                    bot_id,
                    turn_id,
                    entry,
                } => {
                    self.push_activity(&bot_id, &turn_id, &entry);
                }
                TurnCommand::StreamEvent {
                    bot_id,
                    turn_id,
                    event,
                } => {
                    self.apply_stream_event(&bot_id, &turn_id, event);
                }
                TurnCommand::ResetReply { bot_id, turn_id } => self.reset_reply(&bot_id, &turn_id),
                TurnCommand::Step {
                    bot_id,
                    turn_id,
                    change,
                } => {
                    self.change_step(&bot_id, &turn_id, change);
                }
                TurnCommand::TakeFinished {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let taken = self.take(&bot_id, &turn_id);
                    let _ = reply.send(taken.map(|state| {
                        TurnFinishSnapshot {
                            activities: state.view.activities,
                            reply_text: state
                                .view
                                .reply_part_started
                                .then_some(state.view.reply_text),
                            done: state.done,
                        }
                    }));
                }
                TurnCommand::TakeParked {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let taken = self.take(&bot_id, &turn_id);
                    let _ = reply.send(taken.map(|state| state.done));
                }
                TurnCommand::CancelMatching {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let mut runs = self.runs(&bot_id).iter();
                    let run = runs.find(|run| run.view.turn_id == turn_id);
                    let _ = reply.send(run.map(|run| {
                        run.cancel_tx.send_replace(true);
                        run.done.clone()
                    }));
                }
                TurnCommand::CancelMigration { bot_id, reply } => {
                    let runs = self.runs(&bot_id);
                    for run in runs {
                        run.cancel_tx.send_replace(true);
                    }
                    let _ = reply.send(runs.iter().map(|run| run.done.clone()).collect());
                }
                TurnCommand::CancelBot { bot_id } => {
                    for state in self.sessions.remove(&bot_id).into_iter().flatten() {
                        state.cancel_tx.send_replace(true);
                        state.done.cancel();
                    }
                    self.publish_view();
                }
                TurnCommand::WaitIdle {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let mut runs = self.runs(&bot_id).iter().rev();
                    let run = runs.find(|run| {
                        turn_id
                            .as_ref()
                            .is_none_or(|turn_id| run.view.turn_id == *turn_id)
                    });
                    let _ = reply.send(run.map(|run| run.done.clone()));
                }
                TurnCommand::Spawn { future, reply } => {
                    let handle = self.tracker.spawn(future);
                    let _ = reply.send(handle);
                }
                TurnCommand::WaitEmpty { reply } => {
                    if self.sessions.is_empty() {
                        let _ = reply.send(());
                    } else {
                        self.empty_waiters.push(reply);
                    }
                }
            }
        }
    }

    fn publish_view(&mut self) {
        let views: TurnViewMap = self
            .sessions
            .values()
            .flatten()
            .map(|run| (run.view.conversation_id.clone(), run.to_view()))
            .collect();
        self.view_tx.send_replace(Arc::new(views));
        let running = !self.sessions.is_empty();
        self.running_tx
            .send_if_modified(|current| std::mem::replace(current, running) != running);
        if self.sessions.is_empty() {
            for waiter in self.empty_waiters.drain(..) {
                let _ = waiter.send(());
            }
        }
    }

    fn reset_reply(&mut self, bot_id: &BotId, turn_id: &TurnId) {
        let Some(state) = self.run_mut(bot_id, turn_id) else {
            return;
        };
        if !state.view.reply_part_started {
            return;
        }
        state.view.reply_text.clear();
        let conversation_id = state.view.conversation_id.clone();
        self.change_status(bot_id, turn_id, "thinking");
        self.publish_view();
        let rev = self.core.next_revision();
        self.core.emit_event(
            "part_reset",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "part_reset",
                "revision": rev,
                "botId": bot_id,
                "conversationId": conversation_id,
                "turnId": turn_id,
                "partId": "reply",
            }),
        );
    }

    fn push_activity(&mut self, bot_id: &BotId, turn_id: &TurnId, entry: &Value) {
        let Some(state) = self.run_mut(bot_id, turn_id) else {
            return;
        };
        let conversation_id = state.view.conversation_id.clone();
        let turn_id = state.view.turn_id.clone();
        state.view.activities.push(entry.clone());
        self.publish_view();

        let rev = self.core.next_revision();
        let part_id = format!("activity_{}", short_hex_12());
        self.core.emit_event(
            "part_completed",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "part_completed",
                "revision": rev,
                "botId": bot_id,
                "conversationId": conversation_id,
                "turnId": turn_id,
                "part": {
                    "kind": "activity",
                    "id": part_id,
                    "entries": [entry],
                }
            }),
        );
    }

    fn apply_stream_event(&mut self, bot_id: &BotId, turn_id: &TurnId, evt: ProviderStreamEvent) {
        let Some(conversation_id) = self
            .run_mut(bot_id, turn_id)
            .map(|state| state.view.conversation_id.clone())
        else {
            return;
        };
        if !matches!(
            evt,
            ProviderStreamEvent::Unreachable | ProviderStreamEvent::Seen(_)
        ) {
            self.reached(bot_id, turn_id);
        }
        match evt {
            ProviderStreamEvent::Seen(messages) => {
                let Some(state) = self.run_mut(bot_id, turn_id) else {
                    return;
                };
                state.view.seen.extend(messages);
                let part = state.view.seen_part();
                self.publish_view();
                let rev = self.core.next_revision();
                self.core.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "conversationId": conversation_id,
                        "turnId": turn_id,
                        "part": part,
                    }),
                );
            }
            // Sigo says itself what a tool does, when it runs the call.
            ProviderStreamEvent::ToolStarted | ProviderStreamEvent::ToolFinished => {}
            ProviderStreamEvent::Unreachable => {
                let run = self.run_mut(bot_id, turn_id);
                // A call of a tool that still runs is what the Bot does now.
                if run.is_some_and(|run| run.view.step.is_none()) {
                    let words = StepChange::Begin(UNREACHABLE.to_owned());
                    self.change_step(bot_id, turn_id, words);
                }
            }
            ProviderStreamEvent::Thinking => {
                self.change_status(bot_id, turn_id, "thinking");
            }
            ProviderStreamEvent::TextDelta(delta) => {
                if delta.is_empty() {
                    return;
                }
                self.change_status(bot_id, turn_id, "writing");
                let (started_now, utf16_offset, started_at) = {
                    let Some(state) = self.run_mut(bot_id, turn_id) else {
                        return;
                    };
                    let started_now = !state.view.reply_part_started;
                    state.view.reply_part_started = true;
                    state.view.seen.clear();
                    let offset = state.view.reply_text.encode_utf16().count();
                    state.view.reply_text.push_str(&delta);
                    (started_now, offset, state.view.started_at)
                };
                self.publish_view();

                if started_now {
                    let rev = self.core.next_revision();
                    self.core.emit_event(
                        "part_started",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "part_started",
                            "revision": rev,
                            "botId": bot_id,
                            "conversationId": conversation_id,
                            "turnId": turn_id,
                            "startedAt": started_at,
                            "part": { "kind": "text", "id": "reply", "text": "" },
                        }),
                    );
                }
                let rev = self.core.next_revision();
                self.core.emit_event(
                    "part_delta",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_delta",
                        "revision": rev,
                        "botId": bot_id,
                        "conversationId": conversation_id,
                        "turnId": turn_id,
                        "partId": "reply",
                        "offset": utf16_offset,
                        "delta": delta,
                    }),
                );
            }
        }
    }

    /// The driver of the model can tell of it a moment late, so a step that runs stays.
    fn change_status(&mut self, bot_id: &BotId, turn_id: &TurnId, status: &str) {
        let now = self.core.now_ms();
        let Some(ActiveTurnState { view, .. }) = self.run_mut(bot_id, turn_id) else {
            return;
        };
        if view.status == status {
            return;
        }
        status.clone_into(&mut view.status);
        if view.step.is_none() {
            view.since = now;
            self.show_status(bot_id, turn_id);
        }
    }

    /// Takes away the words that the model cannot be reached.
    fn reached(&mut self, bot_id: &BotId, turn_id: &TurnId) {
        let run = self.run_mut(bot_id, turn_id);
        if run.is_some_and(|run| run.view.step.as_deref() == Some(UNREACHABLE)) {
            self.change_step(bot_id, turn_id, StepChange::End);
        }
    }

    fn change_step(&mut self, bot_id: &BotId, turn_id: &TurnId, change: StepChange) {
        let now = self.core.now_ms();
        let Some(ActiveTurnState { view, .. }) = self.run_mut(bot_id, turn_id) else {
            return;
        };
        match change {
            StepChange::Begin(words) => {
                view.step = Some(words);
                view.since = now;
            }
            StepChange::Reword(words) => view.step = Some(words),
            StepChange::End => {
                view.step = None;
                "thinking".clone_into(&mut view.status);
                view.since = now;
            }
        }
        self.show_status(bot_id, turn_id);
    }

    fn show_status(&mut self, bot_id: &BotId, turn_id: &TurnId) {
        self.publish_view();
        let Some(ActiveTurnState { view, .. }) = self.run_mut(bot_id, turn_id) else {
            return;
        };
        let (conversation_id, part) = (view.conversation_id.clone(), view.status_part());
        let rev = self.core.next_revision();
        self.core.emit_event(
            "part_completed",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "part_completed",
                "revision": rev,
                "botId": bot_id,
                "conversationId": conversation_id,
                "turnId": turn_id,
                "part": part,
            }),
        );
    }
}

fn short_hex_12() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{ActivityLease, ActivityPort};
    use crate::store::BotsStore;
    use sigo_types::time::SystemClock;

    struct NoActivity;

    impl ActivityPort for NoActivity {
        fn acquire_lease(&self) -> ActivityLease {
            Box::new(())
        }
    }

    #[tokio::test]
    async fn a_run_that_another_one_took_the_view_from_still_ends_for_its_waiters() {
        let dir = std::env::temp_dir().join(format!("sigo-supervisor-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let core = BotCore::new(
            "env".parse().unwrap(),
            None,
            BotsStore::open_in_state_dir(&dir).await.unwrap(),
            &dir,
            Arc::new(SystemClock),
            Arc::new(NoActivity),
            Arc::new(crate::attachments::ProgramPictures::new(None)),
            crate::cli_sessions::CliSessionFolders::default(),
            crate::KeepCliProcesses::default(),
        );
        let supervisor = TurnSupervisor::new(core, &TaskTracker::new(), CancellationToken::new());
        let bot: BotId = "bot_1".parse().unwrap();
        let (first, second): (TurnId, TurnId) =
            ("turn_1".parse().unwrap(), "turn_2".parse().unwrap());

        supervisor
            .register(
                &bot,
                &ConversationId::owner(&bot),
                crate::ConversationKind::MAIN,
                &first,
                1,
                false,
            )
            .await;
        let waits = supervisor.active_run(&bot, None).await.unwrap();
        // The owner steers: the second run is shown, and the first one goes on.
        supervisor
            .register(
                &bot,
                &ConversationId::owner(&bot),
                crate::ConversationKind::MAIN,
                &second,
                2,
                false,
            )
            .await;
        let ended = supervisor.finish_snapshot(&bot, &first).await;
        ended.expect("the first run has a session").done.cancel();
        assert!(waits.is_cancelled());
        assert_eq!(supervisor.owner_turn_id(&bot), Some(second.clone()));

        // And the other way round: the one that is still at work is shown again.
        supervisor
            .register(
                &bot,
                &ConversationId::owner(&bot),
                crate::ConversationKind::MAIN,
                &first,
                3,
                false,
            )
            .await;
        supervisor.take_parked(&bot, &first).await.unwrap().cancel();
        assert_eq!(supervisor.owner_turn_id(&bot), Some(second.clone()));
        supervisor
            .take_parked(&bot, &second)
            .await
            .unwrap()
            .cancel();
        assert!(!supervisor.is_bot_busy(&bot));
        supervisor.wait_empty().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

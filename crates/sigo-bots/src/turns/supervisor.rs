//! Single-owner `TurnSupervisor` Actor owning the active-turn session table and the
//! active-turn [`TaskTracker`] (ADR-0082 section 4).
use sigo_types::id::{BotId, TurnId};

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
use crate::turns::provider::ProviderStreamEvent;

type TurnViewMap = HashMap<BotId, ActiveTurnView>;

#[derive(Debug, Clone)]
struct ActiveTurnView {
    turn_id: TurnId,
    started_at: i64,
    status: String,
    tool_name: Option<String>,
    reply_text: String,
    reply_part_started: bool,
    activities: Vec<Value>,
}

impl ActiveTurnView {
    fn snapshot_json(&self) -> Value {
        let mut parts: Vec<Value> = Vec::new();
        let mut status_part = serde_json::json!({
            "kind": "status",
            "id": "status",
            "status": self.status,
        });
        if let Some(ref tool) = self.tool_name
            && let Some(obj) = status_part.as_object_mut()
        {
            obj.insert("toolName".to_owned(), Value::String(tool.clone()));
        }
        parts.push(status_part);
        if !self.activities.is_empty() {
            parts.push(serde_json::json!({
                "kind": "activity",
                "id": "activity_live",
                "entries": self.activities,
            }));
        }
        if self.reply_part_started {
            parts.push(serde_json::json!({
                "kind": "text",
                "id": "reply",
                "text": self.reply_text,
            }));
        }
        serde_json::json!({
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
    finished: bool,
}

impl ActiveTurnState {
    fn to_view(&self) -> ActiveTurnView {
        self.view.clone()
    }
}

/// Shared state captured when an active turn finishes (activities + live reply part).
pub(crate) struct TurnFinishSnapshot {
    pub activities: Vec<Value>,
    pub reply_part_started: bool,
    pub done: CancellationToken,
}

enum TurnCommand {
    Register {
        bot_id: BotId,
        turn_id: TurnId,
        started_at: i64,
        cancelled: bool,
        reply: oneshot::Sender<(watch::Sender<bool>, watch::Receiver<bool>)>,
    },
    PushActivity {
        bot_id: BotId,
        entry: Value,
    },
    StreamEvent {
        bot_id: BotId,
        turn_id: TurnId,
        event: ProviderStreamEvent,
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
        reply: oneshot::Sender<Option<CancellationToken>>,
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
        turn_id: &TurnId,
        started_at: i64,
        cancelled: bool,
    ) -> (watch::Sender<bool>, watch::Receiver<bool>) {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::Register {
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

    pub(crate) async fn push_live_activity(&self, bot_id: &BotId, entry: Value) {
        let _ = self
            .tx
            .send(TurnCommand::PushActivity {
                bot_id: bot_id.to_owned(),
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

    pub(crate) async fn cancel_for_migration(&self, bot_id: &BotId) -> Option<CancellationToken> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let _ = self
            .tx
            .send(TurnCommand::CancelMigration {
                bot_id: bot_id.to_owned(),
                reply: reply_tx,
            })
            .await;
        reply_rx.await.ok().flatten()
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

    pub(crate) fn active_turn_json(&self, bot_id: &BotId) -> String {
        let guard = self.view_rx.borrow();
        guard
            .get(bot_id)
            .and_then(|view| serde_json::to_string(&view.snapshot_json()).ok())
            .unwrap_or_default()
    }

    pub(crate) fn active_turn_value(&self, bot_id: &BotId) -> Value {
        let guard = self.view_rx.borrow();
        guard
            .get(bot_id)
            .map_or(Value::Null, ActiveTurnView::snapshot_json)
    }

    /// Whether any Bot has an active turn. It changes only when that answer changes.
    pub(crate) fn watch_running(&self) -> watch::Receiver<bool> {
        self.running_rx.clone()
    }

    pub(crate) fn is_bot_busy(&self, bot_id: &BotId) -> bool {
        self.view_rx.borrow().contains_key(bot_id)
    }

    pub(crate) fn reply_text(&self, bot_id: &BotId) -> Option<String> {
        self.view_rx
            .borrow()
            .get(bot_id)
            .map(|view| view.reply_text.clone())
    }

    pub(crate) fn steered_turn_id(&self, bot_id: &BotId) -> Option<TurnId> {
        self.view_rx
            .borrow()
            .get(bot_id)
            .map(|view| view.turn_id.clone())
    }

    pub(crate) async fn wait_for_turn_idle(&self, bot_id: &BotId) {
        if let Some(done) = self.active_run(bot_id, None).await {
            let _ = tokio::time::timeout(Duration::from_secs(5), done.cancelled()).await;
        }
    }

    /// Waits until the run that parked `turn_id` has let go of it. The provider deadlines bound
    /// that run, so this needs no timeout of its own.
    pub(crate) async fn wait_for_run_end(&self, bot_id: &BotId, turn_id: &TurnId) {
        if let Some(done) = self.active_run(bot_id, Some(turn_id)).await {
            done.cancelled().await;
        }
    }

    /// Waits until the Bot runs no turn. The provider deadlines bound the wait.
    pub(crate) async fn wait_for_active_run(&self, bot_id: &BotId) {
        if let Some(done) = self.active_run(bot_id, None).await {
            done.cancelled().await;
        }
    }

    pub(crate) async fn cancel_active_turn_for_migration(&self, bot_id: &BotId) {
        let done = self.cancel_for_migration(bot_id).await;
        if let Some(done) = done {
            let _ = tokio::time::timeout(Duration::from_secs(3), done.cancelled()).await;
        }
    }
}

struct TurnSupervisorActor {
    core: Arc<BotCore>,
    tracker: TaskTracker,
    sessions: HashMap<BotId, ActiveTurnState>,
    view_tx: watch::Sender<Arc<TurnViewMap>>,
    running_tx: watch::Sender<bool>,
    empty_waiters: Vec<oneshot::Sender<()>>,
    shutdown_token: CancellationToken,
    stop: CancellationToken,
    rx: mpsc::Receiver<TurnCommand>,
}

impl TurnSupervisorActor {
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
                    bot_id,
                    turn_id,
                    started_at,
                    cancelled,
                    reply,
                } => {
                    let (cancel_tx, _) = watch::channel(cancelled);
                    let state = ActiveTurnState {
                        view: ActiveTurnView {
                            turn_id,
                            started_at,
                            status: "thinking".to_owned(),
                            tool_name: None,
                            reply_text: String::new(),
                            reply_part_started: false,
                            activities: Vec::new(),
                        },
                        cancel_tx: cancel_tx.clone(),
                        done: CancellationToken::new(),
                        finished: false,
                    };
                    let rx = state.cancel_tx.subscribe();
                    self.sessions.insert(bot_id, state);
                    self.publish_view();
                    let _ = reply.send((cancel_tx, rx));
                }
                TurnCommand::PushActivity { bot_id, entry } => {
                    self.push_activity(&bot_id, &entry);
                }
                TurnCommand::StreamEvent {
                    bot_id,
                    turn_id,
                    event,
                } => {
                    self.apply_stream_event(&bot_id, &turn_id, event);
                }
                TurnCommand::TakeFinished {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let snapshot = self
                        .sessions
                        .get_mut(&bot_id)
                        .filter(|state| state.view.turn_id == turn_id)
                        .map(|state| {
                            state.finished = true;
                            TurnFinishSnapshot {
                                activities: state.view.activities.clone(),
                                reply_part_started: state.view.reply_part_started,
                                done: state.done.clone(),
                            }
                        });
                    if snapshot.is_some() {
                        self.sessions.remove(&bot_id);
                        self.publish_view();
                    }
                    let _ = reply.send(snapshot);
                }
                TurnCommand::TakeParked {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let matches = self
                        .sessions
                        .get(&bot_id)
                        .is_some_and(|state| state.view.turn_id == turn_id);
                    let done = if matches {
                        self.sessions.remove(&bot_id).map(|state| state.done)
                    } else {
                        None
                    };
                    if matches {
                        self.publish_view();
                    }
                    let _ = reply.send(done);
                }
                TurnCommand::CancelMatching {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let done = self.sessions.get(&bot_id).and_then(|state| {
                        if state.view.turn_id == turn_id && !state.finished {
                            state.cancel_tx.send_replace(true);
                            Some(state.done.clone())
                        } else {
                            None
                        }
                    });
                    let _ = reply.send(done);
                }
                TurnCommand::CancelMigration { bot_id, reply } => {
                    let done = self.sessions.get(&bot_id).and_then(|state| {
                        if state.finished {
                            None
                        } else {
                            state.cancel_tx.send_replace(true);
                            Some(state.done.clone())
                        }
                    });
                    let _ = reply.send(done);
                }
                TurnCommand::CancelBot { bot_id } => {
                    if let Some(state) = self.sessions.remove(&bot_id) {
                        state.cancel_tx.send_replace(true);
                        state.done.cancel();
                        self.publish_view();
                    }
                }
                TurnCommand::WaitIdle {
                    bot_id,
                    turn_id,
                    reply,
                } => {
                    let done = self
                        .sessions
                        .get(&bot_id)
                        .filter(|state| {
                            !state.finished && turn_id.is_none_or(|id| id == state.view.turn_id)
                        })
                        .map(|state| state.done.clone());
                    let _ = reply.send(done);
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
            .iter()
            .map(|(bot_id, state)| (bot_id.clone(), state.to_view()))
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

    fn push_activity(&mut self, bot_id: &BotId, entry: &Value) {
        let Some(state) = self.sessions.get_mut(bot_id) else {
            return;
        };
        if state.finished {
            return;
        }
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
        match evt {
            ProviderStreamEvent::Thinking => {
                let emit_status = {
                    let Some(state) = self.sessions.get_mut(bot_id) else {
                        return;
                    };
                    if &state.view.turn_id != turn_id
                        || state.finished
                        || state.view.status == "thinking"
                    {
                        false
                    } else {
                        "thinking".clone_into(&mut state.view.status);
                        state.view.tool_name = None;
                        true
                    }
                };
                if emit_status {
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
                            "turnId": turn_id,
                            "part": { "kind": "status", "id": "status", "status": "thinking" },
                        }),
                    );
                }
            }
            ProviderStreamEvent::TextDelta(delta) => {
                if delta.is_empty() {
                    return;
                }
                let (started_now, switch_writing, utf16_offset, started_at) = {
                    let Some(state) = self.sessions.get_mut(bot_id) else {
                        return;
                    };
                    if &state.view.turn_id != turn_id || state.finished {
                        return;
                    }
                    let switch = state.view.status != "writing" || state.view.tool_name.is_some();
                    "writing".clone_into(&mut state.view.status);
                    state.view.tool_name = None;
                    let started_now = !state.view.reply_part_started;
                    state.view.reply_part_started = true;
                    let offset = state.view.reply_text.encode_utf16().count();
                    state.view.reply_text.push_str(&delta);
                    (started_now, switch, offset, state.view.started_at)
                };
                self.publish_view();

                if switch_writing {
                    let rev = self.core.next_revision();
                    self.core.emit_event(
                        "part_completed",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "part_completed",
                            "revision": rev,
                            "botId": bot_id,
                            "turnId": turn_id,
                            "part": { "kind": "status", "id": "status", "status": "writing" },
                        }),
                    );
                }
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
                        "turnId": turn_id,
                        "partId": "reply",
                        "offset": utf16_offset,
                        "delta": delta,
                    }),
                );
            }
            ProviderStreamEvent::ToolStarted { name } => {
                let clean_name = name.trim_start_matches("mcp__sigo__").to_owned();
                {
                    let Some(state) = self.sessions.get_mut(bot_id) else {
                        return;
                    };
                    if &state.view.turn_id != turn_id || state.finished {
                        return;
                    }
                    "tool".clone_into(&mut state.view.status);
                    state.view.tool_name = Some(clean_name.clone());
                }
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
                        "turnId": turn_id,
                        "part": {
                            "kind": "status",
                            "id": "status",
                            "status": "tool",
                            "toolName": clean_name,
                        },
                    }),
                );
            }
            ProviderStreamEvent::ToolFinished => {
                if let Some(state) = self.sessions.get_mut(bot_id)
                    && &state.view.turn_id == turn_id
                    && !state.finished
                {
                    state.view.tool_name = None;
                    "thinking".clone_into(&mut state.view.status);
                    self.publish_view();
                }
            }
        }
    }
}

fn short_hex_12() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_owned()
}

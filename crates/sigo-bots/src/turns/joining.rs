//! Messages that the owner sends while a turn runs, and how they get into it (ADR-0133).
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use sigo_store::StoreError;
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ConversationId, ConversationItemId, TurnId};
use tokio::sync::Notify;

use super::provider::{BrainMessage, ProviderStreamEvent, ResolvedBrainTarget};
use super::state_machine::is_in_conversation;
use super::store::TurnRecord;
use super::{TurnEngine, request_images, shared_lock};
use crate::ConversationKind;

/// What waits in a turn of its own, and can go into the turn that runs.
pub(crate) struct WaitingMessages {
    /// The turn in which they wait. It names them until the CLI took them.
    pub from: TurnId,
    pub messages: Vec<BrainMessage>,
}

/// Where the driver of a CLI gets the messages that came after its turn began.
pub(crate) trait Joining: Send + Sync {
    /// Returns when another message may wait.
    fn arrived(&self) -> BoxFuture<'_, ()>;

    /// The messages that waited longest. They are recorded as sent before this returns, so the caller
    /// has to send them, once.
    fn send_next(&self) -> BoxFuture<'_, Option<WaitingMessages>>;

    /// The CLI confirmed that the model reads them in this turn. Returns what the owner sees of them.
    fn taken<'a>(&'a self, from: &'a TurnId) -> BoxFuture<'a, Vec<ConversationItemId>>;
}

/// Read by the model with a message that came while it worked. Without it Claude Code writes its whole
/// answer again.
const KEEP_WRITTEN: &str = "\n\n[Message from Sigo. The owner does not see it.]\nThe owner sent this while you were at work. What you have written so far stays as it is, so do not write it again.";

/// Says with the last message of the owner that it came while the answer before it was written.
pub(super) fn say_it_came_meanwhile(messages: &mut [BrainMessage]) {
    if let Some(last) = messages.iter_mut().rfind(|message| message.role == "user") {
        last.text.push_str(KEEP_WRITTEN);
    }
}

/// How the messages of a conversation get into the turn that a CLI works on.
pub(super) struct TurnJoining {
    engine: TurnEngine,
    bot: BotId,
    conversation: ConversationId,
    turn: TurnId,
    target: ResolvedBrainTarget,
    arrivals: Arc<Notify>,
    taken: AtomicU32,
}

fn may_join(turn: &TurnRecord, kind: ConversationKind) -> bool {
    is_in_conversation(turn, kind) && !kind.is_outside()
}

/// It still waits, and its own turn answers it.
fn could_not_join(turn: &TurnId, error: &StoreError) {
    tracing::warn!(%turn, %error, "A message could not join a turn");
}

impl TurnEngine {
    /// Tells the turn that runs in the conversation that a message waits.
    pub(super) fn message_waits(&self, conversation: &ConversationId) {
        shared_lock(&self.arrivals, conversation).notify_one();
    }

    /// `None` when nothing may join the turn. What others say in an Outside conversation joins it in the
    /// store, and a judgement is not in the conversation.
    pub(super) fn joining(
        &self,
        turn: &TurnRecord,
        kind: ConversationKind,
        target: &ResolvedBrainTarget,
    ) -> Option<Arc<TurnJoining>> {
        may_join(turn, kind).then(|| {
            Arc::new(TurnJoining {
                engine: self.clone(),
                bot: turn.bot_id.clone(),
                conversation: turn.conversation_id.clone(),
                turn: turn.id.clone(),
                target: target.clone(),
                arrivals: shared_lock(&self.arrivals, &turn.conversation_id),
                taken: AtomicU32::new(0),
            })
        })
    }

    /// Takes what waits into a turn whose model is asked again after its tools.
    pub(super) async fn take_waiting(&self, turn: &TurnRecord, kind: ConversationKind) {
        if !may_join(turn, kind) {
            return;
        }
        let taken = self
            .core
            .turn_store
            .take_waiting(&turn.id, self.core.now_ms());
        let items = taken.await.unwrap_or_else(|error| {
            could_not_join(&turn.id, &error);
            Vec::new()
        });
        if !items.is_empty() {
            let seen = items.iter().map(|item| item.id.clone()).collect();
            self.core.emit_changed_items(&items).await;
            self.apply_provider_stream_event(
                &turn.bot_id,
                &turn.id,
                ProviderStreamEvent::Seen(seen),
            )
            .await;
        }
    }
}

impl TurnJoining {
    pub(super) fn as_port(self: Arc<Self>) -> Arc<dyn Joining> {
        self
    }

    /// The turn as its model knows it after a step: what joined is in the answer and in the session.
    pub(super) fn read_by(joining: Option<&Self>, mut turn: TurnRecord) -> TurnRecord {
        turn.steering_count += joining.map_or(0, |joining| joining.taken.load(Ordering::SeqCst));
        turn
    }

    async fn next(&self) -> Result<Option<WaitingMessages>, StoreError> {
        let core = &self.engine.core;
        let sent = core
            .turn_store
            .send_waiting(&self.conversation, &self.turn, core.now_ms())
            .await?;
        let Some((from, messages)) = sent else {
            return Ok(None);
        };
        // Nobody can change them from here on.
        let items = core.turn_store.messages_of(&from).await?;
        core.emit_changed_items(&items).await;
        let mut messages: Vec<_> = messages
            .into_iter()
            .map(|message| message.for_model(false))
            .collect();
        say_it_came_meanwhile(&mut messages);
        request_images::choose(&core.attachments, &self.bot, &self.target, &mut messages).await;
        Ok(Some(WaitingMessages { from, messages }))
    }
}

impl Joining for TurnJoining {
    fn arrived(&self) -> BoxFuture<'_, ()> {
        Box::pin(self.arrivals.notified())
    }

    fn send_next(&self) -> BoxFuture<'_, Option<WaitingMessages>> {
        Box::pin(async move {
            self.next().await.unwrap_or_else(|error| {
                could_not_join(&self.turn, &error);
                None
            })
        })
    }

    fn taken<'a>(&'a self, from: &'a TurnId) -> BoxFuture<'a, Vec<ConversationItemId>> {
        Box::pin(async move {
            let core = &self.engine.core;
            let taken = core.turn_store.take_sent(&self.turn, from, core.now_ms());
            match taken.await {
                Ok(items) => {
                    let count = u32::try_from(items.len()).unwrap_or(u32::MAX);
                    self.taken.fetch_add(count, Ordering::SeqCst);
                    core.emit_changed_items(&items).await;
                    items.into_iter().map(|item| item.id).collect()
                }
                Err(error) => {
                    tracing::error!(turn = %self.turn, %error, "A message that joined was not saved");
                    Vec::new()
                }
            }
        })
    }
}

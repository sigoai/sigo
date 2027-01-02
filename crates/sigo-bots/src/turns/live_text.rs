//! The text that a turn shows while it is written, and what becomes of it when the turn does not end with
//! it (ADR-0061, ADR-0032). The store is in `store/shown_text.rs`.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sigo_types::id::{BotId, ConversationItemId, TurnId};
use tokio::sync::mpsc;
use tokio::time::{Instant, timeout_at};

use super::provider::{ProviderStreamEvent, ResolvedBrainTarget};
use super::{TurnEngine, bot_item_to_json};

/// At most this often a turn saves and sends its text.
const TEXT_PAUSE: Duration = Duration::from_millis(100);

impl TurnEngine {
    /// Passes on what a step says, until it is over. Text is saved before a device gets it, in pieces
    /// of what came within [`TEXT_PAUSE`], and what cannot be saved waits for the next piece. So nobody reads
    /// words that a failure would lose. Clients pace it themselves.
    pub(super) async fn show_progress(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        shows_text: bool,
        mut events: mpsc::Receiver<ProviderStreamEvent>,
        was_read: &AtomicBool,
    ) {
        let mut next_text = Instant::now();
        let mut read_ahead = None;
        let mut unsaved = String::new();
        loop {
            let event = match read_ahead.take() {
                Some(event) => event,
                None => match events.recv().await {
                    Some(event) => event,
                    None => return,
                },
            };
            let more = match event {
                ProviderStreamEvent::TextDelta(more) => more,
                ProviderStreamEvent::Seen(joined) => {
                    self.model_has(bot_id, turn_id, joined).await;
                    continue;
                }
                event => {
                    self.apply_provider_stream_event(bot_id, turn_id, event)
                        .await;
                    continue;
                }
            };
            if !shows_text {
                continue;
            }
            let mut text = std::mem::take(&mut unsaved);
            text.push_str(&more);
            // The first words do not wait.
            while let Ok(Some(event)) = timeout_at(next_text, events.recv()).await {
                match event {
                    ProviderStreamEvent::TextDelta(more) => text.push_str(&more),
                    event => {
                        read_ahead = Some(event);
                        break;
                    }
                }
            }
            next_text = Instant::now() + TEXT_PAUSE;
            let saved = self
                .core
                .turn_store
                .append_shown_text(turn_id, text.clone());
            if let Err(error) = saved.await {
                tracing::warn!(turn = %turn_id, %error, "Text is not shown, because it was not saved");
                unsaved = text;
                continue;
            }
            was_read.store(true, Ordering::Relaxed);
            self.apply_provider_stream_event(bot_id, turn_id, ProviderStreamEvent::TextDelta(text))
                .await;
        }
    }

    /// The model has the messages `joined`. What it wrote before stays above them, where the owner read it.
    pub(super) async fn model_has(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        joined: Vec<ConversationItemId>,
    ) {
        let kept = self
            .core
            .turn_store
            .keep_above_joined(bot_id, turn_id, &joined, self.core.now_ms())
            .await;
        match kept {
            Ok(items) if items.is_empty() => {}
            Ok(items) => {
                self.core.emit_changed_items(&items).await;
                self.supervisor.reset_reply(bot_id, turn_id).await;
            }
            // It is still in its turn, and the end of that keeps it.
            Err(error) => tracing::warn!(turn = %turn_id, %error, "Shown text was not kept"),
        }
        self.apply_provider_stream_event(bot_id, turn_id, ProviderStreamEvent::Seen(joined))
            .await;
    }

    /// Moves what the turn showed into the conversation, for a turn that goes on with another text. The
    /// owner reads on without a gap, and nothing that they read is replaced.
    async fn keep_shown_text(&self, bot_id: &BotId, turn_id: &TurnId) {
        let kept = self
            .core
            .turn_store
            .keep_shown_text(bot_id, turn_id, self.core.now_ms())
            .await;
        match kept {
            Ok(Some(item)) => {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&item),
                    }),
                );
                self.supervisor.reset_reply(bot_id, turn_id).await;
                self.emit_conversation_updated(bot_id, &item.conversation_id)
                    .await;
            }
            Ok(None) => {}
            // It is still in its turn, and the next start keeps it.
            Err(error) => tracing::warn!(turn = %turn_id, %error, "Shown text was not kept"),
        }
    }

    /// A message joined the turn after this answer began, so the turn gives another one. The owner may
    /// have read this one. An API model answers again from the start, so its answer gives way.
    pub(super) async fn keep_overtaken_answer(
        &self,
        target: &ResolvedBrainTarget,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) {
        if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
            self.keep_shown_text(bot_id, turn_id).await;
        }
    }

    /// The turn waits for the answer to a Decision card.
    pub(super) async fn park_on_decision(&self, bot_id: &BotId, turn_id: &TurnId) {
        self.keep_shown_text(bot_id, turn_id).await;
        self.release_active_turn_for_park(bot_id, turn_id).await;
    }
}

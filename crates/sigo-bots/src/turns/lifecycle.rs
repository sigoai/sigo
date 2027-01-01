use super::state_machine::{CONTEXT_FULL, full_context_words};
use super::store::FailureNotice;
use super::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotDocument, BotSummary, BrainTargetError, CliCursorRecord,
    DecisionCardView, FinishedCliSession, JUDGE_TURN_KIND, MAX_SUMMARY_CHARS, MAX_TAIL_LINE_CHARS,
    ModelNotReady, MutexExt, ProviderFailure, ProviderStreamEvent, ResolvedBrainTarget,
    ResolvedModelTarget, StartupRecoveryReport, StoreError, StreamEventEnvelope, TurnEngine, Value,
    WAKE_TURN_KIND, bot_document_to_json, bot_item_to_json, bot_summary_to_json, clip_str, codes,
    compute_cli_cursor_prefix_hash, model_readiness_to_json, request_images,
};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::{BotId, ConversationId, ConversationItemId, TurnId};
use thiserror::Error;

/// A conversation snapshot could not be assembled for a subscriber.
#[derive(Debug, Error)]
pub enum TurnSnapshotError {
    #[error("Bot not found.")]
    BotNotFound,
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Document(#[from] std::io::Error),
    #[error("{0}")]
    Json(#[from] serde_json::Error),
}

impl IntoDomainError for TurnSnapshotError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::BotNotFound => {
                DomainError::new(ErrorKind::NotFound, codes::BOT_NOT_FOUND, self.to_string())
            }
            Self::Store(_) | Self::Document(_) | Self::Json(_) => {
                DomainError::new(ErrorKind::Internal, "", self.to_string())
            }
        }
    }
}

impl TurnEngine {
    pub(crate) fn emit_reset_marker(&self, marker: &crate::records::BotConversationItem) {
        let rev = self.next_revision();
        self.emit_event("conversation_item", rev, Some(&marker.bot_id), &serde_json::json!({
            "kind": "conversation_item", "revision": rev, "botId": marker.bot_id, "item": bot_item_to_json(marker),
        }));
    }

    pub(super) async fn reset_context(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
    ) -> Result<crate::turn_machine::CompactionMirrorState, super::TurnCommandError> {
        let guard = self.admission(conversation_id).lock_owned().await;
        let started = self
            .core
            .turn_store
            .start_clean_context(bot_id, conversation_id, self.core.now_ms())
            .await?
            .ok_or(super::TurnCommandError::BotNotFound)?
            .map_err(super::TurnCommandError::TurnActive)?;
        for item in &started.items {
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
        }
        for card in &started.cards {
            self.core.emit_card_updated(card, &started.bot);
        }
        if !started.cards.is_empty() {
            self.emit_bots_updated().await;
        }
        // The line about a failed summary goes with the context.
        self.emit_conversation_updated(bot_id, conversation_id)
            .await;
        drop(guard);
        self.answer_what_had_no_room(bot_id, conversation_id).await;
        Ok(started.checkpoint)
    }

    pub(super) async fn compact_bot_context(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
        instructions: Option<&str>,
    ) -> Result<super::CompactionMirrorRecord, super::TurnCommandError> {
        if self
            .core
            .turn_store
            .load_conversation_state(conversation_id)
            .await?
            .is_none_or(|state| &state.bot_id != bot_id)
        {
            return Err(super::TurnCommandError::BotNotFound);
        }
        let _lease = self.core.activity.acquire_lease();
        let window = self
            .prompt_usage
            .lock_unpoisoned()
            .get(conversation_id)
            .and_then(|(_, usage)| usage.window);
        Ok(self
            .run_compaction_checkpoint(
                conversation_id,
                None,
                instructions,
                super::compaction_trigger_tokens(window),
                std::future::pending(),
            )
            .await?)
    }

    /// Opens (or deduplicates) a standalone `DecisionCard` for a Bot, optionally marking the Bot
    /// read immediately (used for first-run onboarding `Connect services` SettingsCards).
    pub async fn open_decision_card(
        &self,
        bot_id: &BotId,
        kind: &str,
        intent_key: &str,
        payload: &Value,
        mark_read_after: bool,
    ) -> Result<Option<DecisionCardView>, StoreError> {
        let Some(outcome) = self
            .core
            .turn_store
            .open_decision_card(
                (bot_id, None),
                kind,
                intent_key,
                payload,
                None,
                self.core.now_ms(),
            )
            .await?
        else {
            return Ok(None);
        };
        let card = outcome.card;
        let card_item = outcome.card_item;
        let mut bot = outcome.bot;
        if mark_read_after
            && let Ok(Some(marked)) = self
                .core
                .turn_store
                .mark_bot_read(
                    bot_id,
                    &bot.owner_conversation_id,
                    bot.last_message_seq,
                    self.core.now_ms(),
                )
                .await
        {
            bot = marked;
        }
        self.emit_parked(bot_id, card_item.as_ref(), &card, &bot)
            .await;
        Ok(Some(card))
    }

    /// Opens a card in `conversation`, or in Main.
    pub(super) async fn open_card_in(
        &self,
        bot_id: &BotId,
        conversation: Option<ConversationId>,
        kind: &str,
        intent_key: &str,
        payload: &Value,
    ) -> Result<Option<DecisionCardView>, StoreError> {
        let now_ms = self.core.now_ms();
        let store = &self.core.turn_store;
        let opened = store
            .open_decision_card(
                (bot_id, conversation),
                kind,
                intent_key,
                payload,
                None,
                now_ms,
            )
            .await?;
        let Some(outcome) = opened else {
            return Ok(None);
        };
        self.emit_parked(
            bot_id,
            outcome.card_item.as_ref(),
            &outcome.card,
            &outcome.bot,
        )
        .await;
        Ok(Some(outcome.card))
    }

    pub async fn run_startup_reconciliation(&self) -> Result<StartupRecoveryReport, StoreError> {
        let computer_name = self
            .core
            .environment_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("this computer");
        self.core
            .turn_store
            .reconcile_on_startup(self.core.now_ms(), computer_name)
            .await
    }

    /// Auto-assigns the first Ready coding plan to a newly created Bot (ADR-0057 / SIGO-638).
    pub async fn auto_assign_ready_coding_plan(&self, bot_id: &BotId) {
        let Some(ref ma) = self.ports.model_access else {
            return;
        };

        ma.auto_assign_ready_coding_plan(bot_id).await;
    }

    /// Computes JSON `BotModelReadiness` for `bot_id`, or `None` if ModelAccess is absent.
    pub async fn model_readiness_value(&self, bot_id: &BotId) -> Option<Value> {
        let ma = self.ports.model_access.as_ref()?;

        let readiness = ma.model_readiness(bot_id).await;
        Some(model_readiness_to_json(&readiness))
    }

    pub async fn model_readiness_json(&self, bot_id: &BotId) -> String {
        self.model_readiness_value(bot_id)
            .await
            .and_then(|v| serde_json::to_string(&v).ok())
            .unwrap_or_default()
    }

    /// Publishes `model_readiness_updated` events for any Bot whose readiness changed.
    pub async fn publish_model_readiness(&self, bot_ids: Option<&[BotId]>) {
        if self.ports.model_access.is_none() {
            return;
        }
        let ids: Vec<BotId> = match bot_ids {
            Some(list) => list.to_vec(),
            None => self
                .core
                .bot_store
                .list_bots()
                .await
                .map(|bots| bots.into_iter().map(|b| b.id).collect())
                .unwrap_or_default(),
        };
        for bot_id in ids {
            if self
                .core
                .bot_store
                .get_bot(&bot_id)
                .await
                .ok()
                .flatten()
                .is_none()
            {
                self.published_readiness.lock_unpoisoned().remove(&bot_id);
                continue;
            }
            let Some(readiness) = self.model_readiness_value(&bot_id).await else {
                continue;
            };
            let fingerprint = serde_json::to_string(&readiness).unwrap_or_default();
            let changed = {
                let mut cache = self.published_readiness.lock_unpoisoned();
                if cache.get(&bot_id).map(String::as_str) == Some(fingerprint.as_str()) {
                    false
                } else {
                    cache.insert(bot_id.clone(), fingerprint);
                    true
                }
            };
            if changed {
                let rev = self.next_revision();
                self.emit_event(
                    "model_readiness_updated",
                    rev,
                    Some(&bot_id),
                    &serde_json::json!({
                        "kind": "model_readiness_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "modelReadiness": readiness,
                    }),
                );
            }
        }
    }

    pub fn active_turn_json(&self, bot_id: &BotId) -> String {
        let value = self.active_turn_value(bot_id);
        if value.is_null() {
            String::new()
        } else {
            value.to_string()
        }
    }

    pub(crate) fn active_conversation_json(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
    ) -> String {
        self.supervisor.active_turn_json(bot_id, conversation_id)
    }

    pub fn active_turn_value(&self, bot_id: &BotId) -> Value {
        self.supervisor.active_turn_value(bot_id)
    }

    pub fn is_bot_busy(&self, bot_id: &BotId) -> bool {
        self.supervisor.is_bot_busy(bot_id)
    }

    pub async fn wait_for_turn_idle(&self, bot_id: &BotId) {
        self.supervisor.wait_for_turn_idle(bot_id).await;
    }

    pub async fn cancel_active_turn_for_migration(&self, bot_id: &BotId) {
        self.supervisor
            .cancel_active_turn_for_migration(bot_id)
            .await;
    }

    pub async fn emit_bots_updated(&self) {
        self.core.emit_bots_updated().await;
    }

    pub fn emit_documents_updated(
        &self,
        bot_id: &BotId,
        bot: &BotSummary,
        documents: &[BotDocument],
    ) {
        self.core.emit_documents_updated(bot_id, bot, documents);
    }

    pub async fn emit_bot_deleted(&self, bot_id: &BotId) {
        self.supervisor.cancel_bot(bot_id).await;
        self.core.emit_bot_deleted(bot_id).await;
    }

    pub(crate) async fn load_documents(
        &self,
        bot_id: &BotId,
        bot: &BotSummary,
    ) -> std::io::Result<Vec<BotDocument>> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")
            .await?
            .unwrap_or_default();
        let memory = self
            .core
            .files
            .read_document(bot_id, "memory")
            .await?
            .unwrap_or_default();
        let undo = self.core.memory.undo_state(bot_id, &memory).await;
        let undo = undo.map_err(std::io::Error::other)?;
        Ok(vec![
            BotDocument {
                kind: "soul".to_owned(),
                file_name: "SOUL.md".to_owned(),
                content: soul,
                updated_at: bot.soul_updated_at,
                updated_by: bot.soul_updated_by.clone(),
                undoable_changes: Vec::new(),
                undone_changes: Vec::new(),
            },
            BotDocument {
                kind: "memory".to_owned(),
                file_name: "MEMORY.md".to_owned(),
                content: memory,
                updated_at: bot.memory_updated_at,
                updated_by: bot.memory_updated_by.clone(),
                undoable_changes: undo.undoable,
                undone_changes: undo.undone,
            },
        ])
    }

    pub async fn build_snapshot_event(
        &self,
        bot_id: Option<&BotId>,
    ) -> Result<StreamEventEnvelope, TurnSnapshotError> {
        let bots = self.core.bot_store.list_bots().await?;
        let rev = self.current_revision();
        let bots_json: Vec<Value> = bots.iter().map(bot_summary_to_json).collect();

        let conversation = if let Some(target_id) = bot_id {
            let Some(bot) = self.core.bot_store.get_bot(target_id).await? else {
                return Err(TurnSnapshotError::BotNotFound);
            };
            let documents = self.load_documents(target_id, &bot).await?;
            let cards = self.core.turn_store.list_decision_cards(target_id).await?;
            let readiness = self.model_readiness_value(target_id).await;

            let mut conv = serde_json::json!({
                "bot": bot_summary_to_json(&bot),
                "documents": documents.iter().map(bot_document_to_json).collect::<Vec<_>>(),
                "outsideConversations": self.core.bot_store.outside_conversations(target_id).await?,
                // Main and the Side conversations as a list shows them. `conversation_updated`
                // follows whenever one of them changes.
                "conversations": self.core.turn_store.owner_conversations(target_id).await?,
                "decisionCards": cards,
                // The content of a conversation is read with `GetBotConversation`. The turns
                // are here so that the part events that follow have a turn to change.
                "activeTurns": self.supervisor.active_turns_value(target_id),
            });
            if let Some(r) = readiness
                && let Some(obj) = conv.as_object_mut()
            {
                obj.insert("modelReadiness".to_owned(), r);
            }
            Some(conv)
        } else {
            None
        };

        let mut payload = serde_json::json!({
            "kind": "snapshot",
            "protocolVersion": BOT_CONVERSATION_PROTOCOL_VERSION,
            "revision": rev,
            "environmentId": self.core.environment_id,
            "bots": bots_json,
        });
        if let Some(conv) = conversation
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("conversation".to_owned(), conv);
        }
        let event_json = serde_json::to_string(&payload)?;
        Ok(StreamEventEnvelope {
            kind: "snapshot".to_owned(),
            revision: rev,
            bot_id: bot_id.map(ToOwned::to_owned),
            event_json,
        })
    }

    pub(super) fn emit_event(
        &self,
        kind: &str,
        revision: i64,
        bot_id: Option<&BotId>,
        payload: &Value,
    ) {
        self.core.emit_event(kind, revision, bot_id, payload);
    }

    pub(super) async fn require_ready_model(
        &self,
        bot_id: &BotId,
        bot: &BotSummary,
    ) -> Result<(), ModelNotReady> {
        let Some(ref ma) = self.ports.model_access else {
            return Ok(());
        };
        if ma.model_readiness(bot_id).await.state == "ready" {
            return Ok(());
        }
        // Re-probe host runtimes once before refusing send (ADR-0057).
        ma.refresh_host_runtimes(false).await;
        let readiness = ma.model_readiness(bot_id).await;
        let ready = readiness.state == "ready";
        if !ready {
            // Force-publish readiness so open clients show the fix card immediately.
            self.published_readiness.lock_unpoisoned().remove(bot_id);
        }
        self.publish_model_readiness(Some(std::slice::from_ref(bot_id)))
            .await;
        if ready {
            return Ok(());
        }
        Err(ModelNotReady {
            name: bot.name.clone(),
            readiness: Box::new(readiness),
        })
    }

    pub(super) async fn resolve_turn_target(
        &self,
        bot: &BotId,
        kind: crate::ConversationKind,
    ) -> Result<ResolvedBrainTarget, BrainTargetError> {
        let target = self.resolve_brain_target(bot).await?;
        if kind.read_or_propose() && !target.isolated_for_outside() {
            return Err(super::OutsideError::ModelNotIsolated.into());
        }
        Ok(target)
    }

    pub(super) async fn resolve_brain_target(
        &self,
        bot_id: &BotId,
    ) -> Result<ResolvedBrainTarget, BrainTargetError> {
        let Some(ref ma) = self.ports.model_access else {
            return Err(BrainTargetError::ModelAccessUnavailable);
        };
        let target = ma.resolve_model_target(bot_id).await?;
        Ok(match target {
            ResolvedModelTarget::SubscriptionCli {
                adapter,
                cli_kind,
                executable_path,
                model_id,
                effort,
                sees_images,
            } => ResolvedBrainTarget::SubscriptionCli {
                adapter,
                cli_kind,
                executable_path,
                model_id,
                effort,
                sees_images,
            },
            ResolvedModelTarget::HttpApi {
                credential_id,
                provider,
                protocol,
                base_url,
                api_key,
                model_id,
                sees_images,
            } => ResolvedBrainTarget::HttpApi {
                credential_id,
                provider,
                protocol,
                base_url,
                api_key,
                model_id,
                sees_images,
            },
        })
    }

    pub(super) async fn push_live_activity(&self, bot_id: &BotId, turn_id: &TurnId, entry: Value) {
        self.supervisor
            .push_live_activity(bot_id, turn_id, entry)
            .await;
    }

    pub(super) async fn apply_provider_stream_event(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        evt: ProviderStreamEvent,
    ) {
        self.supervisor
            .apply_provider_stream_event(bot_id, turn_id, evt)
            .await;
    }

    /// Moves what the turn showed into the conversation, for a turn that goes on with another text. The
    /// owner reads on without a gap, and nothing that they read is replaced.
    pub(super) async fn keep_shown_text(&self, bot_id: &BotId, turn_id: &TurnId) {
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

    pub(super) async fn release_active_turn_for_park(&self, bot_id: &BotId, turn_id: &TurnId) {
        let done = self.supervisor.take_parked(bot_id, turn_id).await;
        if let Ok(Some(bot)) = self.core.bot_store.get_bot(bot_id).await
            && let Ok(Some(turn)) = self.core.turn_store.get_turn(turn_id).await
        {
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "conversationId": turn.conversation_id,
                    "status": "stopped",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
        }
        if let Some(done) = done {
            done.cancel();
        }
    }

    pub(super) async fn finish_done(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        started_at: i64,
        reply_text: &str,
        cli_session: Option<FinishedCliSession<'_>>,
        admission: tokio::sync::OwnedMutexGuard<()>,
    ) {
        let finished_at = self.core.now_ms();
        let duration_ms = (finished_at - started_at).max(0);
        let snapshot = self.supervisor.finish_snapshot(bot_id, turn_id).await;
        let (activities, had_part, done) = match snapshot {
            Some(s) => (s.activities, s.reply_text.is_some(), Some(s.done)),
            None => (Vec::new(), false, None),
        };

        let trimmed = reply_text.trim();
        if let Ok(Some((items, expired_cards, bot))) = self
            .core
            .turn_store
            .settle_turn_done(
                bot_id,
                turn_id,
                trimmed,
                &activities,
                duration_ms,
                finished_at,
            )
            .await
        {
            // The reply is durable. A new message can start while we record the cursor.
            drop(admission);
            // Persist Coding plan session cursor in SQLite WAL BEFORE emitting `turn_finished`
            // so even an immediate `SIGKILL` after turn completion never loses the session cursor.
            // A checkpoint committed since the step started replaced the context this session holds.
            // A judgement leaves no items, and its end is still told.
            let Ok(conversation_id) = self
                .turn_progress(turn_id)
                .await
                .map(|it| it.conversation_id)
            else {
                return;
            };
            if let Some(last) = items.last() {
                self.remember_session(bot_id, cli_session, last, finished_at)
                    .await;
            }

            if self.finished.receiver_count() > 0 {
                let _ = self.finished.send(super::FinishedTurn {
                    conversation_id: conversation_id.clone(),
                    bot_id: bot_id.clone(),
                    turn_id: turn_id.clone(),
                    reply: trimmed.to_owned(),
                });
            }
            if had_part || !trimmed.is_empty() {
                let rev = self.next_revision();
                self.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "conversationId": conversation_id,
                        "part": { "kind": "text", "id": "reply", "text": trimmed },
                    }),
                );
            }
            for item in items {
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
            }
            for card in expired_cards {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "conversationId": conversation_id,
                    "status": "done",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated().await;
            self.emit_conversation_updated(bot_id, &conversation_id)
                .await;
        }
        if let Some(done) = done {
            done.cancel();
        }
    }

    /// Saves the session of a turn that is settled, as the one that holds the conversation through the
    /// item `last`. Not when a checkpoint was committed since the step started: it replaced the context
    /// that this session holds.
    async fn remember_session(
        &self,
        bot_id: &BotId,
        session: Option<FinishedCliSession<'_>>,
        last: &crate::BotConversationItem,
        now_ms: i64,
    ) {
        let conversation = &last.conversation_id;
        let store = &self.core.turn_store;
        if let Some(session) = session
            && let Ok(Some(kind)) = store.conversation_kind(bot_id, conversation).await
            && let Ok((system_prompt, mut history, epoch)) = self
                .build_completed_history_prompt(bot_id, conversation, kind, last.seq)
                .await
            && epoch == session.compaction_epoch
            && !history.is_empty()
        {
            let images = &self.core.attachments;
            request_images::choose(images, bot_id, session.target, &mut history).await;
            let prefix_hash =
                compute_cli_cursor_prefix_hash(session.basis(&system_prompt), &history);
            let cursor = CliCursorRecord {
                conversation_id: conversation.clone(),
                bot_id: bot_id.to_owned(),
                adapter: session.adapter.to_owned(),
                compaction_epoch: epoch,
                cli_session_id: session.cli_session_id,
                synced_message_count: u32::try_from(history.len()).unwrap_or(u32::MAX),
                prefix_hash,
                updated_at: now_ms,
            };
            let _ = store.upsert_cli_cursor(cursor, session.pictures).await;
        }
    }

    pub(super) async fn finish_aborted(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        started_at: i64,
        partial_text: String,
        cli_session: Option<FinishedCliSession<'_>>,
    ) {
        let finished_at = self.core.now_ms();
        let duration_ms = (finished_at - started_at).max(0);
        let snapshot = self.supervisor.finish_snapshot(bot_id, turn_id).await;
        // The supervisor drains all deltas for this turn, including those before tool calls.
        // A CLI can return partial text without having streamed a reply part.
        let (activities, partial_text, done) = match snapshot {
            Some(s) => (
                s.activities,
                s.reply_text.unwrap_or(partial_text),
                Some(s.done),
            ),
            None => (Vec::new(), partial_text, None),
        };

        if let Ok(Some((items, cards, bot))) = self
            .core
            .turn_store
            .settle_turn_aborted(
                bot_id,
                turn_id,
                &partial_text,
                &activities,
                duration_ms,
                finished_at,
            )
            .await
        {
            // A judgement leaves no items, and its end is still told.
            let Ok(conversation_id) = self
                .turn_progress(turn_id)
                .await
                .map(|it| it.conversation_id)
            else {
                return;
            };
            if let Some(last) = items.last() {
                self.remember_session(bot_id, cli_session, last, finished_at)
                    .await;
            }
            if !partial_text.is_empty() {
                let rev = self.next_revision();
                self.emit_event(
                    "part_completed",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "part_completed",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "conversationId": conversation_id,
                        "part": { "kind": "text", "id": "reply", "text": partial_text },
                    }),
                );
            }
            for item in items {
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
            }
            for card in cards {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "conversationId": conversation_id,
                    "status": "stopped",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated().await;
            self.emit_conversation_updated(bot_id, &conversation_id)
                .await;
        }
        if let Some(done) = done {
            done.cancel();
        }
    }

    pub(super) async fn finish_failed(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        started_at: i64,
        retry_item_id: Option<&ConversationItemId>,
        failure: ProviderFailure,
    ) {
        let finished_at = self.core.now_ms();
        let duration_ms = (finished_at - started_at).max(0);
        let snapshot = self.supervisor.finish_snapshot(bot_id, turn_id).await;
        let (activities, done) = match snapshot {
            Some(s) => (s.activities, Some(s.done)),
            None => (Vec::new(), None),
        };

        let turn = self.core.turn_store.get_turn(turn_id).await.ok().flatten();
        let is_kind = |kind| turn.as_ref().is_some_and(|turn| turn.kind == kind);
        let is_wake = is_kind(WAKE_TURN_KIND);
        let full = failure.failure_code == CONTEXT_FULL;
        // A turn that waited in the line starts without its message, which has to go again here.
        let waited = match &turn {
            Some(turn) if full && retry_item_id.is_none() => {
                let store = &self.core.turn_store;
                let item = store.find_user_item_for_turn(&turn.conversation_id, turn_id);
                item.await.ok().flatten().map(|item| item.id)
            }
            _ => None,
        };
        let retry_item_id = retry_item_id.or(waited.as_ref());
        // The model notice covers these for a message that the owner sent. Nothing else would tell
        // them that a Task waits.
        let opens_card = is_wake
            || !(is_kind(JUDGE_TURN_KIND)
                || matches!(
                    failure.failure_code.as_str(),
                    "limit_reached" | "invalid_key" | "out_of_credit"
                ));
        let failure_code = failure.failure_code.clone();
        let notice = if is_kind("routine") {
            // Provider summaries may contain arbitrary HTTP response bodies. Keep push text local.
            let (reason, next_step) = match failure.failure_code.as_str() {
                "routine_connection" => (
                    failure.summary,
                    "Open Connectors to restore access, then choose Start now.",
                ),
                "invalid_key" => (
                    "The provider rejected the Bot model key.".into(),
                    "Reconnect the Bot model in Settings, then choose Start now.",
                ),
                "out_of_credit" => (
                    "The Bot model is out of credit.".into(),
                    "Add credit or choose another Bot model, then choose Start now.",
                ),
                "limit_reached" => (
                    "The Bot model reached its usage limit.".into(),
                    "Wait for the model limit to reset, then choose Start now.",
                ),
                CONTEXT_FULL => (
                    "The older messages could not be summed up, so there was no room.".into(),
                    "Choose Start now.",
                ),
                _ => (
                    "The Bot model stopped before answering.".into(),
                    "Check the Bot model in Settings, then choose Start now.",
                ),
            };
            FailureNotice::Routine { reason, next_step }
        } else if opens_card {
            let tail: Vec<String> = failure
                .output_tail
                .iter()
                .map(|line| clip_str(line, MAX_TAIL_LINE_CHARS))
                .collect();
            let (cause, title, summary) = if full {
                let bot = self.core.bot_store.get_bot(bot_id).await.ok().flatten();
                let (title, summary) =
                    full_context_words(bot.as_ref().map_or("The Bot", |bot| &bot.name));
                (CONTEXT_FULL, title, summary)
            } else {
                (
                    "model",
                    format!(
                        "{} stopped before answering",
                        failure.agent_name.as_deref().unwrap_or("The Bot model")
                    ),
                    clip_str(&failure.summary, MAX_SUMMARY_CHARS),
                )
            };
            let mut p = serde_json::json!({
                "title": title,
                "summary": summary,
                "meta": "Turn ended",
                "tried": [],
                "cause": cause,
                "turnId": turn_id,
                "failureCode": failure.failure_code,
            });
            if let Some(obj) = p.as_object_mut() {
                if let Some(item_id) = retry_item_id {
                    obj.insert("retryItemId".to_owned(), Value::String(item_id.to_string()));
                }
                if is_wake {
                    obj.insert("retryTurnId".to_owned(), Value::String(turn_id.to_string()));
                }
                if let Some(ref label) = failure.agent_label {
                    obj.insert("agentLabel".to_owned(), Value::String(label.clone()));
                }
                if !tail.is_empty() {
                    obj.insert("outputTail".to_owned(), Value::from(tail));
                }
            }
            FailureNotice::Card(Some(p))
        } else {
            FailureNotice::Card(None)
        };

        if let Ok(Some((items, card, bot))) = self
            .core
            .turn_store
            .settle_turn_failed(
                bot_id,
                turn_id,
                &activities,
                duration_ms,
                (notice, failure_code == super::adapters::UNEXPECTED_TOOL),
                finished_at,
            )
            .await
        {
            // A judgement leaves no items, and its end is still told.
            let Ok(conversation_id) = self
                .turn_progress(turn_id)
                .await
                .map(|it| it.conversation_id)
            else {
                return;
            };
            for item in items {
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
            }
            if let Some(card) = card {
                let rev = self.next_revision();
                self.emit_event(
                    "decision_card_updated",
                    rev,
                    Some(bot_id),
                    &serde_json::json!({
                        "kind": "decision_card_updated",
                        "revision": rev,
                        "botId": bot_id,
                        "card": card,
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
            }
            let rev = self.next_revision();
            self.emit_event(
                "turn_finished",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "turn_finished",
                    "revision": rev,
                    "botId": bot_id,
                    "turnId": turn_id,
                    "conversationId": conversation_id,
                    "status": "failed",
                    "bot": bot_summary_to_json(&bot),
                }),
            );
            self.emit_bots_updated().await;
            self.emit_conversation_updated(bot_id, &conversation_id)
                .await;
        }
        if let Some(done) = done {
            done.cancel();
        }
    }
}

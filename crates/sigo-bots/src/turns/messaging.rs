use sigo_types::id::{BotId, ConversationId, OperationId, TurnId};

use super::{
    BotConversationItem, BotSummary, Duration, InsertUserTurnInput, TurnCommandError, TurnEngine,
    Value, bot_item_to_json, bot_summary_to_json, scrub_webhook_tokens, short_hex_12,
    truncate_preview, wrap_untrusted_content,
};

pub(super) struct SentMessage {
    pub bot: BotSummary,
    pub turn_id: TurnId,
    pub user_item: BotConversationItem,
    pub steered: bool,
}

pub(super) enum StopOutcome {
    StillWorking,
    Finished,
    Stopped,
    Noop,
}

impl TurnEngine {
    pub(super) async fn submit_message(
        &self,
        bot_id: BotId,
        op_id: OperationId,
        text: &str,
        source: super::MessageSource,
        quote: Option<&str>,
        outside: Option<(&ConversationId, &str)>,
    ) -> Result<SentMessage, TurnCommandError> {
        let Some(bot) = self.core.bot_store.get_bot(&bot_id).await? else {
            return Err(TurnCommandError::BotNotFound);
        };
        if bot.status == "paused" || bot.status == "quota_exhausted" {
            return Err(TurnCommandError::BotPaused(bot.name));
        }

        let conversation =
            outside.map_or_else(|| ConversationId::owner(&bot_id), |(id, _)| id.clone());
        // Idempotent replay before model-readiness check.
        if let Some(existing_turn) = self
            .core
            .turn_store
            .get_turn_by_operation_id(&conversation, &op_id)
            .await?
            && let Some(item) = self
                .core
                .turn_store
                .find_user_item_for_turn(&conversation, &existing_turn.id)
                .await?
        {
            let steered = serde_json::from_str::<Value>(&item.payload_json)
                .ok()
                .and_then(|v| v.get("steered").and_then(Value::as_bool))
                .unwrap_or(false);
            return Ok(SentMessage {
                bot,
                turn_id: existing_turn.id,
                user_item: item,
                steered,
            });
        }

        self.require_ready_model(&bot_id, &bot).await?;

        if outside.is_some()
            && !self
                .resolve_brain_target(&bot_id)
                .await
                .is_ok_and(|target| target.isolated_for_outside())
        {
            return Err(TurnCommandError::ModelNotIsolated);
        }
        let now_ms = self.core.now_ms();
        let turn_id: TurnId = format!("turn_{}", short_hex_12()).parse()?;
        let (raw_prompt_text, tainted, taint_source) =
            if let super::MessageSource::Untrusted { label } = &source {
                let content = outside.map(|(_, speaker)| format!("{speaker}: {text}"));
                let wrapped =
                    wrap_untrusted_content(content.as_deref().unwrap_or(text), Some(label));
                (wrapped.wrapped, true, Some(wrapped.source))
            } else if let Some(skills) = &self.ports.skills
                && let Some(preprocessed) = skills.preprocess_user_message(&bot_id, text).await
            {
                (
                    preprocessed.content,
                    preprocessed.tainted,
                    preprocessed.taint_source,
                )
            } else {
                (text.to_owned(), false, None)
            };
        let source = match source {
            super::MessageSource::Untrusted { .. } if outside.is_none() => {
                super::MessageSource::Untrusted {
                    label: taint_source.clone().unwrap_or_default(),
                }
            }
            source => source,
        };
        let (display_text, _) = scrub_webhook_tokens(text);
        let (mut prompt_text, _) = scrub_webhook_tokens(&raw_prompt_text);
        let quote = quote
            .filter(|q| !q.is_empty())
            .map(|q| scrub_webhook_tokens(q).0);
        let (tainted, taint_source) = if let Some(quote) = &quote {
            let wrapped = wrap_untrusted_content(quote, Some("quoted message"));
            prompt_text.push('\n');
            prompt_text.push_str(&wrapped.wrapped);
            (true, Some(wrapped.source))
        } else {
            (tainted, taint_source)
        };

        let steered_turn_id = outside
            .is_none()
            .then(|| self.supervisor.steered_turn_id(&bot_id))
            .flatten();

        let turn_store = &self.core.turn_store;
        let input = InsertUserTurnInput {
            conversation_id: conversation,
            speaker: outside.map(|(_, speaker)| speaker.to_owned()),
            bot_id: bot_id.clone(),
            turn_id,
            operation_id: op_id,
            display_text,
            source,
            quote,
            prompt_text,
            steered_turn_id,
            tainted,
            taint_source,
            reply_to_card_id: None,
            reply_to_title: None,
            now_ms,
        };
        let outcome = turn_store
            .insert_user_turn_and_message(input)
            .await?
            .accepted()?;

        if outcome.replayed {
            return Ok(SentMessage {
                bot: outcome.bot,
                turn_id: outcome.turn.id,
                user_item: outcome.user_item,
                steered: outcome.steered,
            });
        }

        // Emit user_message & bots_updated immediately.
        let rev = self.next_revision();
        self.emit_event(
            "conversation_item",
            rev,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "conversation_item",
                "revision": rev,
                "botId": bot_id,
                "item": bot_item_to_json(&outcome.user_item),
            }),
        );
        self.emit_bots_updated().await;

        if outcome.steered {
            // Record steer activity on the active turn.
            let steer_entry = serde_json::json!({
                "kind": "turn_steered",
                "id": format!("steer_{}", short_hex_12()),
                "summary": format!("Steered active turn with: {}", truncate_preview(text, 80)),
                "createdAt": now_ms,
            });
            self.push_live_activity(&bot_id, steer_entry).await;
        }

        // Spawn the durable turn execution loop (holding an active lease until completion or park).
        let engine = self.clone();
        let turn_for_bg = outcome.turn.clone();
        let user_item_id = outcome.user_item.id.clone();
        let _ = self
            .supervisor
            .spawn_task(Box::pin(async move {
                Box::pin(engine.execute_turn_async(turn_for_bg, Some(user_item_id), None)).await;
            }))
            .await;

        Ok(SentMessage {
            bot: outcome.bot,
            turn_id: outcome.turn.id,
            user_item: outcome.user_item,
            steered: outcome.steered,
        })
    }

    pub(super) async fn stop_bot_turn(
        &self,
        bot_id: BotId,
        turn_id: TurnId,
    ) -> Result<StopOutcome, TurnCommandError> {
        let active_wait = self.supervisor.cancel_matching(&bot_id, &turn_id).await;

        if let Some(done) = active_wait {
            let waited = tokio::time::timeout(Duration::from_secs(10), done.cancelled()).await;
            if waited.is_err() {
                return Ok(StopOutcome::StillWorking);
            }
            let settled = self.core.turn_store.get_turn(&turn_id).await?;
            return if settled.as_ref().is_some_and(|t| t.status == "aborted") {
                Ok(StopOutcome::Stopped)
            } else {
                Ok(StopOutcome::Finished)
            };
        }

        // Check if the turn is durably parked waiting for a DecisionCard.
        if let Some(turn) = self.core.turn_store.get_turn(&turn_id).await?
            && turn.bot_id == bot_id
            && turn.status == "parked_decision"
        {
            let now_ms = self.core.now_ms();
            let duration = (now_ms - turn.started_at).max(0);
            let ts = &self.core.turn_store;

            let settled = ts
                .settle_turn_aborted(&bot_id, &turn_id, "", &[], duration, now_ms)
                .await?;
            if let Some((items, cards, bot)) = settled {
                for item in items {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(&bot_id),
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
                        Some(&bot_id),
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
                    Some(&bot_id),
                    &serde_json::json!({
                        "kind": "turn_finished",
                        "revision": rev,
                        "botId": bot_id,
                        "turnId": turn_id,
                        "status": "stopped",
                        "bot": bot_summary_to_json(&bot),
                    }),
                );
                self.emit_bots_updated().await;
            }
            return Ok(StopOutcome::Stopped);
        }

        Ok(StopOutcome::Noop)
    }

    pub(super) async fn mark_conversation_read(
        &self,
        bot_id: BotId,
        conversation_id: &ConversationId,
        read_seq: u32,
    ) -> Result<BotSummary, TurnCommandError> {
        let Some(bot) = self
            .core
            .turn_store
            .mark_bot_read(&bot_id, conversation_id, read_seq, self.core.now_ms())
            .await?
        else {
            return Err(TurnCommandError::BotNotFound);
        };
        self.emit_bots_updated().await;
        Ok(bot)
    }
}

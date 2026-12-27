use std::sync::Arc;

use serde_json::Value;
use sigo_types::id::{BotId, DecisionCardId, OperationId, TurnId};

use crate::tasks::{answer_of_reply, store::BotTask};

use super::{
    AnswerCardOutcome, BotConversationItem, BotSummary, DecisionCardView, InsertUserTurnInput,
    TurnCommandError, TurnEngine, bot_item_to_json, bot_summary_to_json, short_hex_12,
};

pub(super) enum CardAnswer {
    Answered {
        bot: Box<BotSummary>,
        card: DecisionCardView,
        updated_task: Option<Box<BotTask>>,
    },
    Rejected {
        reason: &'static str,
        detail: Option<String>,
        card: Option<DecisionCardView>,
    },
}

pub(super) struct CardReply {
    pub bot: BotSummary,
    pub user_item: BotConversationItem,
    pub routed_to_terminal: bool,
}

impl TurnEngine {
    pub(super) async fn settle_decision(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        expected_version: u32,
        answer: Value,
        device_label: &str,
    ) -> Result<CardAnswer, TurnCommandError> {
        // Preflight: if this is an Error turn Retry, verify the Bot's model is Ready first.
        let is_turn_retry = answer.get("decision").and_then(Value::as_str) == Some("retry");
        if is_turn_retry
            && let Some(card) = self.core.turn_store.get_decision_card(&card_id).await?
            && card.bot_id == bot_id
            && card.kind == "error"
            && card.status == "pending"
            && card
                .payload
                .get("retryItemId")
                .and_then(Value::as_str)
                .is_some()
            && let Some(bot) = self.core.bot_store.get_bot(&bot_id).await?
        {
            self.require_ready_model(&bot_id, &bot).await?;
        }

        // Preflight: if this is an automation SettingsCard Confirm, apply the routine proposal
        // before settling the card so version conflicts mark the card stale atomically.
        if answer.get("decision").and_then(Value::as_str) == Some("confirm")
            && let Some(routines) = self.ports.routines.as_ref()
            && let Some(card) = self.core.turn_store.get_decision_card(&card_id).await?
            && card.bot_id == bot_id
            && card.kind == "setting"
            && card.status == "pending"
            && card.version == expected_version
            && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
            && let Err(err) = routines.apply_proposal_by_card_id(&card_id).await
        {
            return self
                .reject_stale_card(&bot_id, &card_id, expected_version, err.to_string())
                .await;
        }

        // Preflight: approving a tool call only means something while its turn is parked on it.
        if answer.get("decision").and_then(Value::as_str) == Some("approve")
            && let Some(card) = self.core.turn_store.get_decision_card(&card_id).await?
            && card.bot_id == bot_id
            && card.kind == "guardrail"
            && card.status == "pending"
            && card.version == expected_version
            && let Some(turn_id) = card
                .payload
                .get("signalKey")
                .and_then(Value::as_str)
                .and_then(|key| key.strip_prefix("gate:"))
                .and_then(|key| key.split(':').next())
                .and_then(|id| id.parse().ok())
            && self
                .core
                .turn_store
                .get_turn(&turn_id)
                .await?
                .is_none_or(|turn| turn.parked_card_id.as_ref() != Some(&card_id))
        {
            let reason = "The turn that asked for this has already ended, so nothing ran. Ask the Bot again.";
            return self
                .reject_stale_card(&bot_id, &card_id, expected_version, reason.to_owned())
                .await;
        }

        let answered_by = if device_label.trim().is_empty() {
            "This computer".to_owned()
        } else {
            device_label.trim().to_owned()
        };
        let now_ms = self.core.now_ms();
        let ts = &self.core.turn_store;

        let outcome = ts
            .answer_decision_card(
                &self.core.environment_id,
                &bot_id,
                &card_id,
                expected_version,
                &answer,
                &answered_by,
                now_ms,
            )
            .await?;

        match outcome {
            AnswerCardOutcome::Rejected {
                reason,
                detail,
                card,
                bot,
            } => {
                if reason == "expired"
                    && let (Some(c), Some(b)) = (card.as_ref(), bot.as_ref())
                {
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(&bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": c,
                            "bot": bot_summary_to_json(b),
                        }),
                    );
                    self.emit_bots_updated().await;
                }
                Ok(CardAnswer::Rejected {
                    reason,
                    detail,
                    card,
                })
            }
            AnswerCardOutcome::Answered {
                card,
                bot,
                resumed_turn,
                updated_task,
                change_feedback_item,
            } => {
                if let Some(ref feedback_item) = change_feedback_item {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(&bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(feedback_item),
                        }),
                    );
                }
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

                // Route task-linked card answers (terminal PTY delivery, cancel_task, retry_direction).
                Arc::clone(&self.ports.tasks)
                    .on_decision_answered(&card, &answer, updated_task.as_deref(), &bot)
                    .await;
                if card.kind == "setting"
                    && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
                    && answer.get("decision").and_then(Value::as_str) == Some("later")
                    && let Some(routines) = self.ports.routines.as_ref()
                {
                    routines.reject_proposal_by_card_id(&card.id).await;
                }
                self.emit_bots_updated().await;

                // Resume parked guardrail turn OR retry failed turn!
                if let Some(resumed) = resumed_turn {
                    let engine = self.clone();
                    let _ = self
                        .supervisor
                        .spawn_task(Box::pin(async move {
                            engine.resume_parked_turn_async(*resumed).await;
                        }))
                        .await;
                } else if card.kind == "error"
                    && answer.get("decision").and_then(Value::as_str) == Some("retry")
                    && let Some(retry_item_id) = card
                        .payload
                        .get("retryItemId")
                        .and_then(Value::as_str)
                        .and_then(|id| id.parse().ok())
                {
                    self.start_retry_turn_from_card(&bot, &card, &retry_item_id)
                        .await;
                }

                Ok(CardAnswer::Answered {
                    bot: Box::new(bot),
                    card,
                    updated_task,
                })
            }
        }
    }

    /// Settles a pending card as `stale` and tells the caller why its answer did not apply.
    async fn reject_stale_card(
        &self,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        stale_reason: String,
    ) -> Result<CardAnswer, TurnCommandError> {
        let store = &self.core.turn_store;

        let now_ms = self.core.now_ms();
        let updated = store
            .mark_decision_card_stale(bot_id, card_id, expected_version, &stale_reason, now_ms)
            .await?;
        let mut card = None;
        if let Some((stale_card, stale_bot)) = updated {
            let rev = self.next_revision();
            self.emit_event(
                "decision_card_updated",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "decision_card_updated",
                    "revision": rev,
                    "botId": bot_id,
                    "card": stale_card,
                    "bot": bot_summary_to_json(&stale_bot),
                }),
            );
            self.emit_bots_updated().await;
            card = Some(stale_card);
        }
        Ok(CardAnswer::Rejected {
            reason: "stale",
            detail: Some(stale_reason),
            card,
        })
    }

    pub(super) async fn post_decision_reply(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        op_id: OperationId,
        text: &str,
        device_label: &str,
    ) -> Result<CardReply, TurnCommandError> {
        let card = self
            .core
            .turn_store
            .get_decision_card(&card_id)
            .await?
            .filter(|card| card.bot_id == bot_id)
            .ok_or(TurnCommandError::DecisionNotFound)?;

        let now_ms = self.core.now_ms();

        // A reply quoted from an open card can settle it, and then `answer_to_run` routes it to the
        // live Run (decision 0141).
        if let Some(answer) = answer_of_reply(&card, text) {
            let has_terminal = self.ports.tasks.has_terminal_for_card(&card).await;
            let task_store = &self.core.task_store;

            let user_item_and_bot = task_store
                .append_decision_reply_item(&bot_id, &card, text, now_ms)
                .await?;
            if let Some((user_item, bot)) = user_item_and_bot {
                let rev = self.next_revision();
                self.emit_event(
                    "conversation_item",
                    rev,
                    Some(&bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot_id,
                        "item": bot_item_to_json(&user_item),
                    }),
                );
                self.emit_bots_updated().await;

                if card.version == 0 {
                    return Err(TurnCommandError::InvalidAnswer);
                }
                let outcome = Box::pin(self.settle_decision(
                    bot_id,
                    card.id.clone(),
                    card.version,
                    answer,
                    device_label,
                ))
                .await?;
                if let CardAnswer::Answered { bot, .. } = outcome {
                    return Ok(CardReply {
                        bot: *bot,
                        user_item,
                        routed_to_terminal: has_terminal,
                    });
                }
                // Typing into an agent's dialog could approve what the card did not decline.
                let routed = card.kind == "question"
                    && self.ports.tasks.route_decision_reply(&card, text).await;
                return Ok(CardReply {
                    bot,
                    user_item,
                    routed_to_terminal: routed,
                });
            }
        }

        // Attempt to route quoted replies to the card's live coding terminal PTY first.
        if self.ports.tasks.route_decision_reply(&card, text).await {
            let task_store = &self.core.task_store;

            let Some((user_item, bot)) = task_store
                .append_decision_reply_item(&bot_id, &card, text, now_ms)
                .await?
            else {
                return Err(TurnCommandError::BotNotFound);
            };
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(&bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(&user_item),
                }),
            );
            self.emit_bots_updated().await;
            return Ok(CardReply {
                bot,
                user_item,
                routed_to_terminal: true,
            });
        }

        let title = card
            .payload
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Decision")
            .to_owned();
        let turn_id: TurnId = format!("turn_{}", short_hex_12()).parse()?;
        let prompt = format!("[Reply to {title}]: {text}");
        let ts = &self.core.turn_store;
        let input = InsertUserTurnInput {
            bot_id: bot_id.clone(),
            turn_id,
            operation_id: op_id,
            display_text: text.to_owned(),
            prompt_text: prompt,
            steered_turn_id: None,
            tainted: false,
            taint_source: None,
            reply_to_card_id: Some(card.id.clone()),
            reply_to_title: Some(title),
            now_ms,
        };
        let Some(outcome) = ts.insert_user_turn_and_message(input).await? else {
            return Err(TurnCommandError::BotNotFound);
        };

        if !outcome.replayed {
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

            let engine = self.clone();
            let turn = outcome.turn.clone();
            let user_item_id = outcome.user_item.id.clone();
            let _ = self
                .supervisor
                .spawn_task(Box::pin(async move {
                    Box::pin(engine.execute_turn_async(turn, Some(user_item_id), None)).await;
                }))
                .await;
        }

        Ok(CardReply {
            bot: outcome.bot,
            user_item: outcome.user_item,
            routed_to_terminal: false,
        })
    }
}

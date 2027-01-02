use crate::attachments::MessageAttachments;
use serde_json::Value;
use sigo_types::id::{BotId, ConversationItemId, DecisionCardId, OperationId, TurnId};

use crate::turn_machine::CONNECTOR_CARD_KIND;

use super::store::new_turn_id;
use super::{
    AnswerCardOutcome, BotConversationItem, BotSummary, DecisionCardView, InsertQuietTurnInput,
    InsertUserTurnInput, QuietTurnOutcome, RETRY_OPERATION_PREFIX, StoreError, TurnCommandError,
    TurnEngine, TurnRecord, bot_item_to_json, bot_summary_to_json, io, short_hex_12,
};

pub(super) enum CardAnswer {
    Answered {
        bot: Box<BotSummary>,
        card: DecisionCardView,
        /// The turn in which the Bot goes on with the answer.
        turn: Option<TurnId>,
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
}

impl TurnEngine {
    /// Runs the turn of an error card again, when the card offers it. The turn of a paused Bot waits.
    async fn start_retry_turn_from_card(&self, bot: &BotSummary, card: &DecisionCardView) {
        let field = |name: &str| card.payload.get(name).and_then(Value::as_str);
        let item_id = field("retryItemId").and_then(|id| id.parse().ok());
        let turn_id = field("retryTurnId").and_then(|id| id.parse().ok());
        match self.insert_retry_turn(card, item_id, turn_id).await {
            Ok(Some((turn, _))) if turn.status == "queued" => {
                self.emit_waits(&bot.id, &turn.conversation_id).await;
                self.start_waiting(&bot.id).await;
            }
            Ok(Some((turn, item_id))) => self.spawn_turn(turn, item_id).await,
            Ok(None) => {}
            Err(error) => {
                tracing::error!(card = %card.id, %error, "A turn could not be retried");
            }
        }
    }

    /// Inserts the turn that repeats the turn `turn_id`, or the message `item_id` of the owner.
    async fn insert_retry_turn(
        &self,
        card: &DecisionCardView,
        item_id: Option<ConversationItemId>,
        turn_id: Option<TurnId>,
    ) -> Result<Option<(TurnRecord, Option<ConversationItemId>)>, StoreError> {
        let store = &self.core.turn_store;
        let (kind, prompt_text, attachments, original, item_id) = if let Some(turn_id) = turn_id {
            let turn = store.get_turn(&turn_id).await?;
            let Some(turn) = turn.filter(|turn| turn.bot_id == card.bot_id) else {
                return Ok(None);
            };
            let prompt = turn.prompt_text.clone().unwrap_or_default();
            (
                turn.kind.clone(),
                prompt,
                MessageAttachments::default(),
                Some(turn),
                None,
            )
        } else {
            let Some(item_id) = item_id else {
                return Ok(None);
            };
            let Some(item) = store.find_item_by_id(&card.bot_id, &item_id).await? else {
                return Ok(None);
            };
            let turn = match &item.turn_id {
                Some(turn_id) => store.get_turn(turn_id).await?,
                None => None,
            };
            // The model answers the last message, so those that joined the turn are in it too.
            let mut text = item.text.clone();
            let mut attachments = MessageAttachments {
                ids: item.attachments.into_iter().map(|one| one.id).collect(),
                skipped: item.skipped_attachments,
            };
            if let Some(turn) = &turn {
                for joined in store.messages_of_turn(&turn.id).await? {
                    if joined.seq <= item.seq {
                        continue;
                    }
                    text = format!("{text}\n\n{}", joined.text);
                    let ids = joined.attachments.into_iter().map(|one| one.id);
                    attachments.ids.extend(ids);
                    attachments.skipped.extend(joined.skipped_attachments);
                }
            }
            ("user".to_owned(), text, attachments, turn, Some(item.id))
        };
        let now_ms = self.core.now_ms();
        let wanted = match &item_id {
            Some(item) => {
                let wanted_at = store.wanted_at(&card.conversation_id, item).await?;
                Some((item.clone(), wanted_at.unwrap_or(now_ms)))
            }
            None => None,
        };
        // The turn of a Side or a Task conversation is tried again where it failed.
        let apart = store
            .conversation_kind(&card.bot_id, &card.conversation_id)
            .await?
            .is_some_and(is_apart);
        let place = if apart {
            super::store::QuietPlace::There(card.conversation_id.clone())
        } else {
            super::store::QuietPlace::Main
        };
        let input = InsertQuietTurnInput {
            bot_id: card.bot_id.clone(),
            place,
            turn_id: new_turn_id()?,
            operation_id: format!("{RETRY_OPERATION_PREFIX}{}", card.id)
                .parse()
                .map_err(io::Error::other)?,
            kind,
            prompt_text,
            item: wanted,
            attachments,
            // What is sent again keeps its taint even after a clean context start.
            tainted: original.is_none_or(|original| original.tainted),
            reply: crate::turns::TurnReply::Always,
            only_when_idle: false,
            now_ms,
        };
        Ok(match store.insert_quiet_turn(input).await? {
            QuietTurnOutcome::Inserted(turn) => Some((*turn, item_id)),
            _ => None,
        })
    }

    /// Settles a card as a person answers it. Who sends a message again wants it now, however old it is.
    pub(super) async fn settle_decision(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        expected_version: u32,
        answer: Value,
        device_label: &str,
        source: crate::MessageSource,
    ) -> Result<CardAnswer, TurnCommandError> {
        let store = &self.core.turn_store;
        if answer.get("decision").and_then(Value::as_str) == Some("retry")
            && let Some(card) = store.get_decision_card(&card_id).await?
            && card.bot_id == bot_id
            && let Some(item) = card.payload.get("retryItemId").and_then(Value::as_str)
            && let Ok(item) = item.parse()
        {
            let now_ms = self.core.now_ms();
            store
                .want_again(&card.conversation_id, &item, now_ms)
                .await?;
        }
        Box::pin(self.settle_card(
            bot_id,
            card_id,
            expected_version,
            answer,
            device_label,
            source,
        ))
        .await
    }

    /// Settles a card without a word about how much its message is still wanted.
    pub(super) async fn settle_card(
        &self,
        bot_id: BotId,
        card_id: DecisionCardId,
        expected_version: u32,
        mut answer: Value,
        device_label: &str,
        source: crate::MessageSource,
    ) -> Result<CardAnswer, TurnCommandError> {
        let answered_by = if device_label.trim().is_empty() {
            "This computer".to_owned()
        } else {
            device_label.trim().to_owned()
        };
        let card = self
            .core
            .turn_store
            .get_decision_card(&card_id)
            .await?
            .filter(|card| card.bot_id == bot_id);
        if let Some(card) = card {
            if matches!(source, crate::MessageSource::ChatAccount { .. }) && !card.takes_typing() {
                return Ok(CardAnswer::Rejected {
                    reason: "trusted_device_required",
                    detail: Some(
                        if card.kind == "new_bot" {
                            "The Bot proposal is waiting for you in Sigo."
                        } else {
                            "Answer this decision on a trusted device."
                        }
                        .to_owned(),
                    ),
                    card: Some(card),
                });
            }
            if card.kind == "new_bot" {
                return self
                    .answer_new_bot(card, expected_version, answer, answered_by)
                    .await;
            }
            if card.kind == CONNECTOR_CARD_KIND {
                return self
                    .answer_connector_card(card, expected_version, &answer, answered_by)
                    .await;
            }
            if card.kind == "question"
                && let Some(fields) = answer.as_object_mut()
            {
                fields.insert("source".to_owned(), serde_json::json!(source));
            }
        }

        // Preflight: if this is an Error turn Retry, verify the Bot's model is Ready first.
        let is_turn_retry = answer.get("decision").and_then(Value::as_str) == Some("retry");
        if is_turn_retry
            && let Some(card) = self.core.turn_store.get_decision_card(&card_id).await?
            && card.bot_id == bot_id
            && card.kind == "error"
            && card.status == "pending"
            && ["retryItemId", "retryTurnId"]
                .iter()
                .any(|field| card.payload.get(*field).is_some())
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

        let now_ms = self.core.now_ms();
        let ts = &self.core.turn_store;

        let outcome = ts
            .answer_decision_card(
                &bot_id,
                &card_id,
                expected_version,
                &answer,
                &answered_by,
                now_ms,
                self.ports.local_tasks.as_ref().ok().cloned(),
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
                resume_parked,
                place_question,
                queued_answer,
            } => {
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

                if card.kind == "setting"
                    && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
                    && answer.get("decision").and_then(Value::as_str) == Some("later")
                    && let Some(routines) = self.ports.routines.as_ref()
                {
                    routines.reject_proposal_by_card_id(&card.id).await;
                }
                self.emit_bots_updated().await;

                if let Some(opened) = place_question {
                    self.emit_parked(
                        &bot_id,
                        opened.card_item.as_ref(),
                        &opened.card,
                        &opened.bot,
                    )
                    .await;
                    if let Ok(work) = &self.ports.local_tasks {
                        work.attempts.look_again();
                    }
                }

                if resume_parked {
                    self.go_on_later(&bot_id).await;
                } else if card.kind == "error"
                    && answer.get("decision").and_then(Value::as_str) == Some("retry")
                {
                    self.start_retry_turn_from_card(&bot, &card).await;
                } else if queued_answer.is_some() {
                    self.start_waiting(&bot_id).await;
                }

                Ok(CardAnswer::Answered {
                    bot: Box::new(bot),
                    card,
                    turn: queued_answer,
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

        if card.payload.get("proposal").is_some() {
            return Err(TurnCommandError::InvalidAnswer);
        }

        // A second device can still have the composer open after the first answer won.
        // Its answer must not fall through to the ordinary message path.
        if card.is_owner_question() && card.status != "pending" {
            return Err(TurnCommandError::InvalidAnswer);
        }

        // A reply quoted from an open card can settle it (decision 0141).
        if let Some(answer) = answer_of_reply(&card, text) {
            let user_item_and_bot = self
                .core
                .turn_store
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
                self.emit_conversation_updated(&bot_id, &user_item.conversation_id)
                    .await;

                if card.version == 0 {
                    return Err(TurnCommandError::InvalidAnswer);
                }
                let outcome = Box::pin(self.settle_decision(
                    bot_id,
                    card.id.clone(),
                    card.version,
                    answer,
                    device_label,
                    crate::MessageSource::TrustedDevice,
                ))
                .await?;
                if let CardAnswer::Answered { bot, .. } = outcome {
                    return Ok(CardReply {
                        bot: *bot,
                        user_item,
                    });
                }
                return Ok(CardReply { bot, user_item });
            }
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
        // A reply to a card of a Side or a Task conversation is a message in that conversation.
        let apart = ts
            .conversation_kind(&bot_id, &card.conversation_id)
            .await?
            .is_some_and(is_apart);
        let input = InsertUserTurnInput {
            opens: None,
            conversation_id: if apart {
                card.conversation_id.clone()
            } else {
                self.core
                    .bot_store
                    .get_bot(&bot_id)
                    .await?
                    .ok_or(TurnCommandError::BotNotFound)?
                    .owner_conversation_id
            },
            speaker: None,
            bot_id: bot_id.clone(),
            turn_id,
            operation_id: op_id,
            display_text: text.to_owned(),
            source: crate::MessageSource::TrustedDevice,
            quote: None,
            attachments: MessageAttachments::default(),
            staged_in: None,
            prompt_text: prompt,
            tainted: false,
            taint_source: None,
            reply_to_card_id: Some(card.id.clone()),
            reply_to_title: Some(title),
            reply: crate::turns::TurnReply::Always,
            unanswerable: super::store::Unanswerable::Wait(None),
            wanted_at: None,
            now_ms,
        };
        let _admission = self.admission(&input.conversation_id).lock_owned().await;
        let outcome = ts.insert_user_turn_and_message(input).await?.accepted()?;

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
            self.emit_conversation_updated(&bot_id, &outcome.user_item.conversation_id)
                .await;

            self.start_sent(&outcome).await;
        }

        Ok(CardReply {
            bot: outcome.bot,
            user_item: outcome.user_item,
        })
    }
}

/// The owner talks there, and it is not Main.
fn is_apart(kind: crate::ConversationKind) -> bool {
    kind.owner_talks() && kind != crate::ConversationKind::MAIN
}

/// The answer that a quoted reply gives to an open card, or `None` when it only sends the text.
fn answer_of_reply(card: &DecisionCardView, text: &str) -> Option<Value> {
    (card.status == "pending" && card.kind == "question")
        .then(|| serde_json::json!({ "kind": "text", "text": text }))
}

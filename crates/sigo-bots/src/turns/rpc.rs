use crate::tasks::answer_of_reply;
use sigo_types::id::{BotId, DecisionCardId, OperationId, TurnId};

use super::{
    AnswerCardOutcome, AnswerDecisionCardRequest, AnswerDecisionCardResponse, Arc,
    CompactBotContextRequest, CompactBotContextResponse, Duration, InsertUserTurnInput,
    IntoDomainError, MarkBotReadRequest, MarkBotReadResponse, ReplyDecisionCardRequest,
    ReplyDecisionCardResponse, SendBotMessageRequest, SendBotMessageResponse,
    StartCleanBotContextRequest, StartCleanBotContextResponse, StatusCode, StopBotTurnRequest,
    StopBotTurnResponse, Trailer, TurnEngine, Value, bot_item_to_json, bot_not_found,
    bot_summary_to_json, codes, internal_err, invalid_request, scrub_webhook_tokens, short_hex_12,
    truncate_preview, wrap_untrusted_content,
};

impl TurnEngine {
    pub async fn send_message(
        &self,
        req: SendBotMessageRequest,
    ) -> Result<SendBotMessageResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid SendBotMessageRequest."))?;
        let text = req.text.trim();
        let op_id: OperationId = req
            .operation_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid SendBotMessageRequest."))?;
        if text.is_empty() || text.chars().count() > 32_000 {
            return Err(invalid_request("Invalid SendBotMessageRequest."));
        }

        let untrusted_source = req.untrusted_source.trim();
        if untrusted_source.len() > 160 {
            return Err(invalid_request("untrustedSource exceeds 160 characters."));
        }

        let Some(bot) = self
            .core
            .bot_store
            .get_bot(&bot_id)
            .await
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        if bot.status == "paused" || bot.status == "quota_exhausted" {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::BOT_PAUSED,
                format!("Bot \"{}\" is paused.", bot.name),
            ));
        }

        // Idempotent replay before model-readiness check.
        if let Some(existing_turn) = self
            .core
            .turn_store
            .get_turn_by_operation_id(&op_id)
            .await
            .map_err(internal_err)?
            && existing_turn.bot_id == bot_id
            && let Some(item) = self
                .core
                .turn_store
                .find_user_item_for_turn(&bot_id, &existing_turn.id)
                .await
                .map_err(internal_err)?
        {
            let steered = serde_json::from_str::<Value>(&item.payload_json)
                .ok()
                .and_then(|v| v.get("steered").and_then(Value::as_bool))
                .unwrap_or(false);
            return Ok(SendBotMessageResponse {
                bot: Some(bot.into()),
                turn_id: existing_turn.id.into_inner(),
                user_item: Some(item.into()),
                steered,
            });
        }

        self.require_ready_model(&bot_id, &bot).await?;

        let now_ms = self.core.now_ms();
        let turn_id: TurnId = format!("turn_{}", short_hex_12())
            .parse()
            .map_err(internal_err)?;
        let (raw_prompt_text, tainted, taint_source) = if !untrusted_source.is_empty() {
            let wrapped = wrap_untrusted_content(text, Some(untrusted_source));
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
        let (display_text, _) = scrub_webhook_tokens(text);
        let (prompt_text, _) = scrub_webhook_tokens(&raw_prompt_text);

        let steered_turn_id = self.supervisor.steered_turn_id(&bot_id);

        let turn_store = &self.core.turn_store;
        let input = InsertUserTurnInput {
            bot_id: bot_id.clone(),
            turn_id: turn_id.clone(),
            operation_id: op_id.clone(),
            display_text,
            prompt_text,
            steered_turn_id: steered_turn_id.clone(),
            tainted,
            taint_source,
            reply_to_card_id: None,
            reply_to_title: None,
            now_ms,
        };
        let Some(outcome) = turn_store
            .insert_user_turn_and_message(input)
            .await
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };

        if outcome.replayed {
            return Ok(SendBotMessageResponse {
                bot: Some(outcome.bot.into()),
                turn_id: outcome.turn.id.into_inner(),
                user_item: Some(outcome.user_item.into()),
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

        Ok(SendBotMessageResponse {
            bot: Some(outcome.bot.into()),
            turn_id: outcome.turn.id.into_inner(),
            user_item: Some(outcome.user_item.into()),
            steered: outcome.steered,
        })
    }

    pub async fn stop_turn(&self, req: StopBotTurnRequest) -> Result<StopBotTurnResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid StopBotTurnRequest."))?;
        let turn_id: TurnId = req
            .turn_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid StopBotTurnRequest."))?;

        let active_wait = self.supervisor.cancel_matching(&bot_id, &turn_id).await;

        if let Some(done) = active_wait {
            let waited = tokio::time::timeout(Duration::from_secs(10), done.cancelled()).await;
            if waited.is_err() {
                return Ok(StopBotTurnResponse {
                    status: "failed".to_owned(),
                    reason: "still_working".to_owned(),
                });
            }
            let settled = self
                .core
                .turn_store
                .get_turn(&turn_id)
                .await
                .map_err(internal_err)?;
            return if settled.as_ref().is_some_and(|t| t.status == "aborted") {
                Ok(StopBotTurnResponse {
                    status: "stopped".to_owned(),
                    reason: String::new(),
                })
            } else {
                Ok(StopBotTurnResponse {
                    status: "failed".to_owned(),
                    reason: "finished".to_owned(),
                })
            };
        }

        // Check if the turn is durably parked waiting for a DecisionCard.
        if let Some(turn) = self
            .core
            .turn_store
            .get_turn(&turn_id)
            .await
            .map_err(internal_err)?
            && turn.bot_id == bot_id
            && turn.status == "parked_decision"
        {
            let now_ms = self.core.now_ms();
            let duration = (now_ms - turn.started_at).max(0);
            let ts = &self.core.turn_store;

            let settled = ts
                .settle_turn_aborted(&bot_id, &turn_id, "", &[], duration, now_ms)
                .await
                .map_err(internal_err)?;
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
            return Ok(StopBotTurnResponse {
                status: "stopped".to_owned(),
                reason: String::new(),
            });
        }

        Ok(StopBotTurnResponse {
            status: "noop".to_owned(),
            reason: String::new(),
        })
    }

    pub async fn mark_read(
        &self,
        req: &MarkBotReadRequest,
    ) -> Result<MarkBotReadResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;

        let Some(bot) = self
            .core
            .turn_store
            .mark_bot_read(&bot_id, req.read_seq, self.core.now_ms())
            .await
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        self.emit_bots_updated().await;
        Ok(MarkBotReadResponse {
            bot: Some(bot.into()),
        })
    }

    pub async fn answer_decision(
        &self,
        req: AnswerDecisionCardRequest,
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid AnswerDecisionCardRequest."))?;
        let card_id: DecisionCardId = req
            .card_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid AnswerDecisionCardRequest."))?;
        if req.expected_version == 0 {
            return Err(invalid_request("Invalid AnswerDecisionCardRequest."));
        }

        let answer: Value = serde_json::from_str(&req.answer_json)
            .map_err(|_| invalid_request("answer_json must be valid JSON."))?;

        // Preflight: if this is an Error turn Retry, verify the Bot's model is Ready first.
        let is_turn_retry = answer.get("decision").and_then(Value::as_str) == Some("retry");
        if is_turn_retry
            && let Some(card) = self
                .core
                .turn_store
                .get_decision_card(&card_id)
                .await
                .map_err(internal_err)?
            && card.bot_id == bot_id
            && card.kind == "error"
            && card.status == "pending"
            && card
                .payload
                .get("retryItemId")
                .and_then(Value::as_str)
                .is_some()
            && let Some(bot) = self
                .core
                .bot_store
                .get_bot(&bot_id)
                .await
                .map_err(internal_err)?
        {
            self.require_ready_model(&bot_id, &bot).await?;
        }

        // Preflight: if this is an automation SettingsCard Confirm, apply the routine proposal
        // before settling the card so version conflicts mark the card stale atomically.
        if answer.get("decision").and_then(Value::as_str) == Some("confirm")
            && let Some(routines) = self.ports.routines.as_ref()
            && let Some(card) = self
                .core
                .turn_store
                .get_decision_card(&card_id)
                .await
                .map_err(internal_err)?
            && card.bot_id == bot_id
            && card.kind == "setting"
            && card.status == "pending"
            && card.version == req.expected_version
            && card.payload.get("settingKind").and_then(Value::as_str) == Some("automation")
            && let Err(err) = routines.apply_proposal_by_card_id(&card_id).await
        {
            return self
                .reject_stale_card(&bot_id, &card_id, req.expected_version, err.to_string())
                .await;
        }

        // Preflight: approving a tool call only means something while its turn is parked on it.
        if answer.get("decision").and_then(Value::as_str) == Some("approve")
            && let Some(card) = self
                .core
                .turn_store
                .get_decision_card(&card_id)
                .await
                .map_err(internal_err)?
            && card.bot_id == bot_id
            && card.kind == "guardrail"
            && card.status == "pending"
            && card.version == req.expected_version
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
                .await
                .map_err(internal_err)?
                .is_none_or(|turn| turn.parked_card_id.as_ref() != Some(&card_id))
        {
            let reason = "The turn that asked for this has already ended, so nothing ran. Ask the Bot again.";
            return self
                .reject_stale_card(&bot_id, &card_id, req.expected_version, reason.to_owned())
                .await;
        }

        let answered_by = if req.device_label.trim().is_empty() {
            "This computer".to_owned()
        } else {
            req.device_label.trim().to_owned()
        };
        let now_ms = self.core.now_ms();
        let ts = &self.core.turn_store;

        let outcome = ts
            .answer_decision_card(
                &self.core.environment_id,
                &bot_id,
                &card_id,
                req.expected_version,
                &answer,
                &answered_by,
                now_ms,
            )
            .await
            .map_err(internal_err)?;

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
                let card_json = card
                    .as_ref()
                    .and_then(|c| serde_json::to_string(c).ok())
                    .unwrap_or_default();
                Ok(AnswerDecisionCardResponse {
                    ok: false,
                    reason: reason.to_owned(),
                    detail: detail.unwrap_or_default(),
                    card_json,
                    bot: None,
                    task_json: String::new(),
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

                let card_json = serde_json::to_string(&card).map_err(internal_err)?;
                let task_json = updated_task
                    .as_ref()
                    .and_then(|t| serde_json::to_string(t).ok())
                    .unwrap_or_default();
                Ok(AnswerDecisionCardResponse {
                    ok: true,
                    reason: String::new(),
                    detail: String::new(),
                    card_json,
                    bot: Some(bot.into()),
                    task_json,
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
    ) -> Result<AnswerDecisionCardResponse, Trailer> {
        let store = &self.core.turn_store;

        let now_ms = self.core.now_ms();
        let updated = store
            .mark_decision_card_stale(bot_id, card_id, expected_version, &stale_reason, now_ms)
            .await
            .map_err(internal_err)?;
        let mut card_json = String::new();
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
            card_json = serde_json::to_string(&stale_card).unwrap_or_default();
        }
        Ok(AnswerDecisionCardResponse {
            ok: false,
            reason: "stale".to_owned(),
            detail: stale_reason,
            card_json,
            bot: None,
            task_json: String::new(),
        })
    }

    pub async fn reply_decision(
        &self,
        req: ReplyDecisionCardRequest,
    ) -> Result<ReplyDecisionCardResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        let card_id: DecisionCardId = req
            .card_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        let text = req.text.trim();
        let op_id: OperationId = req
            .operation_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid ReplyDecisionCardRequest."))?;
        if text.is_empty() {
            return Err(invalid_request("Invalid ReplyDecisionCardRequest."));
        }

        let Some(card) = self
            .core
            .turn_store
            .get_decision_card(&card_id)
            .await
            .map_err(internal_err)?
        else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::DECISION_NOT_FOUND,
                "Decision card not found.",
            ));
        };
        if card.bot_id != bot_id {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::DECISION_NOT_FOUND,
                "Decision card not found.",
            ));
        }

        let now_ms = self.core.now_ms();

        // A reply quoted from an open card can settle it, and then `answer_to_run` routes it to the
        // live Run (decision 0141).
        if let Some(answer) = answer_of_reply(&card, text) {
            let has_terminal = self.ports.tasks.has_terminal_for_card(&card).await;
            let task_store = &self.core.task_store;

            let user_item_and_bot = task_store
                .append_decision_reply_item(&bot_id, &card, text, now_ms)
                .await
                .map_err(internal_err)?;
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

                let answer_resp = Box::pin(self.answer_decision(AnswerDecisionCardRequest {
                    bot_id: bot_id.to_string(),
                    card_id: card.id.to_string(),
                    expected_version: card.version,
                    answer_json: answer.to_string(),
                    device_label: req.device_label.clone(),
                }))
                .await?;
                if answer_resp.ok {
                    return Ok(ReplyDecisionCardResponse {
                        bot: answer_resp.bot,
                        user_item: Some(user_item.into()),
                        routed_to_terminal: has_terminal,
                    });
                }
                // Typing into an agent's dialog could approve what the card did not decline.
                let routed = card.kind == "question"
                    && self.ports.tasks.route_decision_reply(&card, text).await;
                return Ok(ReplyDecisionCardResponse {
                    bot: Some(bot.into()),
                    user_item: Some(user_item.into()),
                    routed_to_terminal: routed,
                });
            }
        }

        // Attempt to route quoted replies to the card's live coding terminal PTY first.
        if self.ports.tasks.route_decision_reply(&card, text).await {
            let task_store = &self.core.task_store;

            let Some((user_item, bot)) = task_store
                .append_decision_reply_item(&bot_id, &card, text, now_ms)
                .await
                .map_err(internal_err)?
            else {
                return Err(bot_not_found());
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
            return Ok(ReplyDecisionCardResponse {
                bot: Some(bot.into()),
                user_item: Some(user_item.into()),
                routed_to_terminal: true,
            });
        }

        let title = card
            .payload
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Decision")
            .to_owned();
        let turn_id: TurnId = format!("turn_{}", short_hex_12())
            .parse()
            .map_err(internal_err)?;
        let prompt = format!("[Reply to {title}]: {text}");
        let ts = &self.core.turn_store;
        let input = InsertUserTurnInput {
            bot_id: bot_id.clone(),
            turn_id,
            operation_id: op_id.clone(),
            display_text: text.to_owned(),
            prompt_text: prompt,
            steered_turn_id: None,
            tainted: false,
            taint_source: None,
            reply_to_card_id: Some(card.id.clone()),
            reply_to_title: Some(title),
            now_ms,
        };
        let Some(outcome) = ts
            .insert_user_turn_and_message(input)
            .await
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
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

        Ok(ReplyDecisionCardResponse {
            bot: Some(outcome.bot.into()),
            user_item: Some(outcome.user_item.into()),
            routed_to_terminal: false,
        })
    }

    /// Gives `bot_id` an empty model context: the next turn sees neither the earlier conversation
    /// nor its taint. The conversation the user reads, `SOUL.md` and `MEMORY.md` stay.
    pub async fn start_clean_context(
        &self,
        req: StartCleanBotContextRequest,
    ) -> Result<StartCleanBotContextResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;

        let store = &self.core.turn_store;
        let now_ms = self.core.now_ms();
        let checkpoint =
            store.start_clean_context(&bot_id, now_ms).await
                .map_err(internal_err)?
                .ok_or_else(bot_not_found)?
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::FailedPrecondition,
                        codes::BOT_TURN_ACTIVE,
                        "The Bot is still answering or waiting for a decision. Stop the turn or answer the card first.",
                    )
                })?;
        Ok(StartCleanBotContextResponse {
            compaction_epoch: checkpoint.compaction_epoch,
            compacted_through_seq: checkpoint.compacted_through_seq,
        })
    }

    /// Runs an atomic context compaction checkpoint for `bot_id`, preserving all
    /// `bot_conversation_items`, verbatim-verifying constraints, and latching `tainted`.
    pub async fn compact_context(
        &self,
        req: CompactBotContextRequest,
    ) -> Result<CompactBotContextResponse, Trailer> {
        let bot_id: BotId = req
            .bot_id
            .trim()
            .parse()
            .map_err(|_| invalid_request("Invalid botId."))?;

        if self
            .core
            .bot_store
            .get_bot(&bot_id)
            .await
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let _lease = self.core.activity.acquire_lease();
        let instructions = (!req.instructions.trim().is_empty()).then_some(req.instructions.trim());
        let mirror = self
            .run_compaction_checkpoint(&bot_id, None, instructions)
            .await
            .map_err(|err| Trailer::from(err.into_domain_error()))?;
        Ok(CompactBotContextResponse {
            compaction_epoch: mirror.compaction_epoch,
            compacted_through_seq: mirror.compacted_through_seq,
            tainted: mirror.tainted,
            constraint_count: u32::try_from(mirror.constraints.len()).unwrap_or(u32::MAX),
            summary: mirror.summary,
        })
    }
}

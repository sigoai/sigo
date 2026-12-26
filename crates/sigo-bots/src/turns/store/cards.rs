use super::{
    AnswerCardOutcome, FailedTurnTuple, ResumedParkedTurn, SettledTurnTuple, StoreError,
    ToolExecutionResult, TurnStore, Value, append_conversation_item_tx, append_turn_message_tx,
    apply_decision_answer_to_task_tx, compute_intent_hash, create_or_dedupe_card_tx,
    expire_stale_turn_error_cards_tx, format_worked_duration, map_turn_row, query_bot_by_id,
    query_card_by_id, query_tool_call, query_turn_by_id, recompute_needs_you_count_tx,
    short_hex_12, truncate_preview, validate_card_answer,
};
use rusqlite::{OptionalExtension, params};
use sigo_types::id::{BotId, DecisionCardId, EnvironmentId, TurnId};

impl TurnStore {
    /// Optimistic CAS settlement of a pending DecisionCard.
    /// If the card belongs to a `parked_decision` turn, atomically transitions the turn back to
    /// `running` (recording rejection immediately when declined).
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn answer_decision_card(
        &self,
        environment_id: &EnvironmentId,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        answer: &Value,
        answered_by: &str,
        now_ms: i64,
    ) -> Result<AnswerCardOutcome, StoreError> {
        let environment_id = environment_id.to_owned();
        let bot_id = bot_id.to_owned();
        let card_id = card_id.to_owned();
        let answer = answer.clone();
        let answered_by = answered_by.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(current) = query_card_by_id(&tx, &card_id)? else {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "not_found",
                        detail: None,
                        card: None,
                        bot: None,
                    });
                };
                if current.bot_id != bot_id {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "not_found",
                        detail: None,
                        card: None,
                        bot: None,
                    });
                }
                if current.status != "pending" {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "already_settled",
                        detail: None,
                        card: Some(current),
                        bot: query_bot_by_id(&tx, &bot_id)?,
                    });
                }
                if current.expires_at.is_some_and(|exp| now_ms >= exp) {
                    tx.execute(
                        "UPDATE bot_decision_cards
                     SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                     WHERE id = ?2 AND status = 'pending' AND version = ?3",
                        params![now_ms, card_id.as_str(), current.version],
                    )?;
                    recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                    let expired = query_card_by_id(&tx, &card_id)?;
                    let bot = query_bot_by_id(&tx, &bot_id)?;
                    tx.commit()?;
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "expired",
                        detail: None,
                        card: expired,
                        bot,
                    });
                }
                if current.version != expected_version {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "conflict",
                        detail: None,
                        card: Some(current),
                        bot: query_bot_by_id(&tx, &bot_id)?,
                    });
                }
                if let Err(err) = validate_card_answer(&current.kind, &current.payload, &answer) {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "invalid_answer",
                        detail: Some(err.to_string()),
                        card: Some(current),
                        bot: query_bot_by_id(&tx, &bot_id)?,
                    });
                }

                let answer_json = serde_json::to_string(&answer)
                    .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                let changed = tx.execute(
                    "UPDATE bot_decision_cards
                 SET status = 'answered', version = version + 1, answer_json = ?1,
                     answered_by = ?2, updated_at = ?3, settled_at = ?3
                 WHERE id = ?4 AND status = 'pending' AND version = ?5",
                    params![
                        answer_json,
                        answered_by,
                        now_ms,
                        card_id.as_str(),
                        expected_version
                    ],
                )?;
                if changed != 1 {
                    let latest = query_card_by_id(&tx, &card_id)?;
                    let reason = if latest.as_ref().is_some_and(|c| c.status == "pending") {
                        "conflict"
                    } else {
                        "already_settled"
                    };
                    return Ok(AnswerCardOutcome::Rejected {
                        reason,
                        detail: None,
                        card: latest,
                        bot: query_bot_by_id(&tx, &bot_id)?,
                    });
                }

                let settled = query_card_by_id(&tx, &card_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("settled card missing")))?;

                // Check if a parked turn is waiting on this DecisionCard.
                let parked_turn = tx
                    .query_row(
                        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                            started_at, finished_at, steering_count, parked_card_id,
                            parked_call_id, prompt_text, updated_at
                     FROM bot_turns
                     WHERE bot_id = ?1 AND status = 'parked_decision' AND parked_card_id = ?2
                     LIMIT 1",
                        params![bot_id.as_str(), card_id.as_str()],
                        map_turn_row,
                    )
                    .optional()?;

                let mut resumed_turn = None;
                if let Some(turn) = parked_turn {
                    let approved =
                        answer.get("decision").and_then(Value::as_str) == Some("approve");
                    let rejection_note = answer
                        .get("note")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned);
                    if let Some(ref call_id) = turn.parked_call_id
                        && let Some(tool_call) = query_tool_call(&tx, &bot_id, call_id)?
                    {
                        if approved {
                            // Unlock turn for exact single-call execution while preserving `turn.tainted`.
                            tx.execute(
                                "UPDATE bot_turns
                             SET status = 'running', parked_card_id = NULL, updated_at = ?1
                             WHERE id = ?2",
                                params![now_ms, turn.id.as_str()],
                            )?;
                        } else {
                            let suffix = rejection_note
                                .as_deref()
                                .map(|n| format!(" ({n})"))
                                .unwrap_or_default();
                            let declined_result = ToolExecutionResult {
                                text: format!(
                                    "{} was declined by the user{suffix}.",
                                    tool_call.tool_name
                                ),
                                is_error: true,
                                details: None,
                            };
                            let res_json = serde_json::to_string(&declined_result)
                                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                            tx.execute(
                                "UPDATE bot_tool_idempotency
                             SET status = 'committed', result_json = ?1, updated_at = ?2
                             WHERE bot_id = ?3 AND pi_tool_call_id = ?4",
                                params![res_json, now_ms, bot_id.as_str(), call_id.as_str()],
                            )?;
                            append_turn_message_tx(
                                &tx,
                                &bot_id,
                                &turn.id,
                                "toolResult",
                                Some(&tool_call.tool_name),
                                Some(call_id),
                                &declined_result.text,
                                turn.tainted,
                                now_ms,
                            )?;
                            tx.execute(
                                "UPDATE bot_turns
                             SET status = 'running', parked_card_id = NULL, parked_call_id = NULL,
                                 updated_at = ?1
                             WHERE id = ?2",
                                params![now_ms, turn.id.as_str()],
                            )?;
                        }
                        let refreshed_turn = query_turn_by_id(&tx, &turn.id)?.unwrap_or(turn);
                        resumed_turn = Some(ResumedParkedTurn {
                            turn: refreshed_turn,
                            tool_call,
                            approved,
                            rejection_note,
                        });
                    }
                }

                let updated_task =
                    apply_decision_answer_to_task_tx(&tx, &environment_id, &settled, now_ms)?;

                let mut change_feedback_item = None;
                if settled.kind == "delivery"
                    && answer.get("decision").and_then(Value::as_str) == Some("request_changes")
                    && let Some(note) = answer
                        .get("note")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                {
                    let turn_id = TurnId::try_from(format!("turn_{}", short_hex_12()))
                        .map_err(std::io::Error::other)?;
                    let title = settled
                        .payload
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("Delivery");
                    let mut feedback_payload = serde_json::json!({
                        "kind": "user_message",
                        "turnId": turn_id,
                        "text": note,
                        "replyToCardId": settled.id,
                        "replyToTitle": title,
                    });
                    if let Some(tnum) = settled.task_number
                        && let Some(obj) = feedback_payload.as_object_mut()
                    {
                        obj.insert("replyToTaskNumber".to_owned(), Value::from(tnum));
                    }
                    let preview = truncate_preview(note, 160);
                    let (item, _) = append_conversation_item_tx(
                        &tx,
                        &bot_id,
                        "user_message",
                        Some(&turn_id),
                        &feedback_payload,
                        now_ms,
                        Some(&preview),
                        true,
                    )?;
                    change_feedback_item = Some(item);
                }

                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
                tx.commit()?;
                Ok(AnswerCardOutcome::Answered {
                    card: settled,
                    bot,
                    resumed_turn: resumed_turn.map(Box::new),
                    updated_task: updated_task.map(Box::new),
                    change_feedback_item: change_feedback_item.map(Box::new),
                })
            })
            .await
    }

    /// Settles a turn as `done`, atomically appending optional `activity_summary` and
    /// `assistant_message` items and expiring stale prior turn `Error` cards.
    pub async fn settle_turn_done(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        reply_text: &str,
        activity_entries: &[Value],
        duration_ms: i64,
        finished_at: i64,
    ) -> Result<Option<SettledTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let reply_text = reply_text.trim().to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &bot_id)?.is_none() {
                    return Ok(None);
                }

                let mut appended = Vec::new();
                let activity_payload = serde_json::json!({
                    "kind": "activity_summary",
                    "turnId": turn_id,
                    "label": format_worked_duration(duration_ms),
                    "durationMs": duration_ms.max(0),
                    "entries": activity_entries,
                });
                let (act_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "activity_summary",
                    Some(&turn_id),
                    &activity_payload,
                    finished_at,
                    None,
                    false,
                )?;
                appended.push(act_item);

                if !reply_text.is_empty() {
                    let assistant_payload = serde_json::json!({
                        "kind": "assistant_message",
                        "turnId": turn_id,
                        "parts": [{ "id": "reply", "kind": "text", "text": reply_text }],
                        "durationMs": duration_ms.max(0),
                    });
                    let preview = truncate_preview(&reply_text, 160);
                    let (msg_item, _) = append_conversation_item_tx(
                        &tx,
                        &bot_id,
                        "assistant_message",
                        Some(&turn_id),
                        &assistant_payload,
                        finished_at,
                        Some(&preview),
                        false,
                    )?;
                    appended.push(msg_item);
                }

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'done', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                    params![finished_at, turn_id.as_str()],
                )?;

                // Expire stale pending turn Error cards from earlier turns.
                let expired_cards =
                    expire_stale_turn_error_cards_tx(&tx, &bot_id, &turn_id, finished_at)?;
                recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((appended, expired_cards, bot)))
            })
            .await
    }

    /// Settles a stopped turn as `aborted`, preserving any streamed partial reply and appending
    /// a `"Stopped"` system notice.
    pub async fn settle_turn_aborted(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        partial_text: &str,
        activity_entries: &[Value],
        duration_ms: i64,
        finished_at: i64,
    ) -> Result<Option<SettledTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let partial_text = partial_text.to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &bot_id)?.is_none() {
                    return Ok(None);
                }

                // If this turn was parked on a pending card, supersede that card.
                let mut superseded_cards = Vec::new();
                if let Some(turn) = query_turn_by_id(&tx, &turn_id)?
                    && let Some(card_id) = turn.parked_card_id
                    && let Some(card) = query_card_by_id(&tx, &card_id)?
                    && card.status == "pending"
                {
                    tx.execute(
                        "UPDATE bot_decision_cards
                     SET status = 'superseded', version = version + 1,
                         stale_reason = 'Turn stopped', updated_at = ?1, settled_at = ?1
                     WHERE id = ?2 AND status = 'pending'",
                        params![finished_at, card_id.as_str()],
                    )?;
                    if let Some(updated) = query_card_by_id(&tx, &card_id)? {
                        superseded_cards.push(updated);
                    }
                }

                let mut appended = Vec::new();
                let activity_payload = serde_json::json!({
                    "kind": "activity_summary",
                    "turnId": turn_id,
                    "label": format_worked_duration(duration_ms),
                    "durationMs": duration_ms.max(0),
                    "entries": activity_entries,
                });
                let (act_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "activity_summary",
                    Some(&turn_id),
                    &activity_payload,
                    finished_at,
                    None,
                    false,
                )?;
                appended.push(act_item);

                if !partial_text.is_empty() {
                    let assistant_payload = serde_json::json!({
                        "kind": "assistant_message",
                        "turnId": turn_id,
                        "parts": [{ "id": "reply", "kind": "text", "text": partial_text }],
                        "durationMs": duration_ms.max(0),
                    });
                    let preview = truncate_preview(&partial_text, 160);
                    let (msg_item, _) = append_conversation_item_tx(
                        &tx,
                        &bot_id,
                        "assistant_message",
                        Some(&turn_id),
                        &assistant_payload,
                        finished_at,
                        Some(&preview),
                        false,
                    )?;
                    appended.push(msg_item);
                }

                let notice_payload = serde_json::json!({
                    "kind": "system_notice",
                    "code": "stopped",
                    "text": "Stopped",
                });
                let (notice_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "system_notice",
                    None,
                    &notice_payload,
                    finished_at,
                    None,
                    false,
                )?;
                appended.push(notice_item);

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'aborted', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                    params![finished_at, turn_id.as_str()],
                )?;
                recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((appended, superseded_cards, bot)))
            })
            .await
    }

    /// Settles a turn as `failed`, appending its activity summary and optionally opening an
    /// `Error` DecisionCard (ADR-0057: errors never become assistant messages).
    pub async fn settle_turn_failed(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        activity_entries: &[Value],
        duration_ms: i64,
        error_card_payload: Option<Value>,
        finished_at: i64,
    ) -> Result<Option<FailedTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &bot_id)?.is_none() {
                    return Ok(None);
                }

                let mut appended = Vec::new();
                let activity_payload = serde_json::json!({
                    "kind": "activity_summary",
                    "turnId": turn_id,
                    "label": format_worked_duration(duration_ms),
                    "durationMs": duration_ms.max(0),
                    "entries": activity_entries,
                });
                let (act_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "activity_summary",
                    Some(&turn_id),
                    &activity_payload,
                    finished_at,
                    None,
                    false,
                )?;
                appended.push(act_item);

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'failed', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                    params![finished_at, turn_id.as_str()],
                )?;

                let mut opened_card = None;
                if let Some(payload) = error_card_payload {
                    let intent_hash = compute_intent_hash(&serde_json::json!({
                        "kind": "error",
                        "intentKey": format!("turn_failed:{turn_id}"),
                    }));
                    let (created, card) = create_or_dedupe_card_tx(
                        &tx,
                        &bot_id,
                        "error",
                        &intent_hash,
                        &payload,
                        None,
                        finished_at,
                    )?;
                    if created {
                        let card_item_payload = serde_json::json!({
                            "kind": "decision_card",
                            "cardId": card.id,
                        });
                        let (card_item, _) = append_conversation_item_tx(
                            &tx,
                            &bot_id,
                            "decision_card",
                            Some(&turn_id),
                            &card_item_payload,
                            finished_at,
                            None,
                            false,
                        )?;
                        appended.push(card_item);
                    }
                    opened_card = Some(card);
                }

                recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((appended, opened_card, bot)))
            })
            .await
    }
}

use super::machine::expire_card_tx;
use super::{
    AnswerCardOutcome, FailedTurnTuple, ResumedParkedTurn, SettledTurnTuple, StoreError,
    ToolExecutionResult, TurnStore, Value, append_conversation_item_tx, append_turn_message_tx,
    compute_intent_hash, create_or_dedupe_card_tx, expire_stale_turn_error_cards_tx,
    format_worked_duration, map_turn_row, query_bot_by_id, query_card_by_id, query_tool_call,
    query_turn_by_id, recompute_needs_you_count_tx, truncate_preview, validate_card_answer,
};
use rusqlite::{Connection, OptionalExtension, params};
use sigo_types::id::{BotId, ConversationId, DecisionCardId, TurnId};

/// The owner's words when `answer` settles a question the Bot itself asked about a Local Task.
fn answer_for_bot<'a>(card: &super::DecisionCardView, answer: &'a Value) -> Option<&'a str> {
    if card.kind != "question"
        || (card.payload.get("taskId").is_none()
            && card
                .payload
                .get("directoryQuestion")
                .and_then(Value::as_bool)
                != Some(true))
    {
        return None;
    }
    let text = answer.get("text").or_else(|| answer.get("label"))?;
    text.as_str()
}

/// Keep a settled Task answer recoverable even if the Runtime stops before scheduling it.
fn queue_answer_tx(
    tx: &Connection,
    card: &super::DecisionCardView,
    answer: &Value,
    now_ms: i64,
) -> Result<bool, StoreError> {
    let Some(text) = answer_for_bot(card, answer) else {
        return Ok(false);
    };
    let field = |name: &str| card.payload.get(name).and_then(Value::as_str);
    let prompt_text = format!(
        "[The owner's answer to your question \"{}\" about Task {}]\n{text}",
        field("title").unwrap_or("Question"),
        field("taskId").unwrap_or("(none)"),
    );
    let input = super::InsertQuietTurnInput {
        bot_id: card.bot_id.clone(),
        turn_id: super::new_turn_id()?,
        operation_id: format!("answer:{}", card.id)
            .parse()
            .map_err(std::io::Error::other)?,
        kind: super::WAKE_TURN_KIND.to_owned(),
        prompt_text,
        tainted: false,
        only_when_idle: false,
        now_ms,
    };
    super::turns::insert_quiet_turn_tx(tx, input, crate::turn_machine::TurnStatus::Queued)?;
    Ok(true)
}

/// Whether another turn waits for the card too, so that it has to stay open.
fn others_wait_for_card(
    conn: &Connection,
    bot_id: &BotId,
    turn_id: &TurnId,
    card_id: &DecisionCardId,
) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM bot_turns
            WHERE conversation_id = ?1 AND id != ?2 AND status = 'parked_decision' AND parked_card_id = ?3
         )",
        params![ConversationId::owner(bot_id).as_str(), turn_id.as_str(), card_id.as_str()],
        |row| row.get(0),
    )?)
}

impl TurnStore {
    /// Optimistic CAS settlement of a pending DecisionCard.
    /// If the card belongs to a `parked_decision` turn, atomically transitions the turn back to
    /// `running` (recording rejection immediately when declined).
    #[expect(
        clippy::too_many_arguments,
        reason = "the proposal's Task shares the card CAS transaction"
    )]
    pub async fn answer_decision_card(
        &self,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        answer: &Value,
        answered_by: &str,
        now_ms: i64,
        work: Option<crate::local_tasks::LocalTaskWork>,
    ) -> Result<AnswerCardOutcome, StoreError> {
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
                    expire_card_tx(&tx, &bot_id, &card_id, now_ms)?;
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

                if current.kind == "guardrail" && tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_bots WHERE id = ?1 AND status != 'active')
                      OR EXISTS (SELECT 1 FROM bot_turns WHERE conversation_id = ?1 AND status IN ('running', 'compacting'))",
                    [bot_id.as_str()], |row| row.get::<_, bool>(0),
                )? {
                    return Ok(AnswerCardOutcome::Rejected {
                        reason: "conflict",
                        detail: Some("Resume the Bot and wait for its current reply before answering this decision.".to_owned()),
                        card: Some(current),
                        bot: query_bot_by_id(&tx, &bot_id)?,
                    });
                }
                let mut answer = answer;
                let starts_task = current.payload.get("proposal").is_some()
                    && answer.get("optionKey").and_then(Value::as_str) == Some("start");
                if current.payload.get("proposal").is_some() {
                    answer = serde_json::json!({
                        "kind":"option",
                        "optionKey":if starts_task { "start" } else { "decline" },
                        "label":if starts_task { "Start" } else { "Don't start" },
                        "source":crate::MessageSource::TrustedDevice,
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

                let place_question = if starts_task {
                    let work = work.ok_or_else(|| StoreError::Io(std::io::Error::other("Local Tasks unavailable")))?;
                    Some(Box::new(super::outside::start_proposal(&tx, &settled, &work, now_ms)?))
                } else { None };

                // Check if a parked turn is waiting on this DecisionCard.
                let parked_turn = tx
                    .query_row(
                        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                            started_at, finished_at, steering_count, parked_card_id,
                            parked_call_id, prompt_text, updated_at, conversation_id
                     FROM bot_turns
                     WHERE conversation_id = ?1 AND status = 'parked_decision' AND parked_card_id = ?2
                     LIMIT 1",
                        params![ConversationId::owner(&bot_id).as_str(), card_id.as_str()],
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
                        && let Some(tool_call) = query_tool_call(&tx, &ConversationId::owner(&bot_id), call_id)?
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
                             WHERE conversation_id = ?3 AND pi_tool_call_id = ?4",
                                params![res_json, now_ms, ConversationId::owner(&bot_id).as_str(), call_id.as_str()],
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

                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
                let queued_answer = resumed_turn.is_none() && queue_answer_tx(&tx, &settled, &answer, now_ms)?;
                tx.commit()?;
                Ok(AnswerCardOutcome::Answered {
                    queued_answer,
                    card: settled,
                    bot,
                    resumed_turn: resumed_turn.map(Box::new),
                    place_question,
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
                let act_conversation = act_item.conversation_id.clone();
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
                let expired_cards = if act_conversation == ConversationId::owner(&bot_id) {
                    expire_stale_turn_error_cards_tx(&tx, &bot_id, &turn_id, finished_at)?
                } else {
                    Vec::new()
                };
                if act_conversation == ConversationId::owner(&bot_id) {
                    recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                }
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

                if !query_turn_by_id(&tx, &turn_id)?.is_some_and(|turn| {
                    turn.bot_id == bot_id
                        && matches!(
                            turn.status.as_str(),
                            "running" | "compacting" | "queued" | "parked_decision"
                        )
                }) {
                    return Ok(None);
                }
                // If this turn was parked on a pending card, supersede that card.
                let mut superseded_cards = Vec::new();
                if let Some(turn) = query_turn_by_id(&tx, &turn_id)?
                    && let Some(card_id) = turn.parked_card_id
                    && let Some(card) = query_card_by_id(&tx, &card_id)?
                    && card.status == "pending"
                    && !others_wait_for_card(&tx, &bot_id, &turn_id, &card_id)?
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
                let act_conversation = act_item.conversation_id.clone();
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
                    Some(&turn_id),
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
                if act_conversation == ConversationId::owner(&bot_id) {
                    recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                }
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
                let act_conversation = act_item.conversation_id.clone();
                appended.push(act_item);

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'failed', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                    params![finished_at, turn_id.as_str()],
                )?;

                let mut opened_card = None;
                if act_conversation == ConversationId::owner(&bot_id)
                    && let Some(payload) = error_card_payload
                {
                    let intent_hash = compute_intent_hash(&serde_json::json!({
                        "kind": "error",
                        "intentKey": format!("turn_failed:{turn_id}"),
                    }));
                    let (created, card) = create_or_dedupe_card_tx(
                        &tx,
                        &bot_id,
                        &ConversationId::owner(&bot_id),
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

                if act_conversation == ConversationId::owner(&bot_id) {
                    recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
                }
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
                tx.commit()?;
                Ok(Some((appended, opened_card, bot)))
            })
            .await
    }
}

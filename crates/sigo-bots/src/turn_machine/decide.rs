use serde_json::Value;

use super::apply::apply_effect;
use super::helpers::{
    effective_tainted, make_card, make_item, make_turn_message, next_item_seq, require_status,
    require_turn,
};
use super::types::{
    BotDurableState, CardStatus, DecisionCardState, ToolCallState, ToolCallStatus, ToolEffect,
    ToolExecutionResultState, TurnEffect, TurnError, TurnEvent, TurnState, TurnStatus,
};
use crate::approval_text::{ApprovalTextTooLong, FULL_TEXT_NOT_OPENED, approval_saw_full_text};
use crate::turns::taint::{
    CapabilityGateDecision, CapabilityGateRequest, canonical_json, compute_tool_args_hash,
    evaluate_capability_gate,
};

pub(super) fn decide(
    state: &BotDurableState,
    event: TurnEvent,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    match event {
        TurnEvent::SendMessage {
            turn_id,
            operation_id,
            display_text,
            prompt_text,
            tainted,
            taint_source,
        } => decide_send_message(
            state,
            &turn_id,
            &operation_id,
            &display_text,
            &prompt_text,
            tainted,
            taint_source,
            now,
        ),
        TurnEvent::SteerMessage {
            turn_id,
            operation_id,
            display_text,
            prompt_text,
            tainted,
            taint_source,
        } => decide_steer_message(
            state,
            &turn_id,
            &operation_id,
            &display_text,
            &prompt_text,
            tainted,
            taint_source,
            now,
        ),
        TurnEvent::ModelTextDelta { turn_id, text } => {
            let _ = text;
            let turn = require_turn(state, &turn_id, "ModelTextDelta")?;
            require_status(turn, &[TurnStatus::Running], "ModelTextDelta")?;
            Ok(Vec::new())
        }
        TurnEvent::ToolCall {
            turn_id,
            call_id,
            tool_name,
            effect,
            args,
            approved_for_call,
            expires_at,
        } => decide_tool_call(
            state,
            &turn_id,
            &call_id,
            &tool_name,
            effect,
            &args,
            approved_for_call,
            expires_at,
            now,
        ),
        TurnEvent::ToolCallCommitted {
            turn_id,
            call_id,
            tool_name,
            result,
            tainted_output,
        } => decide_tool_committed(
            state,
            &turn_id,
            &call_id,
            &tool_name,
            result,
            tainted_output,
            now,
        ),
        TurnEvent::AnswerDecision {
            card_id,
            expected_version,
            answer,
            answered_by,
        } => decide_answer_decision(
            state,
            &card_id,
            expected_version,
            &answer,
            &answered_by,
            now,
        ),
        TurnEvent::AdvanceClock => Ok(decide_advance_clock(state, now)),
        TurnEvent::CompactionRequired { turn_id } => {
            let turn = require_turn(state, &turn_id, "CompactionRequired")?;
            require_status(turn, &[TurnStatus::Running], "CompactionRequired")?;
            let mut updated = turn.clone();
            updated.status = TurnStatus::Compacting;
            updated.updated_at = now;
            Ok(vec![TurnEffect::SetTurnStatus { turn: updated }])
        }
        TurnEvent::CompactionCommit {
            turn_id,
            instructions,
            candidates,
        } => super::lifecycle::decide_compaction_commit(
            state,
            turn_id.as_deref(),
            instructions.as_deref(),
            &candidates,
            now,
        ),
        TurnEvent::StartCleanContext => super::lifecycle::decide_start_clean_context(state, now),
        TurnEvent::ModelCompleted {
            turn_id,
            reply_text,
        } => super::lifecycle::decide_model_completed(state, &turn_id, &reply_text, now),
        TurnEvent::StopTurn {
            turn_id,
            partial_text,
        } => super::lifecycle::decide_stop_turn(state, &turn_id, &partial_text, now),
        TurnEvent::ModelError {
            turn_id,
            failure_code,
            summary,
            retry_item_id,
        } => super::lifecycle::decide_model_error(
            state,
            &turn_id,
            &failure_code,
            &summary,
            retry_item_id.as_deref(),
            now,
        ),
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn decide_send_message(
    state: &BotDurableState,
    turn_id: &str,
    operation_id: &str,
    display_text: &str,
    prompt_text: &str,
    tainted: bool,
    taint_source: Option<String>,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    if !state.bot_active {
        return Err(TurnError::BotNotActive {
            bot_id: state.bot_id.clone(),
        });
    }
    if state
        .turns
        .iter()
        .any(|turn| turn.operation_id == operation_id)
    {
        return Ok(Vec::new());
    }
    let effective_tainted = tainted || state.context_tainted();
    let turn = TurnState {
        id: turn_id.to_owned(),
        bot_id: state.bot_id.clone(),
        operation_id: operation_id.to_owned(),
        kind: "user".to_owned(),
        status: TurnStatus::Running,
        tainted: effective_tainted,
        taint_source,
        started_at: now,
        finished_at: None,
        steering_count: 0,
        parked_card_id: None,
        parked_call_id: None,
        prompt_text: Some(prompt_text.to_owned()),
        updated_at: now,
    };
    let seq = next_item_seq(state);
    let payload = serde_json::json!({
        "kind": "user_message",
        "turnId": turn_id,
        "text": display_text,
    });
    let item = make_item(state, seq, "user_message", Some(turn_id), payload, now);
    let message = make_turn_message(
        state,
        turn_id,
        "user",
        None,
        None,
        prompt_text,
        effective_tainted,
        now,
    );
    Ok(vec![TurnEffect::InsertUserTurn {
        turn,
        item,
        turn_message: message,
        steered_turn_id: None,
        steered_tainted: false,
        steered_taint_source: None,
        steered_at: now,
    }])
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn decide_steer_message(
    state: &BotDurableState,
    turn_id: &str,
    operation_id: &str,
    display_text: &str,
    prompt_text: &str,
    tainted: bool,
    taint_source: Option<String>,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    if state
        .turns
        .iter()
        .any(|turn| turn.operation_id == operation_id)
    {
        return Ok(Vec::new());
    }
    let active = state
        .turns
        .iter()
        .filter(|turn| turn.status == TurnStatus::Running)
        .max_by(|a, b| {
            a.started_at
                .cmp(&b.started_at)
                .then_with(|| a.id.cmp(&b.id))
        })
        .ok_or_else(|| TurnError::NoActiveTurn {
            bot_id: state.bot_id.clone(),
        })?;
    let effective_tainted = tainted || state.context_tainted();
    let steered_taint_source = taint_source.clone();
    let turn = TurnState {
        id: turn_id.to_owned(),
        bot_id: state.bot_id.clone(),
        operation_id: operation_id.to_owned(),
        kind: "user".to_owned(),
        status: TurnStatus::Running,
        tainted: effective_tainted,
        taint_source,
        started_at: now,
        finished_at: None,
        steering_count: 0,
        parked_card_id: None,
        parked_call_id: None,
        prompt_text: Some(prompt_text.to_owned()),
        updated_at: now,
    };
    let seq = next_item_seq(state);
    let payload = serde_json::json!({
        "kind": "user_message",
        "turnId": turn_id,
        "text": display_text,
        "steered": true,
    });
    let item = make_item(state, seq, "user_message", Some(turn_id), payload, now);
    let message = make_turn_message(
        state,
        turn_id,
        "user",
        None,
        None,
        prompt_text,
        effective_tainted,
        now,
    );
    Ok(vec![TurnEffect::InsertUserTurn {
        turn,
        item,
        turn_message: message,
        steered_turn_id: Some(active.id.clone()),
        steered_tainted: effective_tainted,
        steered_taint_source,
        steered_at: now,
    }])
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn decide_tool_call(
    state: &BotDurableState,
    turn_id: &str,
    call_id: &str,
    tool_name: &str,
    effect: ToolEffect,
    args: &Value,
    approved_for_call: bool,
    expires_at: Option<i64>,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let args_json = canonical_json(args);
    let args_hash = compute_tool_args_hash(&state.bot_id, tool_name, args);

    // Spec section 4: idempotent lookup BEFORE dispatch (even for a turn interrupted by a crash).
    if let Some(existing) = state.tool_call(&state.bot_id, call_id) {
        return match existing.status {
            ToolCallStatus::Committed => Ok(vec![TurnEffect::ReplayToolResult {
                bot_id: state.bot_id.clone(),
                call_id: call_id.to_owned(),
                tool_name: existing.tool_name.clone(),
                result: existing.result.clone().unwrap_or(ToolExecutionResultState {
                    text: String::new(),
                    is_error: false,
                    details: None,
                }),
            }]),
            ToolCallStatus::Uncertain | ToolCallStatus::InFlight => {
                let result = ToolExecutionResultState {
                    text: format!(
                        "Tool '{}' outcome is unknown (outcome_unknown) because Runtime restarted mid-execution; it was not re-executed.",
                        existing.tool_name
                    ),
                    is_error: true,
                    details: Some(serde_json::json!({ "code": "outcome_unknown" })),
                };
                let mut updated = existing.clone();
                updated.status = ToolCallStatus::Uncertain;
                updated.result = Some(result.clone());
                updated.updated_at = now;
                let message = make_turn_message(
                    state,
                    &existing.turn_id,
                    "toolResult",
                    Some(&existing.tool_name),
                    Some(call_id),
                    &result.text,
                    false,
                    now,
                );
                Ok(vec![TurnEffect::RecordToolOutcomeUnknown {
                    tool_call: updated,
                    message,
                }])
            }
            ToolCallStatus::Parked => {
                if !approved_for_call {
                    return Ok(Vec::new());
                }
                let turn =
                    state
                        .turn(&existing.turn_id)
                        .ok_or_else(|| TurnError::TurnNotFound {
                            turn_id: existing.turn_id.clone(),
                        })?;
                if args_hash != existing.args_hash {
                    return Err(TurnError::ApprovalMismatch {
                        call_id: call_id.to_owned(),
                    });
                }
                let card_id = existing
                    .card_id
                    .as_deref()
                    .or(turn.parked_card_id.as_deref());
                let approved = card_id.and_then(|id| state.card(id)).is_some_and(|card| {
                    card.status == CardStatus::Answered
                        && card
                            .answer
                            .as_ref()
                            .and_then(|answer| answer.get("decision"))
                            .and_then(Value::as_str)
                            == Some("approve")
                });
                if !approved || turn.status != TurnStatus::Running {
                    return Err(TurnError::ApprovalMismatch {
                        call_id: call_id.to_owned(),
                    });
                }
                let tainted = effective_tainted(state, turn);
                let mut in_flight = existing.clone();
                in_flight.status = ToolCallStatus::InFlight;
                in_flight.tainted_at_call = tainted;
                in_flight.updated_at = now;
                Ok(vec![
                    TurnEffect::RecordToolInFlight {
                        tool_call: in_flight,
                    },
                    TurnEffect::ExecuteTool {
                        bot_id: state.bot_id.clone(),
                        turn_id: existing.turn_id.clone(),
                        call_id: call_id.to_owned(),
                        tool_name: existing.tool_name.clone(),
                        effect: existing.effect,
                        args: args.clone(),
                        args_json: existing.args_json.clone(),
                        args_hash: existing.args_hash.clone(),
                        tainted,
                    },
                ])
            }
        };
    }

    let turn = require_turn(state, turn_id, "ToolCall")?;
    require_status(turn, &[TurnStatus::Running], "ToolCall")?;
    if state
        .tool_calls
        .iter()
        .any(|call| call.turn_id == turn_id && call.status == ToolCallStatus::InFlight)
    {
        return Err(TurnError::ToolCallInFlight {
            turn_id: turn_id.to_owned(),
        });
    }
    let tainted = effective_tainted(state, turn);

    let decision = evaluate_capability_gate(&CapabilityGateRequest {
        bot_id: &state.bot_id,
        turn_id,
        call_id,
        tool_name,
        effect,
        args,
        tainted,
        approved_for_call: false,
    });

    match decision {
        CapabilityGateDecision::ParkForDecision {
            rule_id,
            rule_label,
            title,
            text,
            detail,
            signal_key,
            intent_hash,
        } => {
            let mut card_payload = serde_json::json!({
                "title": title,
                "ruleId": rule_id,
                "ruleLabel": rule_label,
                "detail": detail,
                "signalKey": signal_key,
                "toolName": tool_name,
            });
            text.map_err(|ApprovalTextTooLong| TurnError::ApprovalTextTooLong)?
                .add_to(&mut card_payload);
            let existing_card = state
                .cards
                .iter()
                .find(|card| {
                    card.bot_id == state.bot_id
                        && card.intent_hash == intent_hash
                        && card.status == CardStatus::Pending
                })
                .cloned();
            let (card, card_created) = match existing_card {
                Some(card) => (card, false),
                None => (
                    make_card(
                        state,
                        "guardrail",
                        &intent_hash,
                        card_payload,
                        expires_at,
                        now,
                    ),
                    true,
                ),
            };
            let card_item = if card_created {
                let seq = next_item_seq(state);
                let payload = serde_json::json!({
                    "kind": "decision_card",
                    "cardId": card.id,
                });
                Some(make_item(
                    state,
                    seq,
                    "decision_card",
                    Some(turn_id),
                    payload,
                    now,
                ))
            } else {
                None
            };
            let tool_call = ToolCallState {
                bot_id: state.bot_id.clone(),
                call_id: call_id.to_owned(),
                turn_id: turn_id.to_owned(),
                tool_name: tool_name.to_owned(),
                effect,
                args_json,
                args_hash,
                status: ToolCallStatus::Parked,
                result: None,
                task_id: None,
                signal_key: Some(signal_key),
                card_id: Some(card.id.clone()),
                tainted_at_call: tainted,
                updated_at: now,
            };
            let mut parked_turn = turn.clone();
            parked_turn.status = TurnStatus::ParkedDecision;
            parked_turn.parked_card_id = Some(card.id.clone());
            parked_turn.parked_call_id = Some(call_id.to_owned());
            parked_turn.updated_at = now;
            Ok(vec![TurnEffect::ParkTurn {
                card,
                card_created,
                card_item,
                tool_call,
                turn: parked_turn,
                now,
            }])
        }
        CapabilityGateDecision::Allow => {
            let tool_call = ToolCallState {
                bot_id: state.bot_id.clone(),
                call_id: call_id.to_owned(),
                turn_id: turn_id.to_owned(),
                tool_name: tool_name.to_owned(),
                effect,
                args_json: args_json.clone(),
                args_hash: args_hash.clone(),
                status: ToolCallStatus::InFlight,
                result: None,
                task_id: None,
                signal_key: None,
                card_id: None,
                tainted_at_call: tainted,
                updated_at: now,
            };
            Ok(vec![
                TurnEffect::RecordToolInFlight { tool_call },
                TurnEffect::ExecuteTool {
                    bot_id: state.bot_id.clone(),
                    turn_id: turn_id.to_owned(),
                    call_id: call_id.to_owned(),
                    tool_name: tool_name.to_owned(),
                    effect,
                    args: args.clone(),
                    args_json,
                    args_hash,
                    tainted,
                },
            ])
        }
    }
}

fn decide_tool_committed(
    state: &BotDurableState,
    turn_id: &str,
    call_id: &str,
    tool_name: &str,
    result: ToolExecutionResultState,
    tainted_output: bool,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let turn = require_turn(state, turn_id, "ToolCallCommitted")?;
    let existing =
        state
            .tool_call(&state.bot_id, call_id)
            .ok_or_else(|| TurnError::ToolCallNotInFlight {
                call_id: call_id.to_owned(),
                status: ToolCallStatus::Uncertain,
            })?;
    match existing.status {
        ToolCallStatus::Committed => {
            return Ok(vec![TurnEffect::ReplayToolResult {
                bot_id: state.bot_id.clone(),
                call_id: call_id.to_owned(),
                tool_name: existing.tool_name.clone(),
                result: existing.result.clone().unwrap_or(result),
            }]);
        }
        ToolCallStatus::InFlight => {}
        status => {
            return Err(TurnError::ToolCallNotInFlight {
                call_id: call_id.to_owned(),
                status,
            });
        }
    }
    let mut tool_call = existing.clone();
    tool_call.status = ToolCallStatus::Committed;
    tool_call.result = Some(result.clone());
    tool_call.updated_at = now;
    let mut updated_turn = turn.clone();
    if tainted_output {
        updated_turn.tainted = true;
        updated_turn.updated_at = now;
    }
    let message = make_turn_message(
        state,
        turn_id,
        "toolResult",
        Some(tool_name),
        Some(call_id),
        &result.text,
        tainted_output,
        now,
    );
    Ok(vec![TurnEffect::CommitToolResult {
        tool_call,
        turn: updated_turn,
        message,
        tainted_result: tainted_output,
        now,
    }])
}

fn decide_answer_decision(
    state: &BotDurableState,
    card_id: &str,
    expected_version: u32,
    answer: &Value,
    answered_by: &str,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let card = state
        .card(card_id)
        .ok_or_else(|| TurnError::DecisionNotFound {
            card_id: card_id.to_owned(),
        })?;
    if card.status != CardStatus::Pending {
        return Err(TurnError::DecisionAlreadySettled {
            card_id: card_id.to_owned(),
            status: card.status,
        });
    }
    if card.expires_at.is_some_and(|expires_at| now >= expires_at) {
        return Err(TurnError::DecisionExpired {
            card_id: card_id.to_owned(),
        });
    }
    if card.version != expected_version {
        return Err(TurnError::StaleDecisionVersion {
            card_id: card_id.to_owned(),
            expected: expected_version,
            actual: card.version,
        });
    }
    let decision = answer.get("decision").and_then(Value::as_str);
    if card.kind == "guardrail" && !matches!(decision, Some("approve" | "reject")) {
        return Err(TurnError::InvalidDecisionAnswer {
            card_id: card_id.to_owned(),
            detail: "Guardrail answer decision must be 'approve' or 'reject'.".to_owned(),
        });
    }
    let approved = decision == Some("approve");
    if card.kind == "guardrail" && approved && !approval_saw_full_text(&card.payload, answer) {
        return Err(TurnError::InvalidDecisionAnswer {
            card_id: card_id.to_owned(),
            detail: FULL_TEXT_NOT_OPENED.to_owned(),
        });
    }
    let mut updated_card = card.clone();
    updated_card.status = CardStatus::Answered;
    updated_card.version = card.version.saturating_add(1);
    updated_card.answer = Some(answer.clone());
    updated_card.answered_by = Some(answered_by.to_owned());
    updated_card.updated_at = now;
    updated_card.settled_at = Some(now);

    let parked_turn = state.turns.iter().find(|turn| {
        turn.bot_id == state.bot_id
            && turn.status == TurnStatus::ParkedDecision
            && turn.parked_card_id.as_deref() == Some(card_id)
    });
    let mut turn_update = None;
    let mut reject_tool_call = None;
    let mut tool_message = None;
    if let Some(turn) = parked_turn {
        let mut next_turn = turn.clone();
        next_turn.updated_at = now;
        if approved {
            next_turn.status = TurnStatus::Running;
            next_turn.parked_card_id = None;
        } else {
            next_turn.status = TurnStatus::Running;
            next_turn.parked_card_id = None;
            next_turn.parked_call_id = None;
            if let Some(call_id) = turn.parked_call_id.as_deref()
                && let Some(tool) = state.tool_call(&state.bot_id, call_id)
            {
                let note = answer
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|note| !note.is_empty())
                    .map(|note| format!(" ({note})"))
                    .unwrap_or_default();
                let declined = ToolExecutionResultState {
                    text: format!("{} was declined by the user{note}.", tool.tool_name),
                    is_error: true,
                    details: None,
                };
                let mut rejected = tool.clone();
                rejected.status = ToolCallStatus::Committed;
                rejected.result = Some(declined.clone());
                rejected.updated_at = now;
                reject_tool_call = Some(rejected);
                tool_message = Some(make_turn_message(
                    state,
                    &turn.id,
                    "toolResult",
                    Some(&tool.tool_name),
                    Some(call_id),
                    &declined.text,
                    turn.tainted,
                    now,
                ));
            }
        }
        turn_update = Some(next_turn);
    }
    Ok(vec![TurnEffect::AnswerDecisionCard {
        card: updated_card,
        parked_turn: turn_update,
        reject_tool_call,
        tool_message,
        now,
    }])
}

pub(crate) fn decide_expire_card_effect(
    state: &BotDurableState,
    card: &DecisionCardState,
    now: i64,
) -> TurnEffect {
    let mut expired_card = card.clone();
    expired_card.status = CardStatus::Expired;
    expired_card.version = card.version.saturating_add(1);
    expired_card.updated_at = now;
    expired_card.settled_at = Some(now);
    let parked_turn = state.turns.iter().find(|turn| {
        turn.bot_id == state.bot_id
            && turn.status == TurnStatus::ParkedDecision
            && turn.parked_card_id.as_deref() == Some(card.id.as_str())
    });
    let mut expired_tool_call = None;
    let mut turn_update = None;
    if let Some(turn) = parked_turn {
        if let Some(call_id) = turn.parked_call_id.as_deref()
            && let Some(tool) = state.tool_call(&state.bot_id, call_id)
        {
            let result = ToolExecutionResultState {
                text: "Tool approval expired without response.".to_owned(),
                is_error: true,
                details: None,
            };
            let mut expired = tool.clone();
            expired.status = ToolCallStatus::Committed;
            expired.result = Some(result);
            expired.updated_at = now;
            expired_tool_call = Some(expired);
        }
        let mut failed = turn.clone();
        failed.status = TurnStatus::Failed;
        failed.finished_at = Some(now);
        failed.parked_card_id = None;
        failed.parked_call_id = None;
        failed.updated_at = now;
        turn_update = Some(failed);
    }
    TurnEffect::ExpireDecisionCard {
        card: expired_card,
        parked_turn: turn_update,
        expired_tool_call,
        now,
    }
}

fn decide_advance_clock(state: &BotDurableState, now: i64) -> Vec<TurnEffect> {
    let mut expiring: Vec<&DecisionCardState> = state
        .cards
        .iter()
        .filter(|card| {
            card.status == CardStatus::Pending
                && card.expires_at.is_some_and(|expires_at| expires_at <= now)
        })
        .collect();
    expiring.sort_by(|a, b| {
        a.expires_at
            .cmp(&b.expires_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut local = state.clone();
    let mut effects = Vec::new();
    for card in expiring {
        let effect = decide_expire_card_effect(&local, card, now);
        apply_effect(&mut local, &effect);
        effects.push(effect);
    }
    effects
}

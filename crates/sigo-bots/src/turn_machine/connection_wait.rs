//! A turn that waits for the owner to connect a service (ADR-0110).
//!
//! One card asks for one connection, however many calls and turns need it. The computer sees when the
//! connection works, and every turn that waited goes on from its own call.

use std::sync::Arc;

use serde_json::Value;
use sigo_types::id::{DecisionCardId, ToolCallId, TurnId};

use super::helpers::{
    effective_tainted, make_card, make_item, make_turn_message, next_item_seq, require_status,
    require_turn,
};
use super::types::{
    BotDurableState, CardStatus, ConnectionWait, ConnectionWaitEnd, DecisionCardState,
    ToolCallState, ToolCallStatus, ToolEffect, ToolExecutionResultState, TurnEffect, TurnError,
    TurnState, TurnStatus, WokenTurn,
};
use crate::turns::taint::{canonical_json, compute_tool_args_hash};

/// The kind of a card that asks for a connection.
pub(crate) const CONNECTOR_CARD_KIND: &str = "connector";

fn payload_text<'a>(card: &'a DecisionCardState, key: &str) -> Option<&'a str> {
    card.payload.get(key)?.as_str()
}

fn decision(card: &DecisionCardState) -> Option<&str> {
    card.answer.as_ref()?.get("decision")?.as_str()
}

/// Whether the owner did what the card asks for, so that the calls that waited for it may run.
fn is_granted(card: &DecisionCardState) -> bool {
    card.kind == CONNECTOR_CARD_KIND
        && card.status == CardStatus::Answered
        && decision(card) == Some("done")
}

/// Whether the call waited for a connection that the owner made. What it may do is still decided when
/// it runs.
pub(super) fn was_connected(state: &BotDurableState, call: &ToolCallState) -> bool {
    let card = call.card_id.as_ref().and_then(|id| state.card(id));
    card.is_some_and(is_granted)
}

fn turns_waiting_for<'a>(
    state: &'a BotDurableState,
    card_id: &'a DecisionCardId,
) -> impl Iterator<Item = &'a TurnState> {
    state.turns.iter().filter(move |turn| {
        turn.progress.status == TurnStatus::ParkedDecision
            && turn.progress.parked_card_id.as_ref() == Some(card_id)
    })
}

/// Whether a turn other than `turn_id` waits for the card, so that it has to stay open.
pub(super) fn others_wait(
    state: &BotDurableState,
    turn_id: &TurnId,
    card_id: &DecisionCardId,
) -> bool {
    turns_waiting_for(state, card_id).any(|turn| turn.progress.id != *turn_id)
}

impl BotDurableState {
    /// The rule of the card with which the owner approved exactly this call, or `None` without an
    /// approval. It outlives a wait for a connection. A call that asked twice has the later one.
    pub(crate) fn approved_rule(&self, turn_id: &TurnId, call_id: &ToolCallId) -> Option<&str> {
        let signal_key = format!("gate:{turn_id}:{call_id}");
        let call = self.tool_call(&self.bot_id, call_id);
        let latest = call.and_then(|call| call.card_id.as_ref());
        let approved = self.cards.iter().filter(|card| {
            card.kind == "guardrail"
                && card.status == CardStatus::Answered
                && decision(card) == Some("approve")
                && payload_text(card, "signalKey") == Some(&signal_key)
        });
        let card = approved.max_by_key(|card| (latest == Some(&card.id), card.created_at))?;
        Some(payload_text(card, "ruleId").unwrap_or_default())
    }

    /// Whether `turn_id` waited for this connection before and the owner did not want it.
    fn was_turned_down(&self, turn_id: &TurnId, intent_hash: &str) -> bool {
        self.tool_calls
            .iter()
            .filter(|call| call.turn_id == *turn_id)
            .filter_map(|call| self.card(call.card_id.as_ref()?))
            .any(|card| {
                card.kind == CONNECTOR_CARD_KIND
                    && card.intent_hash == intent_hash
                    && card.status != CardStatus::Pending
                    && !is_granted(card)
            })
    }
}

/// Parks a turn on the card for a connection, or tells the model that the owner said no before.
pub(super) fn decide_wait_for_connection(
    state: &BotDurableState,
    wait: ConnectionWait,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let turn = require_turn(state, &wait.turn_id, "WaitForConnection")?;
    require_status(turn, &[TurnStatus::Running], "WaitForConnection")?;
    let recorded = state.tool_call(&state.bot_id, &wait.call_id);
    if let Some(call) = recorded
        && call.status != ToolCallStatus::InFlight
    {
        return Err(TurnError::ToolCallNotInFlight {
            call_id: wait.call_id,
            status: call.status,
        });
    }
    let tainted_at_call = recorded.map_or_else(
        || effective_tainted(state, turn),
        |call| call.tainted_at_call,
    );
    let mut tool_call = ToolCallState {
        bot_id: state.bot_id.clone(),
        call_id: wait.call_id,
        turn_id: wait.turn_id,
        args_json: canonical_json(&wait.args),
        args_hash: compute_tool_args_hash(&state.bot_id, &wait.tool_name, &wait.args),
        tool_name: wait.tool_name,
        effect: wait.effect,
        status: ToolCallStatus::Parked,
        result: None,
        task_id: None,
        signal_key: None,
        card_id: None,
        tainted_at_call,
        updated_at: now,
    };

    if state.was_turned_down(&tool_call.turn_id, &wait.intent_hash) {
        let text = format!(
            "The owner was asked for {} in this turn and does not want it now. Go on without it, do not ask again, and say what you could not do.",
            service_of(&wait.card_payload)
        );
        let result = ToolExecutionResultState {
            text,
            is_error: true,
            details: None,
        };
        let message = make_turn_message(
            state,
            &tool_call.turn_id,
            "toolResult",
            Some(&tool_call.tool_name),
            Some(&tool_call.call_id),
            &result.text,
            false,
            now,
        );
        tool_call.status = ToolCallStatus::Committed;
        tool_call.result = Some(result);
        return Ok(vec![TurnEffect::CommitToolResult {
            tool_call,
            taint_source: None,
            message,
            tainted_result: false,
            now,
        }]);
    }

    let open = state
        .cards
        .iter()
        .find(|card| card.intent_hash == wait.intent_hash && card.status == CardStatus::Pending)
        .cloned();
    let card_created = open.is_none();
    let card = open.unwrap_or_else(|| {
        make_card(
            state,
            CONNECTOR_CARD_KIND,
            &wait.intent_hash,
            wait.card_payload,
            None,
            now,
        )
    });
    let card_item = card_created.then(|| {
        make_item(
            state,
            next_item_seq(state),
            "decision_card",
            Some(&tool_call.turn_id),
            serde_json::json!({ "kind": "decision_card", "cardId": card.id }),
            now,
        )
    });
    tool_call.card_id = Some(card.id.clone());
    let mut progress = turn.progress.advance(TurnStatus::ParkedDecision, now);
    progress.parked_card_id = Some(card.id.clone());
    progress.parked_call_id = Some(tool_call.call_id.clone());
    Ok(vec![TurnEffect::ParkTurn {
        card,
        card_created,
        card_item,
        tool_call,
        turn: TurnState {
            origin: Arc::clone(&turn.origin),
            progress,
        },
        now,
    }])
}

/// Settles the card and lets every turn that waited for it go on: a call to the service runs from the
/// start, and every other one gets its result here.
pub(super) fn decide_end_connection_wait(
    state: &BotDurableState,
    card_id: &DecisionCardId,
    expected_version: u32,
    end: ConnectionWaitEnd,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let card = state
        .card(card_id)
        .filter(|card| card.kind == CONNECTOR_CARD_KIND)
        .ok_or_else(|| TurnError::DecisionNotFound {
            card_id: card_id.clone(),
        })?;
    if card.status != CardStatus::Pending {
        return Err(TurnError::DecisionAlreadySettled {
            card_id: card_id.clone(),
            status: card.status,
        });
    }
    if card.version != expected_version {
        return Err(TurnError::StaleDecisionVersion {
            card_id: card_id.clone(),
            expected: expected_version,
            actual: card.version,
        });
    }
    let service = service_of(&card.payload);
    let granted = end == ConnectionWaitEnd::Granted;
    let mut settled = DecisionCardState {
        status: CardStatus::Answered,
        version: card.version.saturating_add(1),
        updated_at: now,
        settled_at: Some(now),
        ..card.clone()
    };
    let text = match end {
        ConnectionWaitEnd::Granted => {
            settled.answer = Some(serde_json::json!({ "decision": "done" }));
            format!(
                "The owner connected {service}, and this Bot may use it now. Find its tools with connectors_search_tools."
            )
        }
        ConnectionWaitEnd::NotNow { answered_by } => {
            settled.answer = Some(serde_json::json!({ "decision": "not_now" }));
            settled.answered_by = Some(answered_by);
            format!(
                "The owner does not want to connect {service} now. Go on without it, do not ask again, and say what you could not do."
            )
        }
        ConnectionWaitEnd::Withdrawn { reason } => {
            settled.status = CardStatus::Superseded;
            settled.stale_reason = Some(reason.clone());
            format!("{reason} Go on without it, and say what you could not do.")
        }
    };

    let mut woken = Vec::new();
    for turn in turns_waiting_for(state, card_id) {
        let mut progress = turn.progress.advance(TurnStatus::Running, now);
        progress.parked_card_id = None;
        let call = turn
            .progress
            .parked_call_id
            .as_ref()
            .and_then(|id| state.tool_call(&state.bot_id, id));
        // Only a call to the service itself is recorded as the strongest effect.
        let runs_now = granted && call.is_some_and(|call| call.effect == ToolEffect::ExternalSend);
        let mut answered = None;
        if !runs_now {
            progress.parked_call_id = None;
            answered = call.map(|call| {
                let message = make_turn_message(
                    state,
                    &turn.progress.id,
                    "toolResult",
                    Some(&call.tool_name),
                    Some(&call.call_id),
                    &text,
                    false,
                    now,
                );
                let call = ToolCallState {
                    status: ToolCallStatus::Committed,
                    result: Some(ToolExecutionResultState {
                        text: text.clone(),
                        is_error: !granted,
                        details: None,
                    }),
                    updated_at: now,
                    ..call.clone()
                };
                (call, message)
            });
        }
        woken.push(WokenTurn {
            turn: progress,
            answered,
        });
    }
    Ok(vec![TurnEffect::EndConnectionWait {
        card: settled,
        woken,
        now,
    }])
}

fn service_of(payload: &Value) -> &str {
    payload
        .get("service")
        .and_then(Value::as_str)
        .unwrap_or("the service")
}

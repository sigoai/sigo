use serde_json::Value;

use super::apply::apply_effect;
use super::decide::decide_expire_card_effect;
use super::helpers::{make_card, make_item, next_item_seq};
use super::types::{
    BotDurableState, CardStatus, ToolCallState, ToolCallStatus, TurnEffect, TurnStatus,
};
use crate::turns::store::{JUDGE_TURN_KIND, WAKE_TURN_KIND, runs_again};
use crate::turns::taint::compute_intent_hash;
use sigo_types::time::UnixMs;

pub fn reconcile_on_startup(mut state: BotDurableState, now: UnixMs) -> Vec<TurnEffect> {
    let now_ms = now.0;
    let mut effects = Vec::new();

    // Step 1: expire overdue pending Decision cards and settle their parked turns.
    let mut overdue_ids: Vec<String> = state
        .cards
        .iter()
        .filter(|card| {
            card.status == CardStatus::Pending
                && card
                    .expires_at
                    .is_some_and(|expires_at| expires_at <= now_ms)
        })
        .map(|card| card.id.clone())
        .collect();
    overdue_ids.sort();
    for card_id in overdue_ids {
        let Some(card) = state.card(&card_id).cloned() else {
            continue;
        };
        let effect = decide_expire_card_effect(&state, &card, now_ms);
        apply_effect(&mut state, &effect);
        effects.push(effect);
    }

    // Step 2: interrupt every active turn and fail closed on in_flight tool calls.
    let mut active_ids: Vec<String> = state
        .turns
        .iter()
        .filter(|turn| matches!(turn.status, TurnStatus::Running | TurnStatus::Compacting))
        .map(|turn| turn.id.clone())
        .collect();
    active_ids.sort_by(|a, b| {
        let key_a = state
            .turn(a)
            .map_or((0, String::new()), |t| (t.started_at, t.id.clone()));
        let key_b = state
            .turn(b)
            .map_or((0, String::new()), |t| (t.started_at, t.id.clone()));
        key_a.cmp(&key_b)
    });
    for turn_id in active_ids {
        let Some(turn) = state.turn(&turn_id).cloned() else {
            continue;
        };
        let mut in_flight: Vec<&ToolCallState> = state
            .tool_calls
            .iter()
            .filter(|call| {
                call.bot_id == turn.bot_id
                    && call.turn_id == turn.id
                    && call.status == ToolCallStatus::InFlight
            })
            .collect();
        in_flight.sort_by(|a, b| {
            a.updated_at
                .cmp(&b.updated_at)
                .then_with(|| a.call_id.cmp(&b.call_id))
        });
        let mut uncertain_tool_calls = Vec::new();
        let mut uncertain_names: Vec<String> = Vec::new();
        for call in in_flight {
            let mut updated = call.clone();
            updated.status = ToolCallStatus::Uncertain;
            updated.updated_at = now_ms;
            if !uncertain_names.contains(&updated.tool_name) {
                uncertain_names.push(updated.tool_name.clone());
            }
            uncertain_tool_calls.push(updated);
        }
        let mut interrupted = turn.clone();
        interrupted.status = TurnStatus::Interrupted;
        interrupted.finished_at = Some(now_ms);
        interrupted.updated_at = now_ms;

        // The Request goes to the owner, and the wake-up gets another turn.
        if turn.kind == JUDGE_TURN_KIND || runs_again(&turn.operation_id) {
            let effect = TurnEffect::InterruptTurn {
                turn: interrupted,
                uncertain_tool_calls,
                error_card: None,
                card_created: false,
                card_item: None,
                now: now_ms,
            };
            apply_effect(&mut state, &effect);
            effects.push(effect);
            continue;
        }

        let user_item = state
            .items
            .iter()
            .filter(|item| {
                item.turn_id.as_deref() == Some(turn.id.as_str()) && item.kind == "user_message"
            })
            .min_by_key(|item| item.seq)
            .cloned();
        let uncertain_notice = if uncertain_names.is_empty() {
            String::new()
        } else {
            format!(
                " An external action ({}) was interrupted before its result was confirmed and was not retried automatically; check whether it completed before retrying.",
                uncertain_names.join(", ")
            )
        };
        let mut payload = serde_json::json!({
            "title": "Your message was interrupted",
            "summary": format!(
                "Sigo restarted on {} while {} was answering, so this message was not finished.{uncertain_notice}",
                state.computer_name, state.bot_name
            ),
            "meta": "Not answered",
            "tried": [],
            "cause": "interrupted",
            "turnId": turn.id,
            "failureCode": "interrupted",
        });
        if turn.kind == WAKE_TURN_KIND
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("retryTurnId".to_owned(), Value::String(turn.id.clone()));
            obj.insert("title".to_owned(), "Work on a Task was interrupted".into());
            obj.insert(
                "summary".to_owned(),
                format!(
                    "Sigo restarted on {} while {} was following up on a Task.{uncertain_notice}",
                    state.computer_name, state.bot_name
                )
                .into(),
            );
            obj.insert("meta".to_owned(), "Not finished".into());
        }
        if let Some(item) = user_item.as_ref()
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("retryItemId".to_owned(), Value::String(item.id.clone()));
            let quote: String = item
                .payload
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .chars()
                .take(4000)
                .collect();
            obj.insert("quote".to_owned(), Value::String(quote));
        }
        let intent_hash = compute_intent_hash(&serde_json::json!({
            "kind": "error",
            "intentKey": format!("turn_interrupted:{}", turn.id),
        }));
        let existing = state
            .cards
            .iter()
            .find(|card| {
                card.bot_id == turn.bot_id
                    && card.intent_hash == intent_hash
                    && card.status == CardStatus::Pending
            })
            .cloned();
        let (error_card, card_created) = match existing {
            Some(card) => (Some(card), false),
            None => (
                Some(make_card(
                    &state,
                    "error",
                    &intent_hash,
                    payload,
                    None,
                    now_ms,
                )),
                true,
            ),
        };
        let card_item = if card_created {
            let seq = next_item_seq(&state);
            let card_id = error_card
                .as_ref()
                .map(|card| card.id.clone())
                .unwrap_or_default();
            let item_payload = serde_json::json!({
                "kind": "decision_card",
                "cardId": card_id,
            });
            Some(make_item(
                &state,
                seq,
                "decision_card",
                Some(&turn.id),
                item_payload,
                now_ms,
            ))
        } else {
            None
        };
        let effect = TurnEffect::InterruptTurn {
            turn: interrupted,
            uncertain_tool_calls,
            error_card,
            card_created,
            card_item,
            now: now_ms,
        };
        apply_effect(&mut state, &effect);
        effects.push(effect);
    }

    // Step 3: non-expired parked turns stay parked with identical cards; recompute counts.
    if state
        .turns
        .iter()
        .any(|turn| turn.status == TurnStatus::ParkedDecision)
    {
        let effect = TurnEffect::RecomputeNeedsYou {
            bot_id: state.bot_id.clone(),
            now: now_ms,
        };
        apply_effect(&mut state, &effect);
        effects.push(effect);
    }
    effects
}

use serde_json::Value;
use sigo_types::id::DecisionCardId;

use super::apply::apply_effect;
use super::decide::decide_expire_card_effect;
use super::helpers::{make_card, make_item, next_item_seq};
use super::types::{
    BotDurableState, CardStatus, ToolCallState, ToolCallStatus, TurnEffect, TurnStatus,
};
use crate::turns::store::{JUDGE_TURN_KIND, WAKE_TURN_KIND, runs_again};
use crate::turns::taint::compute_intent_hash;
use sigo_types::time::UnixMs;

impl BotDurableState {
    /// A committed tool call, decision, or model output makes replay ambiguous. A turn that was cut
    /// off before its first model step has done nothing yet, so it can go on too.
    pub(crate) fn can_retry_model(&self, id: &sigo_types::id::TurnId) -> bool {
        self.turn(id).is_some_and(|turn| {
            turn.progress.status == TurnStatus::Running
                && turn.origin.kind == "user"
                && turn.progress.model_retry != Some(false)
                && self.items.iter().any(|item| {
                    item.turn_id.as_ref() == Some(id)
                        && item.kind == "user_message"
                        && item.payload.pointer("/source/kind").and_then(Value::as_str)
                            == Some("chat_account")
                })
                && !self.tool_calls.iter().any(|call| &call.turn_id == id)
                && !self.items.iter().any(|item| {
                    // Text that was cut off did nothing. It stays, and the turn answers again.
                    item.turn_id.as_ref() == Some(id)
                        && !matches!(item.kind.as_str(), "user_message" | "assistant_message")
                })
                && self
                    .turn_messages
                    .iter()
                    .all(|message| &message.turn_id != id || message.role == "user")
        })
    }
}

pub fn reconcile_on_startup(mut state: BotDurableState, now: UnixMs) -> Vec<TurnEffect> {
    let now_ms = now.0;
    let mut effects = Vec::new();

    // Step 1: expire overdue pending Decision cards and settle their parked turns.
    let mut overdue_ids: Vec<DecisionCardId> = state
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
    let mut active_ids: Vec<_> = state
        .turns
        .iter()
        .filter(|turn| {
            matches!(
                turn.progress.status,
                TurnStatus::Running | TurnStatus::Compacting
            )
        })
        .map(|turn| (turn.origin.started_at, turn.progress.id.clone()))
        .collect();
    active_ids.sort_unstable();
    for (_, turn_id) in active_ids {
        let Some(turn) = state.turn(&turn_id) else {
            continue;
        };
        let mut in_flight: Vec<&ToolCallState> = state
            .tool_calls
            .iter()
            .filter(|call| {
                call.bot_id == turn.progress.bot_id
                    && call.turn_id == turn.progress.id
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
        // Outside turns can only read or propose. Replay the same turn with its committed
        // results and proposals intact. An in-flight call remains uncertain across the restart.
        let outside = state.conversation_kind.is_outside();
        let retry = !outside && state.can_retry_model(&turn_id);
        let routine = turn.origin.kind == "routine";
        let status = if routine && turn.progress.routine_interruptions >= 2 {
            TurnStatus::Failed
        } else if outside || retry || routine {
            TurnStatus::Queued
        } else {
            TurnStatus::Interrupted
        };
        let mut interrupted = turn.progress.advance(status, now_ms);
        if routine {
            interrupted.routine_interruptions += 1;
        }
        if retry {
            interrupted.model_retry = Some(false);
        }

        // The Request goes to the owner, and the wake-up gets another turn.
        if outside
            || routine
            || retry
            || turn.origin.kind == JUDGE_TURN_KIND
            || runs_again(&turn.origin.operation_id)
        {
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

        // What the owner said while it worked can have joined it.
        let mut said: Vec<_> = state
            .items
            .iter()
            .filter(|item| {
                item.turn_id.as_ref() == Some(&turn.progress.id) && item.kind == "user_message"
            })
            .collect();
        said.sort_by_key(|item| item.seq);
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
            "turnId": turn.progress.id,
            "failureCode": "interrupted",
        });
        if turn.origin.kind == WAKE_TURN_KIND
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(
                "retryTurnId".to_owned(),
                Value::String(turn.progress.id.to_string()),
            );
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
        if let Some(item) = said.first()
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("retryItemId".to_owned(), Value::String(item.id.to_string()));
            let words: Vec<_> = said
                .iter()
                .filter_map(|item| item.payload.get("text").and_then(Value::as_str))
                .collect();
            let quote: String = words.join("\n\n").chars().take(4000).collect();
            obj.insert("quote".to_owned(), Value::String(quote));
        }
        let intent_hash = compute_intent_hash(&serde_json::json!({
            "kind": "error",
            "intentKey": format!("turn_interrupted:{}", turn.progress.id),
        }));
        let existing = state
            .cards
            .iter()
            .find(|card| {
                card.bot_id == turn.progress.bot_id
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
        let card_item = if card_created && let Some(card) = error_card.as_ref() {
            let seq = next_item_seq(&state);
            let card_id = &card.id;
            let item_payload = serde_json::json!({
                "kind": "decision_card",
                "cardId": card_id,
            });
            Some(make_item(
                &state,
                seq,
                "decision_card",
                Some(&turn.progress.id),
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

    // Step 3: pending and settled waits stay parked with identical cards; recompute counts.
    if state
        .turns
        .iter()
        .any(|turn| turn.progress.status == TurnStatus::ParkedDecision)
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

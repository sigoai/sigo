use super::helpers::{recompute_counts, update_turn, upsert_card, upsert_tool_call, upsert_turn};
use super::types::{BotDurableState, TurnEffect, WokenTurn};

pub fn apply_effect(state: &mut BotDurableState, effect: &TurnEffect) {
    match effect {
        TurnEffect::InsertUserTurn {
            turn,
            item,
            turn_message,
            steered_turn_id,
            steered_tainted,
            steered_taint_source,
            steered_at,
        } => {
            upsert_turn(state, turn);
            state.items.push(item.clone());
            state.turn_messages.push(turn_message.clone());
            if let Some(active_id) = steered_turn_id
                && let Some(active) = state.turns.iter_mut().find(|t| &t.progress.id == active_id)
            {
                active.progress.steering_count = active.progress.steering_count.saturating_add(1);
                if *steered_tainted {
                    active.progress.tainted = true;
                    if active.progress.taint_source.is_none() {
                        active
                            .progress
                            .taint_source
                            .clone_from(steered_taint_source);
                    }
                }
                active.progress.updated_at = *steered_at;
            }
        }
        TurnEffect::ParkTurn {
            card,
            card_created,
            card_item,
            tool_call,
            turn,
            ..
        } => {
            if *card_created {
                upsert_card(state, card.clone());
            }
            if let Some(item) = card_item {
                state.items.push(item.clone());
            }
            upsert_tool_call(state, tool_call.clone());
            upsert_turn(state, turn);
            recompute_counts(state);
        }
        TurnEffect::RecordToolInFlight { tool_call } => {
            upsert_tool_call(state, tool_call.clone());
        }
        TurnEffect::ExecuteTool { .. } | TurnEffect::ReplayToolResult { .. } => {}
        TurnEffect::CommitToolResult {
            tool_call,
            message,
            tainted_result,
            now,
            ..
        } => {
            upsert_tool_call(state, tool_call.clone());
            if *tainted_result
                && let Some(turn) = state
                    .turns
                    .iter_mut()
                    .find(|turn| turn.progress.id == message.turn_id)
            {
                turn.progress.tainted = true;
                turn.progress.updated_at = *now;
            }
            state.turn_messages.push(message.clone());
        }
        TurnEffect::RecordToolOutcomeUnknown { tool_call, message } => {
            upsert_tool_call(state, tool_call.clone());
            state.turn_messages.push(message.clone());
        }
        TurnEffect::AnswerDecisionCard {
            card,
            parked_turn,
            reject_tool_call,
            tool_message,
            ..
        } => {
            upsert_card(state, card.clone());
            if let Some(turn) = parked_turn {
                update_turn(state, turn);
            }
            if let Some(call) = reject_tool_call {
                upsert_tool_call(state, call.clone());
            }
            if let Some(message) = tool_message {
                state.turn_messages.push(message.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::ExpireDecisionCard {
            card,
            parked_turn,
            expired_tool_call,
            ..
        } => {
            upsert_card(state, card.clone());
            if let Some(turn) = parked_turn {
                update_turn(state, turn);
            }
            if let Some(call) = expired_tool_call {
                upsert_tool_call(state, call.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::EndConnectionWait { card, woken, .. } => {
            upsert_card(state, card.clone());
            for WokenTurn { turn, answered } in woken {
                update_turn(state, turn);
                if let Some((call, message)) = answered {
                    upsert_tool_call(state, call.clone());
                    state.turn_messages.push(message.clone());
                }
            }
            recompute_counts(state);
        }
        TurnEffect::SetTurnStatus { turn } => {
            update_turn(state, turn);
        }
        TurnEffect::CommitCompactionCheckpoint {
            record,
            active_turn,
            delete_cursors_before_epoch,
            ..
        } => {
            state.compaction_mirror = Some(record.clone());
            if let Some(turn) = active_turn {
                update_turn(state, turn);
            }
            state
                .cli_cursors
                .retain(|cursor| cursor.compaction_epoch >= *delete_cursors_before_epoch);
        }
        TurnEffect::StartCleanContext { record } => {
            state.compaction_mirror = Some(record.clone());
            state.cli_cursors.clear();
        }
        TurnEffect::SettleTurnDone {
            turn,
            items,
            expired_cards,
            ..
        } => {
            update_turn(state, turn);
            state.items.extend(items.iter().cloned());
            for card in expired_cards {
                upsert_card(state, card.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::SettleTurnAborted {
            turn,
            items,
            superseded_cards,
            ..
        } => {
            update_turn(state, turn);
            state.items.extend(items.iter().cloned());
            for card in superseded_cards {
                upsert_card(state, card.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::SettleTurnFailed {
            turn,
            items,
            error_card,
            card_created,
            ..
        } => {
            update_turn(state, turn);
            state.items.extend(items.iter().cloned());
            if *card_created && let Some(card) = error_card {
                upsert_card(state, card.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::InterruptTurn {
            turn,
            uncertain_tool_calls,
            error_card,
            card_created,
            card_item,
            ..
        } => {
            update_turn(state, turn);
            for call in uncertain_tool_calls {
                upsert_tool_call(state, call.clone());
            }
            if *card_created && let Some(card) = error_card {
                upsert_card(state, card.clone());
            }
            if let Some(item) = card_item {
                state.items.push(item.clone());
            }
            recompute_counts(state);
        }
        TurnEffect::RecomputeNeedsYou { .. } => recompute_counts(state),
    }
}

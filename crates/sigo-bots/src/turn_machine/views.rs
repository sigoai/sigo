use sigo_types::id::{BotId, DecisionCardId, ToolCallId, TurnId};
use std::collections::{BTreeMap, HashMap};

use super::types::{BotDurableState, CardStatus, DecisionCardState, ToolCallState, TurnState};

pub fn sorted_turns(state: &BotDurableState) -> BTreeMap<TurnId, TurnState> {
    let mut map = BTreeMap::new();
    for turn in &state.turns {
        map.insert(turn.progress.id.clone(), turn.clone());
    }
    map
}

/// Deterministic tool-call map keyed by `(bot_id, call_id)`.
pub fn sorted_tool_calls(state: &BotDurableState) -> BTreeMap<(BotId, ToolCallId), ToolCallState> {
    let mut map: BTreeMap<(BotId, ToolCallId), ToolCallState> = BTreeMap::new();
    for call in &state.tool_calls {
        map.insert((call.bot_id.clone(), call.call_id.clone()), call.clone());
    }
    map
}

/// Deterministic card map keyed by card id.
pub fn sorted_cards(state: &BotDurableState) -> BTreeMap<DecisionCardId, DecisionCardState> {
    let mut map = BTreeMap::new();
    for card in &state.cards {
        map.insert(card.id.clone(), card.clone());
    }
    map
}

/// Counts pending `(scope_id, intent_hash)` pairs to assert the partial unique index invariant.
pub fn pending_intent_counts(state: &BotDurableState) -> HashMap<(BotId, String), usize> {
    let mut counts = HashMap::new();
    for card in state
        .cards
        .iter()
        .filter(|card| card.status == CardStatus::Pending)
    {
        *counts
            .entry((card.bot_id.clone(), card.intent_hash.clone()))
            .or_insert(0) += 1;
    }
    counts
}

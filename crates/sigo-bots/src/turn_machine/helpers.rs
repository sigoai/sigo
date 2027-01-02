use serde_json::Value;
use sigo_types::id::{ToolCallId, TurnId};

use super::types::{
    BotDurableState, CardStatus, ConversationItemState, DecisionCardState, ToolCallState,
    TurnError, TurnMessageState, TurnProgress, TurnState, TurnStatus,
};
use crate::turns::taint::sha256_hex;

#[expect(
    clippy::expect_used,
    reason = "the fixed prefixes and twelve hexadecimal digits fit all three generated ID types"
)]
fn short_id<T>(prefix: &str, seed: &str) -> T
where
    T: TryFrom<String, Error = sigo_types::id::IdError>,
{
    let digest = sha256_hex(seed.as_bytes());
    let short: String = digest.chars().take(12).collect();
    T::try_from(format!("{prefix}_{short}")).expect("generated ID is valid")
}

pub(crate) fn next_item_seq(state: &BotDurableState) -> u32 {
    state
        .items
        .iter()
        .map(|item| item.seq)
        .max()
        .unwrap_or(0)
        .saturating_add(1)
}

pub(crate) fn next_turn_message_seq(state: &BotDurableState, turn_id: &TurnId) -> u32 {
    state
        .turn_messages
        .iter()
        .filter(|message| &message.turn_id == turn_id)
        .map(|message| message.seq)
        .max()
        .unwrap_or(0)
        .saturating_add(1)
}

pub(crate) fn make_item(
    state: &BotDurableState,
    seq: u32,
    kind: &str,
    turn_id: Option<&TurnId>,
    payload: Value,
    created_at: i64,
) -> ConversationItemState {
    ConversationItemState {
        id: short_id(
            "item",
            &format!(
                "{}:{seq}:{kind}:{}:{created_at}",
                state.conversation_id,
                state.items.len()
            ),
        ),
        bot_id: state.bot_id.clone(),
        seq,
        kind: kind.to_owned(),
        turn_id: turn_id.map(ToOwned::to_owned),
        payload,
        attachments: Vec::new(),
        created_at,
    }
}

/// Keep the originating turn in the durable card, independent of any Outside speaker.
pub(crate) fn card_payload_for_turn(mut payload: Value, turn_id: &TurnId) -> Value {
    if let Some(fields) = payload.as_object_mut() {
        fields.insert("turnId".to_owned(), serde_json::json!(turn_id));
    }
    payload
}

pub(crate) fn make_card(
    state: &BotDurableState,
    kind: &str,
    intent_hash: &str,
    payload: Value,
    expires_at: Option<i64>,
    now: i64,
) -> DecisionCardState {
    let id = short_id(
        "card",
        &format!(
            "{}:{}:{}:{}:{}",
            // Two conversations can ask the same in one millisecond.
            state.conversation_id,
            kind,
            intent_hash,
            state.cards.len(),
            now
        ),
    );
    DecisionCardState {
        id,
        bot_id: state.bot_id.clone(),
        kind: kind.to_owned(),
        intent_hash: intent_hash.to_owned(),
        status: CardStatus::Pending,
        version: 1,
        payload,
        answer: None,
        answered_by: None,
        superseded_by: None,
        stale_reason: None,
        created_at: now,
        updated_at: now,
        expires_at,
        settled_at: None,
    }
}

pub(crate) fn recompute_counts(state: &mut BotDurableState) {
    let card_needs = u32::try_from(
        state
            .cards
            .iter()
            .filter(|card| {
                card.status == CardStatus::Pending
                    && !matches!(card.kind.as_str(), "setting" | "new_bot")
            })
            .count(),
    )
    .unwrap_or(u32::MAX);
    state.needs_you_count = card_needs;
}

pub(crate) fn update_turn(state: &mut BotDurableState, progress: &TurnProgress) {
    if let Some(existing) = state
        .turns
        .iter_mut()
        .find(|item| item.progress.id == progress.id)
    {
        existing.progress.clone_from(progress);
    }
}

pub(crate) fn upsert_turn(state: &mut BotDurableState, turn: &TurnState) {
    if let Some(existing) = state
        .turns
        .iter_mut()
        .find(|item| item.progress.id == turn.progress.id)
    {
        existing.progress.clone_from(&turn.progress);
    } else {
        state.turns.push(TurnState {
            origin: std::sync::Arc::clone(&turn.origin),
            progress: turn.progress.clone(),
        });
    }
}

pub(crate) fn upsert_card(state: &mut BotDurableState, card: DecisionCardState) {
    if let Some(existing) = state.cards.iter_mut().find(|item| item.id == card.id) {
        *existing = card;
    } else {
        state.cards.push(card);
    }
}

pub(crate) fn upsert_tool_call(state: &mut BotDurableState, call: ToolCallState) {
    if let Some(existing) = state
        .tool_calls
        .iter_mut()
        .find(|item| item.bot_id == call.bot_id && item.call_id == call.call_id)
    {
        *existing = call;
    } else {
        state.tool_calls.push(call);
    }
}

pub(crate) fn ensure_not_terminal(turn: &TurnState, event: &'static str) -> Result<(), TurnError> {
    if turn.progress.status.is_terminal() {
        return Err(TurnError::TerminalTurn {
            turn_id: turn.progress.id.clone(),
            status: turn.progress.status,
        });
    }
    if turn.progress.finished_at.is_some() {
        return Err(TurnError::TerminalTurn {
            turn_id: turn.progress.id.clone(),
            status: turn.progress.status,
        });
    }
    let _ = event;
    Ok(())
}

pub(crate) fn require_turn<'a>(
    state: &'a BotDurableState,
    turn_id: &TurnId,
    event: &'static str,
) -> Result<&'a TurnState, TurnError> {
    let turn = state.turn(turn_id).ok_or_else(|| TurnError::TurnNotFound {
        turn_id: turn_id.to_owned(),
    })?;
    ensure_not_terminal(turn, event)?;
    Ok(turn)
}

pub(crate) fn require_status(
    turn: &TurnState,
    allowed: &[TurnStatus],
    event: &'static str,
) -> Result<(), TurnError> {
    if allowed.contains(&turn.progress.status) {
        Ok(())
    } else {
        Err(TurnError::InvalidTransition {
            turn_id: turn.progress.id.clone(),
            from: turn.progress.status,
            event,
        })
    }
}

pub(crate) fn effective_tainted(state: &BotDurableState, turn: &TurnState) -> bool {
    turn.progress.tainted || state.context_tainted()
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn make_turn_message(
    state: &BotDurableState,
    turn_id: &TurnId,
    role: &str,
    tool_name: Option<&str>,
    tool_call_id: Option<&ToolCallId>,
    content: &str,
    tainted: bool,
    created_at: i64,
) -> TurnMessageState {
    let seq = next_turn_message_seq(state, turn_id);
    TurnMessageState {
        id: short_id(
            "tmsg",
            &format!(
                "{}:{turn_id}:{seq}:{}",
                state.bot_id,
                state.turn_messages.len()
            ),
        ),
        bot_id: state.bot_id.clone(),
        turn_id: turn_id.to_owned(),
        seq,
        role: role.to_owned(),
        tool_name: tool_name.map(ToOwned::to_owned),
        tool_call_id: tool_call_id.map(ToOwned::to_owned),
        content: content.to_owned(),
        tainted,
        created_at,
    }
}

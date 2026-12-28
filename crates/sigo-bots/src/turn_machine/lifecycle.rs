use crate::turns::store::JUDGE_TURN_KIND;
use serde_json::Value;
use sigo_types::id::{ConversationItemId, TurnId};

use super::apply::apply_effect;
use super::connection_wait::{CONNECTOR_CARD_KIND, others_wait};
use super::helpers::{make_card, make_item, next_item_seq, require_status, require_turn};
use super::types::{
    BotDurableState, CardStatus, CompactionMirrorState, ConstraintCandidate, ConversationItemState,
    ConversationKind, DecisionCardState, TurnEffect, TurnError, TurnState, TurnStatus,
};
use crate::turns::compaction::{
    extract_constraint_candidates, format_compaction_summary, verify_constraint_candidates,
};
use crate::turns::taint::compute_intent_hash;

pub(crate) fn decide_compaction_commit(
    state: &BotDurableState,
    turn_id: Option<&TurnId>,
    instructions: Option<&str>,
    candidates: &[ConstraintCandidate],
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let active_turn = match turn_id {
        Some(id) => {
            let turn = require_turn(state, id, "CompactionCommit")?;
            require_status(turn, &[TurnStatus::Compacting], "CompactionCommit")?;
            Some(turn)
        }
        None => None,
    };
    let prev_mirror = state.compaction_mirror.as_ref();
    let after_seq = prev_mirror.map_or(0, |mirror| mirror.compacted_through_seq);
    let mut items: Vec<&ConversationItemState> = state
        .items
        .iter()
        .filter(|item| item.seq > after_seq)
        .collect();
    items.sort_by_key(|item| item.seq);
    let mut max_seq = after_seq;
    let mut lines = Vec::new();
    for item in items {
        max_seq = max_seq.max(item.seq);
        match item.kind.as_str() {
            "user_message" => {
                if let Some(text) = item.payload.get("text").and_then(Value::as_str) {
                    lines.push(format!("[User]: {text}"));
                }
            }
            "assistant_message" => {
                let text: String = item
                    .payload
                    .get("parts")
                    .and_then(Value::as_array)
                    .map(|parts| {
                        parts
                            .iter()
                            .filter(|part| part.get("kind").and_then(Value::as_str) == Some("text"))
                            .filter_map(|part| part.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                if !text.is_empty() {
                    lines.push(format!("[Assistant]: {text}"));
                }
            }
            _ => {}
        }
    }
    let transcript_text = lines.join("\n");
    let mut all_candidates = extract_constraint_candidates(&transcript_text);
    all_candidates.extend(candidates.iter().cloned());
    let existing_constraints = prev_mirror
        .map(|mirror| mirror.constraints.as_slice())
        .unwrap_or_default();
    let verified =
        verify_constraint_candidates(&all_candidates, &transcript_text, now, existing_constraints);
    let summary = format_compaction_summary(
        prev_mirror.map(|mirror| mirror.summary.as_str()),
        &transcript_text,
        &verified,
        instructions,
    );
    let next_epoch = prev_mirror.map_or(1, |mirror| mirror.compaction_epoch.saturating_add(1));
    let tainted = state.context_tainted();
    let record = CompactionMirrorState {
        conversation_id: state.conversation_id.clone(),
        bot_id: state.bot_id.clone(),
        compaction_epoch: next_epoch,
        summary,
        constraints: verified,
        compacted_through_seq: max_seq,
        tainted,
        updated_at: now,
    };
    let active_update = active_turn.map(|turn| {
        let mut updated = turn.progress.advance(TurnStatus::Running, now);
        updated.tainted = turn.progress.tainted || tainted;

        updated
    });
    Ok(vec![TurnEffect::CommitCompactionCheckpoint {
        record,
        active_turn: active_update,
        delete_cursors_before_epoch: next_epoch,
        now,
    }])
}

/// Empties the model context. Refused while a turn is active or parked, because that turn still
/// holds the old context and would carry it past the new checkpoint. A turn that only waits for a
/// connection ends here: the owner has no other way to be rid of it than to answer its card.
pub(crate) fn decide_start_clean_context(
    state: &BotDurableState,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let waits_for_connection = |turn: &TurnState| {
        turn.progress.status == TurnStatus::ParkedDecision
            && turn
                .progress
                .parked_card_id
                .as_ref()
                .and_then(|id| state.card(id))
                .is_some_and(|card| card.kind == CONNECTOR_CARD_KIND)
    };
    let open = state
        .turns
        .iter()
        .filter(|turn| !turn.progress.status.is_terminal());
    let mut waiting = Vec::new();
    for turn in open {
        if !waits_for_connection(turn) {
            return Err(TurnError::TurnNotSettled {
                turn_id: turn.progress.id.clone(),
            });
        }
        waiting.push(turn);
    }
    let mut state = state.clone();
    let mut effects = Vec::new();
    for turn in waiting {
        let notice = serde_json::json!({
            "kind": "system_notice",
            "code": "stopped",
            "text": "Stopped",
        });
        let effect = TurnEffect::SettleTurnAborted {
            turn: turn.progress.settle(TurnStatus::Aborted, now),
            items: vec![make_item(
                &state,
                next_item_seq(&state),
                "system_notice",
                None,
                notice,
                now,
            )],
            superseded_cards: card_to_supersede(&state, turn, "The Bot started fresh", now)
                .into_iter()
                .collect(),
            now,
        };
        apply_effect(&mut state, &effect);
        effects.push(effect);
    }
    let prev_mirror = state.compaction_mirror.as_ref();
    effects.push(TurnEffect::StartCleanContext {
        record: CompactionMirrorState {
            conversation_id: state.conversation_id.clone(),
            bot_id: state.bot_id.clone(),
            compaction_epoch: prev_mirror
                .map_or(1, |mirror| mirror.compaction_epoch.saturating_add(1)),
            summary: String::new(),
            constraints: Vec::new(),
            compacted_through_seq: next_item_seq(&state).saturating_sub(1),
            tainted: matches!(state.conversation_kind, ConversationKind::Outside(_)),
            updated_at: now,
        },
    });
    Ok(effects)
}

/// The open card that `turn` waits for, settled because the turn ends. `None` when another turn waits
/// for it too.
fn card_to_supersede(
    state: &BotDurableState,
    turn: &TurnState,
    reason: &str,
    now: i64,
) -> Option<DecisionCardState> {
    let card = state.card(turn.progress.parked_card_id.as_ref()?)?;
    if card.status != CardStatus::Pending || others_wait(state, &turn.progress.id, &card.id) {
        return None;
    }
    Some(DecisionCardState {
        status: CardStatus::Superseded,
        version: card.version.saturating_add(1),
        stale_reason: Some(reason.to_owned()),
        updated_at: now,
        settled_at: Some(now),
        ..card.clone()
    })
}

pub(crate) fn decide_model_completed(
    state: &BotDurableState,
    turn_id: &TurnId,
    reply_text: &str,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let turn = require_turn(state, turn_id, "ModelCompleted")?;
    require_status(turn, &[TurnStatus::Running], "ModelCompleted")?;
    let mut seq = next_item_seq(state);
    let activity_payload = serde_json::json!({
        "kind": "activity_summary",
        "turnId": turn_id,
        "label": "Worked for 1s",
        "durationMs": 0,
        "entries": [],
    });
    let activity_item = make_item(
        state,
        seq,
        "activity_summary",
        Some(turn_id),
        activity_payload,
        now,
    );
    seq = seq.saturating_add(1);
    let mut items = vec![activity_item];
    let trimmed = reply_text.trim();
    if !trimmed.is_empty() {
        let assistant_payload = serde_json::json!({
            "kind": "assistant_message",
            "turnId": turn_id,
            "parts": [{ "id": "reply", "kind": "text", "text": trimmed }],
            "durationMs": 0,
        });
        items.push(make_item(
            state,
            seq,
            "assistant_message",
            Some(turn_id),
            assistant_payload,
            now,
        ));
    }
    let expired_cards: Vec<DecisionCardState> = state
        .cards
        .iter()
        .filter(|card| {
            if card.status != CardStatus::Pending || card.kind != "error" {
                return false;
            }
            let cause = card.payload.get("cause").and_then(Value::as_str);
            if !matches!(cause, Some("model" | "interrupted")) {
                return false;
            }
            card.payload.get("turnId").and_then(Value::as_str) != Some(turn_id.as_str())
                && card.payload.get("retryTurnId").is_none()
        })
        .map(|card| {
            let mut expired = card.clone();
            expired.status = CardStatus::Expired;
            expired.version = card.version.saturating_add(1);
            expired.stale_reason = Some("A newer message already went through".to_owned());
            expired.updated_at = now;
            expired.settled_at = Some(now);
            expired
        })
        .collect();
    let done = turn.progress.settle(TurnStatus::Done, now);
    Ok(vec![TurnEffect::SettleTurnDone {
        turn: done,
        items,
        expired_cards,
        now,
    }])
}

pub(crate) fn decide_stop_turn(
    state: &BotDurableState,
    turn_id: &TurnId,
    partial_text: &str,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let turn = require_turn(state, turn_id, "StopTurn")?;
    require_status(
        turn,
        &[TurnStatus::Running, TurnStatus::ParkedDecision],
        "StopTurn",
    )?;
    let mut seq = next_item_seq(state);
    let activity_payload = serde_json::json!({
        "kind": "activity_summary",
        "turnId": turn_id,
        "label": "Worked for 1s",
        "durationMs": 0,
        "entries": [],
    });
    let mut items = vec![make_item(
        state,
        seq,
        "activity_summary",
        Some(turn_id),
        activity_payload,
        now,
    )];
    seq = seq.saturating_add(1);
    if !partial_text.is_empty() {
        let assistant_payload = serde_json::json!({
            "kind": "assistant_message",
            "turnId": turn_id,
            "parts": [{ "id": "reply", "kind": "text", "text": partial_text }],
            "durationMs": 0,
        });
        items.push(make_item(
            state,
            seq,
            "assistant_message",
            Some(turn_id),
            assistant_payload,
            now,
        ));
        seq = seq.saturating_add(1);
    }
    let notice_payload = serde_json::json!({
        "kind": "system_notice",
        "code": "stopped",
        "text": "Stopped",
    });
    items.push(make_item(
        state,
        seq,
        "system_notice",
        None,
        notice_payload,
        now,
    ));

    let superseded_cards = card_to_supersede(state, turn, "Turn stopped", now)
        .into_iter()
        .collect();
    let aborted = turn.progress.settle(TurnStatus::Aborted, now);
    Ok(vec![TurnEffect::SettleTurnAborted {
        turn: aborted,
        items,
        superseded_cards,
        now,
    }])
}

pub(crate) fn decide_model_error(
    state: &BotDurableState,
    turn_id: &TurnId,
    failure_code: &str,
    summary: &str,
    retry_item_id: Option<&ConversationItemId>,
    now: i64,
) -> Result<Vec<TurnEffect>, TurnError> {
    let turn = require_turn(state, turn_id, "ModelError")?;
    require_status(
        turn,
        &[TurnStatus::Running, TurnStatus::Compacting],
        "ModelError",
    )?;
    let mut seq = next_item_seq(state);
    let activity_payload = serde_json::json!({
        "kind": "activity_summary",
        "turnId": turn_id,
        "label": "Worked for 1s",
        "durationMs": 0,
        "entries": [],
    });
    let mut items = vec![make_item(
        state,
        seq,
        "activity_summary",
        Some(turn_id),
        activity_payload,
        now,
    )];
    seq = seq.saturating_add(1);
    let opens_card = turn.origin.kind != JUDGE_TURN_KIND
        && !matches!(
            failure_code,
            "limit_reached" | "invalid_key" | "out_of_credit"
        );
    let mut error_card = None;
    let mut card_created = false;
    if opens_card {
        let mut payload = serde_json::json!({
            "title": "The Bot stopped before answering",
            "summary": summary,
            "meta": "Turn ended",
            "tried": [],
            "cause": "model",
            "turnId": turn_id,
            "failureCode": failure_code,
        });
        if let Some(item_id) = retry_item_id
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("retryItemId".to_owned(), Value::String(item_id.to_string()));
        }
        let intent_hash = compute_intent_hash(&serde_json::json!({
            "kind": "error",
            "intentKey": format!("turn_failed:{turn_id}"),
        }));
        let existing = state
            .cards
            .iter()
            .find(|card| {
                card.bot_id == state.bot_id
                    && card.intent_hash == intent_hash
                    && card.status == CardStatus::Pending
            })
            .cloned();
        let card = if let Some(card) = existing {
            card
        } else {
            card_created = true;
            make_card(state, "error", &intent_hash, payload, None, now)
        };
        if card_created {
            let item_payload = serde_json::json!({
                "kind": "decision_card",
                "cardId": card.id,
            });
            items.push(make_item(
                state,
                seq,
                "decision_card",
                Some(turn_id),
                item_payload,
                now,
            ));
        }
        error_card = Some(card);
    }
    let failed = turn.progress.settle(TurnStatus::Failed, now);
    Ok(vec![TurnEffect::SettleTurnFailed {
        turn: failed,
        items,
        error_card,
        card_created,
        now,
    }])
}

use super::machine::{apply_effect_tx, load_conversation_state_conn};
use super::{StartupRecoveryReport, StoreError, TurnStore};
use crate::approval_text::{ApprovalText, mark_unreadable};
use crate::turn_machine::{TurnEffect, reconcile_on_startup as reconcile_machine};
use rusqlite::{Connection, params};
use serde_json::Value;
use sigo_store::row_id;
use sigo_types::id::{BotId, ConversationId, DecisionCardId, TurnId};
use sigo_types::time::UnixMs;

/// The new version number makes the Host daemon refuse an answer to the old payload.
fn replace_card_payload(
    conn: &Connection,
    card_id: &DecisionCardId,
    payload: &Value,
    now_ms: i64,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_decision_cards
         SET payload_json = ?1, version = version + 1, updated_at = ?2
         WHERE id = ?3",
        params![payload.to_string(), now_ms, card_id.as_str()],
    )?;
    Ok(())
}

/// Gives every open tool approval that an older version recorded its complete text. Those cards could
/// hold silently cut text, so the new version number also refuses an approval from a device that
/// still shows it.
fn complete_old_approval_cards(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let old: Vec<(DecisionCardId, String, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.payload_json, t.tool_name, t.args_json
             FROM bot_decision_cards c
             JOIN bot_tool_idempotency t ON t.conversation_id = c.conversation_id AND t.card_id = c.id
             WHERE c.kind = 'guardrail' AND c.status = 'pending' AND t.status = 'parked'
               AND json_extract(c.payload_json, '$.fields') IS NULL
               AND json_extract(c.payload_json, '$.fullTextRequired') IS NULL",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row_id(row, 0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        rows.collect::<Result<_, _>>()?
    };
    for (card_id, payload_json, tool_name, args_json) in old {
        let mut payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
        if !payload.is_object() {
            continue;
        }
        let text = serde_json::from_str::<Value>(&args_json)
            .ok()
            .and_then(|args| {
                let connection = payload.get("connectionId").and_then(Value::as_str);
                ApprovalText::for_call(&tool_name, connection, &args).ok()
            });
        match text {
            Some(text) => text.add_to(&mut payload),
            None => mark_unreadable(&mut payload),
        }
        replace_card_payload(conn, &card_id, &payload, now_ms)?;
    }
    Ok(())
}

/// Ending a conversation closes admission first. A crash before Stop can leave its turn
/// queued, including a running Outside turn just requeued by the machine.
fn stop_ended_turns(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let turns: Vec<(BotId, TurnId)> = {
        let mut stmt = conn.prepare(
            "UPDATE bot_turns SET status = 'aborted', finished_at = ?1, updated_at = ?1
             WHERE status = 'queued' AND conversation_id IN (
                SELECT id FROM bot_conversations WHERE kind = 'outside' AND ended = 1
             ) RETURNING bot_id, id",
        )?;
        let rows = stmt.query_map([now_ms], |row| Ok((row_id(row, 0)?, row_id(row, 1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    for (bot, turn) in turns {
        super::append_conversation_item_tx(
            conn,
            &bot,
            "system_notice",
            Some(&turn),
            &serde_json::json!({"kind": "system_notice", "code": "stopped", "text": "Stopped"}),
            now_ms,
            None,
            false,
        )?;
    }
    Ok(())
}

/// The owner sees what a turn changed in the memory, also when a crash cut it off.
fn tell_memory_changes(
    conn: &Connection,
    turn: &crate::turn_machine::TurnProgress,
    now_ms: i64,
) -> Result<(), StoreError> {
    if crate::memory::changes_of_turn(conn, &turn.bot_id, &turn.id)?.is_empty() {
        return Ok(());
    }
    let activity = super::helpers::activity_of_turn(conn, &turn.bot_id, &turn.id, &[], 0)?;
    super::append_conversation_item_tx(
        conn,
        &turn.bot_id,
        "activity_summary",
        Some(&turn.id),
        &activity,
        now_ms,
        None,
        false,
    )?;
    Ok(())
}

impl TurnStore {
    /// Reconciles durable state immediately on Runtime boot before accepting RPC traffic.
    ///
    /// Decisions come from the pure [`crate::turn_machine::reconcile_on_startup`] state machine;
    /// this method only loads each conversation's durable state and applies the resulting atomic effects
    /// in one SQLite transaction:
    /// 1. Expires overdue `pending` DecisionCards (and fails their parked turns).
    /// 0. Puts a turn of the owner that waited and was asked of no model since back into its wait.
    /// 2. Requeues active Outside turns and eligible owner HTTP turns with chat input once.
    ///    Interrupts other active owner turns, marks every
    ///    `in_flight` tool call as `uncertain` (`outcome_unknown`), and opens an `interrupted`
    ///    `Error` DecisionCard for interrupted owner messages naming any uncertain external actions.
    /// 3. Stops work left behind in ended Outside conversations.
    /// 4. Preserves every `parked_decision` turn and its non-expired or settled DecisionCard intact.
    pub async fn reconcile_on_startup(
        &self,
        now_ms: i64,
        computer_name: &str,
    ) -> Result<StartupRecoveryReport, StoreError> {
        let computer_name = computer_name.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let mut report = StartupRecoveryReport::default();
                complete_old_approval_cards(&tx, now_ms)?;
                super::waits::take_back_unasked_tx(&tx, now_ms)?;
                super::joining::keep_sent_in_cut_off_turns_tx(&tx, now_ms)?;
                // Before the state is read, so that what follows stands below the text.
                super::shown_text::keep_all_tx(&tx, now_ms)?;

                let conversation_ids: Vec<ConversationId> = {
                    let mut stmt = tx.prepare(
                        "SELECT c.id FROM bot_conversations c JOIN bot_bots b ON b.id = c.bot_id
                            ORDER BY b.created_at ASC, c.id ASC",
                    )?;
                    let rows = stmt.query_map([], |row| row_id(row, 0))?;
                    let mut ids = Vec::new();
                    for row in rows {
                        ids.push(row?);
                    }
                    ids
                };

                for conversation_id in conversation_ids {
                    let Some(state) =
                        load_conversation_state_conn(&tx, &conversation_id, &computer_name)?
                    else {
                        continue;
                    };
                    let bot_id = state.bot_id.clone();
                    let outside = state.conversation_kind.is_outside();
                    let effects = reconcile_machine(state, UnixMs(now_ms));
                    for effect in effects {
                        match &effect {
                            TurnEffect::ExpireDecisionCard { card, .. } => {
                                report.expired_cards.push(card.id.clone());
                            }
                            TurnEffect::InterruptTurn {
                                turn,
                                uncertain_tool_calls,
                                ..
                            } => {
                                report.interrupted_turns.push(turn.id.clone());
                                for call in uncertain_tool_calls {
                                    report
                                        .uncertain_tools
                                        .push((call.call_id.clone(), call.tool_name.clone()));
                                }
                            }
                            _ => {}
                        }
                        apply_effect_tx(&tx, &effect)?;
                        let ended = match &effect {
                            TurnEffect::InterruptTurn { turn, .. } => Some(turn),
                            TurnEffect::ExpireDecisionCard { parked_turn, .. } => {
                                parked_turn.as_ref()
                            }
                            _ => None,
                        };
                        if let Some(turn) = ended.filter(|turn| turn.finished_at.is_some()) {
                            tell_memory_changes(&tx, turn, now_ms)?;
                        }
                    }
                    if outside {
                        super::outside::expire_idle_tx(&tx, &bot_id, &conversation_id, now_ms)?;
                    }
                }

                stop_ended_turns(&tx, now_ms)?;
                let preserved_parked: Vec<TurnId> = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM bot_turns
                     WHERE status = 'parked_decision'
                     ORDER BY started_at ASC",
                    )?;
                    let rows = stmt.query_map(params![], |row| row_id(row, 0))?;
                    let mut ids = Vec::new();
                    for row in rows {
                        ids.push(row?);
                    }
                    ids
                };
                report.preserved_parked_turns = preserved_parked;

                tx.commit()?;
                Ok(report)
            })
            .await
    }
}

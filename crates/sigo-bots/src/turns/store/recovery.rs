use super::machine::{apply_effect_tx, load_bot_state_conn};
use super::{StartupRecoveryReport, StoreError, TurnStore};
use crate::approval_text::{ApprovalText, mark_unreadable};
use crate::turn_machine::{TurnEffect, reconcile_on_startup as reconcile_machine};
use rusqlite::{Connection, params};
use serde_json::Value;
use sigo_store::row_id;
use sigo_types::id::{BotId, ConnectionId, DecisionCardId};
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
             JOIN bot_tool_idempotency t ON t.bot_id = c.scope_id AND t.card_id = c.id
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
                let connection_id = payload
                    .get("connectionId")
                    .and_then(Value::as_str)
                    .map(ConnectionId::try_from)
                    .transpose()
                    .ok()?;
                ApprovalText::for_call(&tool_name, connection_id.as_ref(), &args).ok()
            });
        match text {
            Some(text) => text.add_to(&mut payload),
            None => mark_unreadable(&mut payload),
        }
        replace_card_payload(conn, &card_id, &payload, now_ms)?;
    }
    close_old_run_approvals(conn, now_ms)
}

/// An open guardrail card of a Run that an older version made can show the words of the agent instead
/// of its command, and the command is not stored. Its terminal still shows it.
fn close_old_run_approvals(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let old: Vec<(DecisionCardId, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, payload_json FROM bot_decision_cards
             WHERE kind = 'guardrail' AND status = 'pending'
               AND json_extract(payload_json, '$.runId') IS NOT NULL
               AND json_extract(payload_json, '$.fields') IS NULL
               AND json_extract(payload_json, '$.fullTextRequired') IS NULL",
        )?;
        let rows = stmt.query_map([], |row| Ok((row_id(row, 0)?, row.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    for (card_id, payload_json) in old {
        let mut payload: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
        if !payload.is_object() {
            continue;
        }
        mark_unreadable(&mut payload);
        replace_card_payload(conn, &card_id, &payload, now_ms)?;
    }
    Ok(())
}

impl TurnStore {
    /// Reconciles durable state immediately on Runtime boot before accepting RPC traffic.
    ///
    /// Decisions come from the pure [`crate::turn_machine::reconcile_on_startup`] state machine;
    /// this method only loads each Bot's durable state and applies the resulting atomic effects
    /// in one SQLite transaction:
    /// 1. Expires overdue `pending` DecisionCards (and fails their parked turns).
    /// 2. Transitions every `running` / `compacting` turn to `interrupted`, marks every
    ///    `in_flight` tool call as `uncertain` (`outcome_unknown`), and opens an `interrupted`
    ///    `Error` DecisionCard naming any uncertain external actions.
    /// 3. Preserves every `parked_decision` turn and its non-expired `pending` DecisionCard intact.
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

                let bot_ids: Vec<BotId> = {
                    let mut stmt =
                        tx.prepare("SELECT id FROM bot_bots ORDER BY created_at ASC, id ASC")?;
                    let rows = stmt.query_map([], |row| row_id(row, 0))?;
                    let mut ids = Vec::new();
                    for row in rows {
                        ids.push(row?);
                    }
                    ids
                };

                for bot_id in bot_ids {
                    let Some(state) = load_bot_state_conn(&tx, &bot_id, &computer_name)? else {
                        continue;
                    };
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
                    }
                }

                let preserved_parked: Vec<sigo_types::id::TurnId> = {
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

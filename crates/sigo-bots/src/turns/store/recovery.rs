use super::*;
use rusqlite::{OptionalExtension, params};

impl TurnStore {
    /// Reconciles durable state immediately on Runtime boot before accepting RPC traffic:
    /// 1. Expires overdue `pending` DecisionCards (and unblocks/fails their parked turns).
    /// 2. Transitions every `running` / `compacting` turn to `interrupted`, marks every
    ///    `in_flight` tool call as `uncertain` (`outcome_unknown`), and opens an `interrupted`
    ///    `Error` DecisionCard naming any uncertain external actions.
    /// 3. Preserves every `parked_decision` turn and its non-expired `pending` DecisionCard intact.
    pub fn reconcile_on_startup(
        &self,
        now_ms: i64,
        computer_name: &str,
    ) -> Result<StartupRecoveryReport, StoreError> {
        let computer_name = computer_name.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let mut report = StartupRecoveryReport::default();

            // Step 1: Expire overdue pending DecisionCards.
            let overdue: Vec<(String, String, u32)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, scope_id, version FROM bot_decision_cards
                     WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?1
                     ORDER BY expires_at ASC, id ASC",
                )?;
                let rows = stmt.query_map(params![now_ms], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                rows.collect::<Result<Vec<_>, _>>()?
            };
            for (card_id, bot_id, version) in overdue {
                let changed = tx.execute(
                    "UPDATE bot_decision_cards
                     SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                     WHERE id = ?2 AND status = 'pending' AND version = ?3",
                    params![now_ms, card_id, version],
                )?;
                if changed == 1 {
                    report.expired_cards.push(card_id.clone());
                    // Fail any parked turn whose card expired.
                    let parked_turn = tx
                        .query_row(
                            "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                                    started_at, finished_at, steering_count, parked_card_id,
                                    parked_call_id, prompt_text, updated_at
                             FROM bot_turns
                             WHERE bot_id = ?1 AND status = 'parked_decision' AND parked_card_id = ?2
                             LIMIT 1",
                            params![bot_id, card_id],
                            map_turn_row,
                        )
                        .optional()?;
                    if let Some(turn) = parked_turn {
                        if let Some(ref call_id) = turn.parked_call_id {
                            let expired_res = serde_json::to_string(&ToolExecutionResult {
                                text: "Tool approval expired without response.".to_owned(),
                                is_error: true,
                                details: None,
                            })
                            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                            tx.execute(
                                "UPDATE bot_tool_idempotency
                                 SET status = 'committed', result_json = ?1, updated_at = ?2
                                 WHERE bot_id = ?3 AND pi_tool_call_id = ?4",
                                params![expired_res, now_ms, bot_id, call_id],
                            )?;
                        }
                        tx.execute(
                            "UPDATE bot_turns
                             SET status = 'failed', finished_at = ?1, parked_card_id = NULL,
                                 parked_call_id = NULL, updated_at = ?1
                             WHERE id = ?2",
                            params![now_ms, turn.id],
                        )?;
                    }
                    recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                }
            }

            // Step 2: Reconcile interrupted active (`running` | `compacting`) turns.
            let active_turns: Vec<TurnRecord> = {
                let mut stmt = tx.prepare(
                    "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                            started_at, finished_at, steering_count, parked_card_id,
                            parked_call_id, prompt_text, updated_at
                     FROM bot_turns
                     WHERE status IN ('running', 'compacting')
                     ORDER BY started_at ASC",
                )?;
                let rows = stmt.query_map([], map_turn_row)?;
                rows.collect::<Result<Vec<_>, _>>()?
            };

            for turn in active_turns {
                let in_flight: Vec<(String, String)> = {
                    let mut stmt = tx.prepare(
                        "SELECT pi_tool_call_id, tool_name FROM bot_tool_idempotency
                         WHERE bot_id = ?1 AND turn_id = ?2 AND status = 'in_flight'
                         ORDER BY updated_at ASC",
                    )?;
                    let rows = stmt.query_map(params![turn.bot_id, turn.id], |r| {
                        Ok((r.get(0)?, r.get(1)?))
                    })?;
                    rows.collect::<Result<Vec<_>, _>>()?
                };

                let mut uncertain_names: Vec<String> = Vec::new();
                if !in_flight.is_empty() {
                    tx.execute(
                        "UPDATE bot_tool_idempotency
                         SET status = 'uncertain', updated_at = ?1
                         WHERE bot_id = ?2 AND turn_id = ?3 AND status = 'in_flight'",
                        params![now_ms, turn.bot_id, turn.id],
                    )?;
                    for (call_id, tool_name) in in_flight {
                        report.uncertain_tools.push((call_id, tool_name.clone()));
                        if !uncertain_names.contains(&tool_name) {
                            uncertain_names.push(tool_name);
                        }
                    }
                }

                tx.execute(
                    "UPDATE bot_turns
                     SET status = 'interrupted', finished_at = ?1, updated_at = ?1
                     WHERE id = ?2",
                    params![now_ms, turn.id],
                )?;
                report.interrupted_turns.push(turn.id.clone());

                if let Some(bot) = query_bot_by_id(&tx, &turn.bot_id)? {
                    let user_item = tx
                        .query_row(
                            "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
                             FROM bot_conversation_items
                             WHERE bot_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                             ORDER BY seq ASC LIMIT 1",
                            params![turn.bot_id, turn.id],
                            map_item_row,
                        )
                        .optional()?;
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
                            "Sigo restarted on {computer_name} while {} was answering, so this message was not finished.{uncertain_notice}",
                            bot.name
                        ),
                        "meta": "Not answered",
                        "tried": [],
                        "cause": "interrupted",
                        "turnId": turn.id,
                        "failureCode": "interrupted",
                    });
                    if let Some(item) = user_item
                        && let Some(obj) = payload.as_object_mut()
                    {
                        obj.insert("retryItemId".to_owned(), Value::String(item.id));
                        let quote: String = item.text.chars().take(4000).collect();
                        obj.insert("quote".to_owned(), Value::String(quote));
                    }
                    let intent_hash = compute_intent_hash(&serde_json::json!({
                        "kind": "error",
                        "intentKey": format!("turn_interrupted:{}", turn.id),
                    }));
                    let (created, card) = create_or_dedupe_card_tx(
                        &tx,
                        &turn.bot_id,
                        "error",
                        &intent_hash,
                        &payload,
                        None,
                        now_ms,
                    )?;
                    if created {
                        let item_payload = serde_json::json!({
                            "kind": "decision_card",
                            "cardId": card.id,
                        });
                        let _ = append_conversation_item_tx(
                            &tx,
                            &turn.bot_id,
                            "decision_card",
                            Some(&turn.id),
                            &item_payload,
                            now_ms,
                            None,
                            false,
                        )?;
                    }
                    recompute_needs_you_count_tx(&tx, &turn.bot_id, now_ms)?;
                }
            }

            // Step 3: Record preserved `parked_decision` turns (untouched across crash/restart).
            let parked: Vec<(String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, bot_id FROM bot_turns
                     WHERE status = 'parked_decision'
                     ORDER BY started_at ASC",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                rows.collect::<Result<Vec<_>, _>>()?
            };
            for (turn_id, bot_id) in parked {
                report.preserved_parked_turns.push(turn_id);
                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
            }

            tx.commit()?;
            Ok(report)
        })
    }
}

use super::{
    BotConversationItem, BotSummary, DecisionCardView, OpenDecisionCardOutcome,
    ParkTurnDecisionInput, ParkTurnDecisionOutcome, StoreError, ToolEffect, ToolExecutionResult,
    ToolIdempotencyRecord, TurnStore, Value, append_conversation_item_tx, append_turn_message_tx,
    card_columns, create_or_dedupe_card_tx, map_card_row, map_tool_row, query_bot_by_id,
    query_card_by_id, query_tool_call, recompute_needs_you_count_tx, short_hex_12,
    truncate_preview,
};
use crate::turn_machine::outcome_unknown;
use rusqlite::params;
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, DecisionCardId, ToolCallId, TurnId};

/// The calls of `turn` that began and did not end, now that its model is gone. Nobody knows whether they
/// did their work, so they are not run again, and the model reads that.
pub(super) fn give_up_calls_tx(
    conn: &rusqlite::Connection,
    turn: &super::TurnRecord,
    now_ms: i64,
) -> Result<(), StoreError> {
    let calls: Vec<(ToolCallId, String)> = {
        let mut stmt = conn.prepare(
            "SELECT pi_tool_call_id, tool_name FROM bot_tool_idempotency
             WHERE conversation_id = ?1 AND turn_id = ?2 AND status = 'in_flight' ORDER BY rowid",
        )?;
        let rows = stmt.query_map([turn.conversation_id.as_str(), turn.id.as_str()], |row| {
            Ok((sigo_store::row_id(row, 0)?, row.get(1)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (call, tool) in calls {
        let result = outcome_unknown(&tool, "the model stopped while it ran");
        let stored = serde_json::to_string(&result).map_err(std::io::Error::other)?;
        conn.execute(
            "UPDATE bot_tool_idempotency SET status = 'uncertain', result_json = ?3, updated_at = ?4
             WHERE conversation_id = ?1 AND pi_tool_call_id = ?2",
            params![
                turn.conversation_id.as_str(),
                call.as_str(),
                stored,
                now_ms
            ],
        )?;
        append_turn_message_tx(
            conn,
            &turn.bot_id,
            &turn.id,
            "toolResult",
            Some(&tool),
            Some(&call),
            &result.text,
            false,
            now_ms,
        )?;
    }
    Ok(())
}

impl TurnStore {
    /// The call `call_id` of the conversation in which `turn_id` runs. Call IDs are unique
    /// within a conversation only.
    pub async fn get_tool_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call_id: &ToolCallId,
    ) -> Result<Option<ToolIdempotencyRecord>, StoreError> {
        let (bot_id, turn_id, call_id) = (bot_id.clone(), turn_id.clone(), call_id.clone());
        self.sqlite
            .read_async(move |conn| {
                let conversation = super::turn_conversation(conn, &bot_id, &turn_id)?;
                query_tool_call(conn, &conversation, &call_id)
            })
            .await
    }

    pub async fn list_tool_calls_for_turn(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Result<Vec<ToolIdempotencyRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                        args_json, args_hash, status, result_json, task_id,
                        signal_key, card_id, tainted_at_call, updated_at
                 FROM bot_tool_idempotency
                 WHERE conversation_id = ?1 AND turn_id = ?2
                 ORDER BY updated_at ASC",
                )?;
                let rows = stmt.query_map(
                    params![
                        super::turn_conversation(conn, &bot_id, &turn_id)?.as_str(),
                        turn_id.as_str()
                    ],
                    map_tool_row,
                )?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r?);
                }
                Ok(out)
            })
            .await
    }

    /// Phase 1 write-ahead commit BEFORE invoking any tool side effect.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn record_tool_in_flight(
        &self,
        bot_id: &BotId,
        call_id: &ToolCallId,
        turn_id: &TurnId,
        tool_name: &str,
        effect: ToolEffect,
        args_json: &str,
        args_hash: &str,
        tainted_at_call: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let call_id = call_id.to_owned();
        let turn_id = turn_id.to_owned();
        let tool_name = tool_name.to_owned();
        let args_json = args_json.to_owned();
        let args_hash = args_hash.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO bot_tool_idempotency (
                    bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                    args_json, args_hash, status, result_json, task_id, signal_key, card_id,
                    tainted_at_call, updated_at
                 ) VALUES (?1, ?10, ?2, ?3, ?4, ?5, ?6, ?7, 'in_flight', NULL, NULL, NULL, NULL, ?8, ?9)
                 ON CONFLICT (conversation_id, pi_tool_call_id) DO UPDATE SET
                    status = 'in_flight',
                    updated_at = excluded.updated_at",
                    params![
                        bot_id.as_str(),
                        call_id.as_str(),
                        turn_id.as_str(),
                        tool_name,
                        effect.as_str(),
                        args_json,
                        args_hash,
                        i32::from(tainted_at_call),
                        now_ms,
                        super::turn_conversation(conn, &bot_id, &turn_id)?.as_str(),
                    ],
                )?;
                Ok(())
            })
            .await
    }

    /// Phase 3 atomic result commit AFTER tool execution finishes.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub async fn record_tool_committed(
        &self,
        bot_id: &BotId,
        call_id: &ToolCallId,
        turn_id: &TurnId,
        tool_name: &str,
        result: &ToolExecutionResult,
        tainted_result: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let call_id = call_id.to_owned();
        let turn_id = turn_id.to_owned();
        let tool_name = tool_name.to_owned();
        let result_json =
            serde_json::to_string(result).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        let result_text = result.text.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "UPDATE bot_tool_idempotency
                 SET status = 'committed', result_json = ?1, updated_at = ?2
                 WHERE conversation_id = ?3 AND pi_tool_call_id = ?4",
                    params![
                        result_json,
                        now_ms,
                        super::turn_conversation(&tx, &bot_id, &turn_id)?.as_str(),
                        call_id.as_str()
                    ],
                )?;
                if tainted_result {
                    tx.execute(
                        "UPDATE bot_turns SET tainted = 1, updated_at = ?1 WHERE id = ?2",
                        params![now_ms, turn_id.as_str()],
                    )?;
                }
                super::searching::save_summary_tx(
                    &tx,
                    &turn_id,
                    &call_id,
                    &tool_name,
                    &result_text,
                    now_ms,
                )?;
                append_turn_message_tx(
                    &tx,
                    &bot_id,
                    &turn_id,
                    "toolResult",
                    Some(&tool_name),
                    Some(&call_id),
                    &result_text,
                    tainted_result,
                    now_ms,
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    /// Atomically parks a turn behind a non-delegable guardrail DecisionCard.
    pub async fn park_turn_for_decision(
        &self,
        input: ParkTurnDecisionInput,
    ) -> Result<Option<ParkTurnDecisionOutcome>, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if query_bot_by_id(&tx, &input.bot_id)?.is_none() {
                    return Ok(None);
                }
                let conversation = super::turn_conversation(&tx, &input.bot_id, &input.turn_id)?;
                let payload =
                    crate::turn_machine::card_payload_for_turn(input.card_payload, &input.turn_id);
                let (created_card, card) = create_or_dedupe_card_tx(
                    &tx,
                    &input.bot_id,
                    &conversation,
                    "guardrail",
                    &input.intent_hash,
                    &payload,
                    input.expires_at,
                    input.now_ms,
                )?;

                tx.execute(
                    "INSERT INTO bot_tool_idempotency (
                    bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                    args_json, args_hash, status, result_json, task_id, signal_key, card_id,
                    tainted_at_call, updated_at
                 ) VALUES (?1, ?12, ?2, ?3, ?4, ?5, ?6, ?7, 'parked', NULL, NULL, ?8, ?9, ?10, ?11)
                 ON CONFLICT (conversation_id, pi_tool_call_id) DO UPDATE SET
                    status = 'parked',
                    signal_key = excluded.signal_key,
                    card_id = excluded.card_id,
                    updated_at = excluded.updated_at",
                    params![
                        input.bot_id.as_str(),
                        input.call_id.as_str(),
                        input.turn_id.as_str(),
                        input.tool_name,
                        input.effect.as_str(),
                        input.args_json,
                        input.args_hash,
                        input.signal_key,
                        card.id.as_str(),
                        i32::from(input.tainted_at_call),
                        input.now_ms,
                        conversation.as_str(),
                    ],
                )?;

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'parked_decision',
                     parked_card_id = ?1,
                     parked_call_id = ?2,
                     updated_at = ?3
                 WHERE id = ?4 AND conversation_id = ?5",
                    params![
                        card.id.as_str(),
                        input.call_id.as_str(),
                        input.now_ms,
                        input.turn_id.as_str(),
                        conversation.as_str()
                    ],
                )?;

                let card_item = if created_card {
                    let item_payload = serde_json::json!({
                        "kind": "decision_card",
                        "cardId": card.id,
                    });
                    let (item, _) = append_conversation_item_tx(
                        &tx,
                        &input.bot_id,
                        "decision_card",
                        Some(&input.turn_id),
                        &item_payload,
                        input.now_ms,
                        None,
                        false,
                    )?;
                    Some(item)
                } else {
                    None
                };

                recompute_needs_you_count_tx(&tx, &input.bot_id, input.now_ms)?;
                let bot = query_bot_by_id(&tx, &input.bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
                tx.commit()?;
                Ok(Some(ParkTurnDecisionOutcome {
                    card,
                    card_item,
                    bot,
                    created_card,
                }))
            })
            .await
    }

    /// Appends a reply quoted from a card as a message of the person, without starting a turn.
    pub(crate) async fn append_decision_reply_item(
        &self,
        bot_id: &BotId,
        card: &DecisionCardView,
        text: &str,
        now_ms: i64,
    ) -> Result<Option<(BotConversationItem, BotSummary)>, StoreError> {
        let (bot_id, card_id, text) = (bot_id.clone(), card.id.clone(), text.to_owned());
        let title = card.payload.get("title").and_then(Value::as_str);
        let title = title.unwrap_or("Decision").to_owned();
        let append = move |conn: &mut rusqlite::Connection| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            let turn_id: TurnId = format!("turn_{}", short_hex_12())
                .parse()
                .map_err(std::io::Error::other)?;
            let payload = serde_json::json!({
                "kind": "user_message",
                "turnId": turn_id,
                "text": text,
                "source": crate::MessageSource::TrustedDevice,
                "replyToCardId": card_id,
                "replyToTitle": title,
            });
            let pair = append_conversation_item_tx(
                &tx,
                &bot_id,
                "user_message",
                // The ID above only marks the message; no turn row has it to look up.
                None,
                &payload,
                now_ms,
                Some(&truncate_preview(&text, 160)),
                true,
            )?;
            tx.commit()?;
            Ok(Some(pair))
        };
        self.sqlite.write_async(append).await
    }

    /// Opens the card in `conversation`, or in Main.
    pub fn open_decision_card<'a>(
        &'a self,
        (bot_id, conversation): (&'a BotId, Option<sigo_types::id::ConversationId>),
        kind: &'a str,
        intent_hash: &'a str,
        payload: &'a Value,
        expires_at: Option<i64>,
        now_ms: i64,
    ) -> BoxFuture<'a, Result<Option<OpenDecisionCardOutcome>, StoreError>> {
        Box::pin(async move {
            let bot_id = bot_id.to_owned();
            let kind = kind.to_owned();
            let intent_hash = intent_hash.to_owned();
            let payload = payload.clone();
            self.sqlite
                .write_async(move |conn| {
                    let tx = conn.unchecked_transaction()?;
                    if query_bot_by_id(&tx, &bot_id)?.is_none() {
                        return Ok(None);
                    }
                    let conversation = match conversation {
                        Some(conversation) => conversation,
                        None => crate::store::main_conversation(&tx, &bot_id)?,
                    };
                    let opened = super::open_card_tx(
                        &tx,
                        &bot_id,
                        &conversation,
                        &kind,
                        &intent_hash,
                        &payload,
                        expires_at,
                        now_ms,
                    )?;
                    tx.commit()?;
                    Ok(Some(opened))
                })
                .await
        })
    }

    /// Settles a pending card whose answer can no longer apply, keeping the reason for the user.
    pub async fn mark_decision_card_stale(
        &self,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        stale_reason: &str,
        now_ms: i64,
    ) -> Result<Option<(DecisionCardView, BotSummary)>, StoreError> {
        let bot_id = bot_id.to_owned();
        let card_id = card_id.to_owned();
        let stale_reason = stale_reason.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.unchecked_transaction()?;
                let changed = tx.execute(
                    "UPDATE bot_decision_cards
                 SET status = 'superseded',
                     version = version + 1,
                     stale_reason = ?1,
                     updated_at = ?2,
                     settled_at = ?2
                 WHERE id = ?3 AND conversation_id IN (SELECT id FROM bot_conversations WHERE bot_id = ?4 AND scope IN ('main', 'side', 'task')) AND status = 'pending' AND version = ?5",
                    params![
                        stale_reason,
                        now_ms,
                        card_id.as_str(),
                        bot_id.as_str(),
                        expected_version
                    ],
                )?;
                if changed == 0 {
                    return Ok(None);
                }
                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                let card = query_card_by_id(&tx, &card_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("card disappeared")))?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
                tx.commit()?;
                Ok(Some((card, bot)))
            })
            .await
    }

    pub async fn list_decision_cards(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<DecisionCardView>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| super::query_bot_cards(conn, &bot_id))
            .await
    }

    /// The Bot with its cards, as they were at one moment: its `needs_you_count` counts these cards.
    pub(crate) async fn bot_with_cards(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<(BotSummary, Vec<DecisionCardView>)>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                let tx = conn.unchecked_transaction()?;
                let Some(bot) = query_bot_by_id(&tx, &bot_id)? else {
                    return Ok(None);
                };
                Ok(Some((bot, super::query_bot_cards(&tx, &bot_id)?)))
            })
            .await
    }

    pub async fn list_all_pending_decision_cards(
        &self,
    ) -> Result<Vec<DecisionCardView>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(&format!(
                    "SELECT {} FROM bot_decision_cards
                 WHERE status = 'pending'
                 ORDER BY created_at ASC, id ASC",
                    card_columns()
                ))?;
                let rows = stmt.query_map([], map_card_row)?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r?);
                }
                Ok(out)
            })
            .await
    }

    /// Decision cards of the kinds that are pushed for the Runtime state snapshot.
    pub async fn list_push_decision_cards(&self) -> Result<Vec<DecisionCardView>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(&format!(
                    "SELECT {} FROM bot_decision_cards
                 WHERE kind IN ('guardrail', 'delivery', 'error', 'question', 'connector', 'new_bot')
                 ORDER BY created_at ASC, id ASC",
                    card_columns()
                ))?;
                let rows = stmt.query_map([], map_card_row)?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r?);
                }
                Ok(out)
            })
            .await
    }

    pub async fn get_decision_card(
        &self,
        card_id: &DecisionCardId,
    ) -> Result<Option<DecisionCardView>, StoreError> {
        let card_id = card_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_card_by_id(conn, &card_id))
            .await
    }
}

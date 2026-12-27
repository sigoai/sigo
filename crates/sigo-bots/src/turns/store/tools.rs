use super::{
    BotConversationItem, BotSummary, DecisionCardView, OpenDecisionCardOutcome,
    ParkTurnDecisionInput, ParkTurnDecisionOutcome, StoreError, ToolEffect, ToolExecutionResult,
    ToolIdempotencyRecord, TurnStore, Value, append_conversation_item_tx, append_turn_message_tx,
    create_or_dedupe_card_tx, map_card_row, map_tool_row, query_bot_by_id, query_card_by_id,
    query_tool_call, recompute_needs_you_count_tx, short_hex_12, truncate_preview,
};
use rusqlite::params;
use sigo_types::id::{BotId, ConversationId, DecisionCardId, ToolCallId, TurnId};

impl TurnStore {
    pub async fn get_tool_call(
        &self,
        bot_id: &BotId,
        call_id: &ToolCallId,
    ) -> Result<Option<ToolIdempotencyRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let call_id = call_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                query_tool_call(conn, &ConversationId::owner(&bot_id), &call_id)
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
                let (created_card, card) = create_or_dedupe_card_tx(
                    &tx,
                    &input.bot_id,
                    "guardrail",
                    &input.intent_hash,
                    &input.card_payload,
                    input.expires_at,
                    input.now_ms,
                )?;

                tx.execute(
                    "INSERT INTO bot_tool_idempotency (
                    bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                    args_json, args_hash, status, result_json, task_id, signal_key, card_id,
                    tainted_at_call, updated_at
                 ) VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'parked', NULL, NULL, ?8, ?9, ?10, ?11)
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
                    ],
                )?;

                tx.execute(
                    "UPDATE bot_turns
                 SET status = 'parked_decision',
                     parked_card_id = ?1,
                     parked_call_id = ?2,
                     updated_at = ?3
                 WHERE id = ?4 AND conversation_id = bot_id",
                    params![
                        card.id.as_str(),
                        input.call_id.as_str(),
                        input.now_ms,
                        input.turn_id.as_str()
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
                Some(&turn_id),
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

    pub async fn open_decision_card(
        &self,
        bot_id: &BotId,
        kind: &str,
        intent_hash: &str,
        payload: &Value,
        expires_at: Option<i64>,
        now_ms: i64,
    ) -> Result<Option<OpenDecisionCardOutcome>, StoreError> {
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
                let (created_card, card) = create_or_dedupe_card_tx(
                    &tx,
                    &bot_id,
                    &kind,
                    &intent_hash,
                    &payload,
                    expires_at,
                    now_ms,
                )?;
                let card_item = if created_card {
                    let item_payload = serde_json::json!({
                        "kind": "decision_card",
                        "cardId": card.id,
                    });
                    let (item, _) = append_conversation_item_tx(
                        &tx,
                        &bot_id,
                        "decision_card",
                        None,
                        &item_payload,
                        now_ms,
                        None,
                        false,
                    )?;
                    Some(item)
                } else {
                    None
                };
                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                let bot = query_bot_by_id(&tx, &bot_id)?
                    .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
                tx.commit()?;
                Ok(Some(OpenDecisionCardOutcome {
                    created: created_card,
                    card,
                    card_item,
                    bot,
                }))
            })
            .await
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
                 WHERE id = ?3 AND conversation_id = ?4 AND status = 'pending' AND version = ?5",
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
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                        answered_by, stale_reason, created_at, updated_at, expires_at, settled_at, conversation_id
                     FROM bot_decision_cards WHERE scope_id = ?1 ORDER BY created_at, id",
                )?;
                let rows = stmt.query_map([bot_id.as_str()], map_card_row)?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }

    pub async fn list_all_pending_decision_cards(
        &self,
    ) -> Result<Vec<DecisionCardView>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                        answered_by, stale_reason, created_at, updated_at, expires_at, settled_at, conversation_id
                 FROM bot_decision_cards
                 WHERE status = 'pending'
                 ORDER BY created_at ASC, id ASC",
                )?;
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
                let mut stmt = conn.prepare(
                    "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                        answered_by, stale_reason, created_at, updated_at, expires_at, settled_at, conversation_id
                 FROM bot_decision_cards
                 WHERE kind IN ('guardrail', 'delivery', 'error', 'question', 'connector')
                 ORDER BY created_at ASC, id ASC",
                )?;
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

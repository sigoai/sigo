//! Durable SQLite WAL state-machine store for Bot turns, write-ahead tool idempotency,
//! CAS-versioned Decision cards, compaction checkpoints, CLI session cursors, and startup
//! crash recovery (see `docs/bot-durable-turn-state-machine.md`).

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sigo_protocol::bots::v1::{BotConversationItem, BotSummary};
use sigo_store::{SqliteStore, StoreError};
use thiserror::Error;
use uuid::Uuid;

use super::compaction::{CompactionMirrorRecord, ConstraintLedgerEntry};
use super::provider::BrainMessage;
use super::taint::{ToolEffect, compute_intent_hash, sha256_hex};
use crate::presets::truncate_preview;
use crate::store::{map_item_row, query_bot_by_id};
use crate::tasks::store::{BotTask, apply_decision_answer_to_task_tx, sync_bot_task_counts_tx};

/// Durable row in `bot_turns`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnRecord {
    pub id: String,
    pub bot_id: String,
    pub operation_id: String,
    pub kind: String,
    pub status: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub steering_count: u32,
    pub parked_card_id: Option<String>,
    pub parked_call_id: Option<String>,
    pub prompt_text: Option<String>,
    pub updated_at: i64,
}

/// Serialized tool execution outcome persisted in `bot_tool_idempotency.result_json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecutionResult {
    pub text: String,
    #[serde(default)]
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

/// Durable row in `bot_tool_idempotency`.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolIdempotencyRecord {
    pub bot_id: String,
    pub pi_tool_call_id: String,
    pub turn_id: String,
    pub tool_name: String,
    pub effect_class: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub status: String,
    pub result: Option<ToolExecutionResult>,
    pub task_id: Option<String>,
    pub signal_key: Option<String>,
    pub card_id: Option<String>,
    pub tainted_at_call: bool,
    pub updated_at: i64,
}

/// Durable row in `bot_decision_cards` serialized directly to the contract `BotDecisionCardView`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionCardView {
    pub id: String,
    pub bot_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_number: Option<u32>,
    pub kind: String,
    pub status: String,
    pub version: u32,
    pub payload: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale_reason: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled_at: Option<i64>,
}

/// Durable message row in `bot_turn_messages`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnMessageRecord {
    pub id: String,
    pub bot_id: String,
    pub turn_id: String,
    pub seq: u32,
    pub role: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<String>,
    pub content: String,
    pub tainted: bool,
    pub created_at: i64,
}

/// Persistent Coding plan session cursor in `bot_cli_cursors`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliCursorRecord {
    pub bot_id: String,
    pub adapter: String,
    pub compaction_epoch: u32,
    pub cli_session_id: String,
    pub synced_message_count: u32,
    pub prefix_hash: String,
    pub updated_at: i64,
}

/// Resolution returned when checking whether a persisted Coding plan session cursor can resume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliCursorResolution {
    /// Start a fresh Coding plan session sending `<system>` and the full epoch history.
    Seed,
    /// Resume an existing provider session sending only messages starting at `delta_start_index`.
    Resume {
        cli_session_id: String,
        delta_start_index: usize,
    },
}

/// Computes the deterministic SHA-256 prefix hash binding `(adapter, model_id, system_prompt,
/// synced_messages)` for a Coding plan session cursor. Any change to the model, system prompt
/// (`SOUL.md` / `MEMORY.md` / compaction mirror), adapter, or message prefix invalidates the
/// persisted cursor cleanly.
pub fn compute_cli_cursor_prefix_hash(
    adapter: &str,
    model_id: &str,
    system_prompt: &str,
    messages: &[BrainMessage],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sigo-cli-cursor-v1\0");
    hasher.update(adapter.as_bytes());
    hasher.update(b"\0");
    hasher.update(model_id.trim().as_bytes());
    hasher.update(b"\0");
    hasher.update(sha256_hex(system_prompt.as_bytes()).as_bytes());
    hasher.update(b"\0");
    for msg in messages {
        hasher.update(msg.role.as_bytes());
        hasher.update(b"|");
        if let Some(ref call_id) = msg.tool_call_id {
            hasher.update(call_id.as_bytes());
        }
        hasher.update(b"|");
        if let Some(ref tool_name) = msg.tool_name {
            hasher.update(tool_name.as_bytes());
        }
        hasher.update(b"|");
        hasher.update(msg.text.as_bytes());
        hasher.update(b"\n");
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Outcome of inserting a user turn with `operation_id` idempotency.
#[derive(Debug, Clone)]
pub struct InsertUserTurnOutcome {
    pub replayed: bool,
    pub turn: TurnRecord,
    pub user_item: BotConversationItem,
    pub bot: BotSummary,
    pub steered: bool,
}

/// Parameters for creating a user turn and appending its `user_message` atomically.
#[derive(Debug, Clone)]
pub struct InsertUserTurnInput {
    pub bot_id: String,
    pub turn_id: String,
    pub operation_id: String,
    pub display_text: String,
    pub prompt_text: String,
    pub steered_turn_id: Option<String>,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub reply_to_card_id: Option<String>,
    pub reply_to_title: Option<String>,
    pub now_ms: i64,
}

/// Parameters for atomically parking a turn behind a guardrail DecisionCard.
#[derive(Debug, Clone)]
pub struct ParkTurnDecisionInput {
    pub bot_id: String,
    pub turn_id: String,
    pub call_id: String,
    pub tool_name: String,
    pub effect: ToolEffect,
    pub args_json: String,
    pub args_hash: String,
    pub tainted_at_call: bool,
    pub signal_key: String,
    pub intent_hash: String,
    pub card_payload: Value,
    pub expires_at: Option<i64>,
    pub now_ms: i64,
}

/// Outcome of parking a turn behind a DecisionCard.
#[derive(Debug, Clone)]
pub struct ParkTurnDecisionOutcome {
    pub card: DecisionCardView,
    pub card_item: Option<BotConversationItem>,
    pub bot: BotSummary,
    pub created_card: bool,
}

pub type SettledTurnTuple = (Vec<BotConversationItem>, Vec<DecisionCardView>, BotSummary);
pub type FailedTurnTuple = (
    Vec<BotConversationItem>,
    Option<DecisionCardView>,
    BotSummary,
);

/// Discriminated outcome of a CAS `answer_decision_card` call.
#[derive(Debug, Clone)]
pub enum AnswerCardOutcome {
    Answered {
        card: DecisionCardView,
        bot: BotSummary,
        resumed_turn: Option<Box<ResumedParkedTurn>>,
        updated_task: Option<Box<BotTask>>,
        change_feedback_item: Option<Box<BotConversationItem>>,
    },
    Rejected {
        reason: &'static str,
        detail: Option<String>,
        card: Option<DecisionCardView>,
        bot: Option<BotSummary>,
    },
}

/// Information about a parked turn unlocked by settling its DecisionCard.
#[derive(Debug, Clone)]
pub struct ResumedParkedTurn {
    pub turn: TurnRecord,
    pub tool_call: ToolIdempotencyRecord,
    pub approved: bool,
    pub rejection_note: Option<String>,
}

/// Summary of startup crash recovery actions performed before accepting RPC traffic.
#[derive(Debug, Clone, Default)]
pub struct StartupRecoveryReport {
    pub interrupted_turns: Vec<String>,
    pub uncertain_tools: Vec<(String, String)>,
    pub preserved_parked_turns: Vec<String>,
    pub expired_cards: Vec<String>,
}

/// Thread-safe durable turn state-machine store sharing `BotStore`'s `SqliteStore`.
#[derive(Clone)]
pub struct TurnStore {
    sqlite: SqliteStore,
}

pub struct OpenDecisionCardOutcome {
    pub created: bool,
    pub card: DecisionCardView,
    pub card_item: Option<BotConversationItem>,
    pub bot: BotSummary,
}

impl TurnStore {
    pub fn new(sqlite: SqliteStore) -> Self {
        Self { sqlite }
    }

    pub fn sqlite(&self) -> &SqliteStore {
        &self.sqlite
    }

    pub fn get_turn(&self, turn_id: &str) -> Result<Option<TurnRecord>, StoreError> {
        let id = turn_id.to_owned();
        self.sqlite.read(move |conn| query_turn_by_id(conn, &id))
    }

    pub fn get_turn_by_operation_id(
        &self,
        operation_id: &str,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let op = operation_id.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                        started_at, finished_at, steering_count, parked_card_id,
                        parked_call_id, prompt_text, updated_at
                 FROM bot_turns WHERE operation_id = ?1",
                params![op],
                map_turn_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn get_running_or_parked_turn(
        &self,
        bot_id: &str,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                        started_at, finished_at, steering_count, parked_card_id,
                        parked_call_id, prompt_text, updated_at
                 FROM bot_turns
                 WHERE bot_id = ?1 AND status IN ('running', 'compacting', 'parked_decision')
                 ORDER BY started_at DESC
                 LIMIT 1",
                params![bot_id],
                map_turn_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn find_user_item_for_turn(
        &self,
        bot_id: &str,
        turn_id: &str,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
                 FROM bot_conversation_items
                 WHERE bot_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                 ORDER BY seq ASC LIMIT 1",
                params![bot_id, turn_id],
                map_item_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    pub fn find_item_by_id(
        &self,
        bot_id: &str,
        item_id: &str,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let bot_id = bot_id.to_owned();
        let item_id = item_id.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
                 FROM bot_conversation_items
                 WHERE bot_id = ?1 AND id = ?2
                 LIMIT 1",
                params![bot_id, item_id],
                map_item_row,
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    /// Atomically inserts a user turn (idempotent on `operation_id`), appends its `user_message`
    /// item, updates `bot_bots` preview/seq/read_seq, and handles steering + monotonic taint latch.
    pub fn insert_user_turn_and_message(
        &self,
        input: InsertUserTurnInput,
    ) -> Result<Option<InsertUserTurnOutcome>, StoreError> {
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(bot) = query_bot_by_id(&tx, &input.bot_id)? else {
                return Ok(None);
            };

            if let Some(existing_turn) = query_turn_by_op(&tx, &input.operation_id)? {
                let existing_item = tx
                    .query_row(
                        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
                         FROM bot_conversation_items
                         WHERE bot_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                         ORDER BY seq ASC LIMIT 1",
                        params![input.bot_id, existing_turn.id],
                        map_item_row,
                    )
                    .optional()?;
                if let Some(item) = existing_item {
                    let steered = serde_json::from_str::<Value>(&item.payload_json)
                        .ok()
                        .and_then(|v| v.get("steered").and_then(Value::as_bool))
                        .unwrap_or(false);
                    tx.commit()?;
                    return Ok(Some(InsertUserTurnOutcome {
                        replayed: true,
                        turn: existing_turn,
                        user_item: item,
                        bot,
                        steered,
                    }));
                }
            }

            let mirror_tainted =
                query_compaction_mirror(&tx, &input.bot_id)?.is_some_and(|m| m.tainted);
            let effective_tainted = input.tainted || mirror_tainted;

            tx.execute(
                "INSERT INTO bot_turns (
                    id, bot_id, operation_id, kind, status, tainted, taint_source,
                    started_at, finished_at, steering_count, parked_card_id, parked_call_id,
                    prompt_text, updated_at
                 ) VALUES (?1, ?2, ?3, 'user', 'running', ?4, ?5, ?6, NULL, 0, NULL, NULL, ?7, ?6)",
                params![
                    input.turn_id,
                    input.bot_id,
                    input.operation_id,
                    i32::from(effective_tainted),
                    input.taint_source,
                    input.now_ms,
                    input.prompt_text,
                ],
            )?;

            let steered = input.steered_turn_id.is_some();
            if let Some(ref active_turn_id) = input.steered_turn_id {
                tx.execute(
                    "UPDATE bot_turns
                     SET steering_count = steering_count + 1,
                         tainted = CASE WHEN ?1 != 0 THEN 1 ELSE tainted END,
                         updated_at = ?2
                     WHERE id = ?3",
                    params![i32::from(effective_tainted), input.now_ms, active_turn_id],
                )?;
            }

            let mut payload = serde_json::json!({
                "kind": "user_message",
                "turnId": input.turn_id,
                "text": input.display_text,
            });
            if let Some(obj) = payload.as_object_mut() {
                if steered {
                    obj.insert("steered".to_owned(), Value::Bool(true));
                }
                if let Some(ref card_id) = input.reply_to_card_id {
                    obj.insert("replyToCardId".to_owned(), Value::String(card_id.clone()));
                }
                if let Some(ref title) = input.reply_to_title {
                    obj.insert("replyToTitle".to_owned(), Value::String(title.clone()));
                }
            }
            let preview = truncate_preview(&input.display_text, 160);
            let (user_item, updated_bot) = append_conversation_item_tx(
                &tx,
                &input.bot_id,
                "user_message",
                Some(&input.turn_id),
                &payload,
                input.now_ms,
                Some(&preview),
                true,
            )?;

            append_turn_message_tx(
                &tx,
                &input.bot_id,
                &input.turn_id,
                "user",
                None,
                None,
                &input.prompt_text,
                effective_tainted,
                input.now_ms,
            )?;

            let turn = query_turn_by_id(&tx, &input.turn_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("turn missing after insert"))
            })?;
            tx.commit()?;
            Ok(Some(InsertUserTurnOutcome {
                replayed: false,
                turn,
                user_item,
                bot: updated_bot,
                steered,
            }))
        })
    }

    /// Inserts a retry turn (`operation_id = retry:<card_id>`) without duplicating the user bubble.
    pub fn insert_retry_turn(
        &self,
        bot_id: &str,
        turn_id: &str,
        operation_id: &str,
        prompt_text: &str,
        tainted: bool,
        now_ms: i64,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let operation_id = operation_id.to_owned();
        let prompt_text = prompt_text.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }
            if query_turn_by_op(&tx, &operation_id)?.is_some() {
                return Ok(None);
            }
            let mirror_tainted = query_compaction_mirror(&tx, &bot_id)?.is_some_and(|m| m.tainted);
            let effective_tainted = tainted || mirror_tainted;
            tx.execute(
                "INSERT INTO bot_turns (
                    id, bot_id, operation_id, kind, status, tainted, taint_source,
                    started_at, finished_at, steering_count, parked_card_id, parked_call_id,
                    prompt_text, updated_at
                 ) VALUES (?1, ?2, ?3, 'user', 'running', ?4, NULL, ?5, NULL, 0, NULL, NULL, ?6, ?5)",
                params![
                    turn_id,
                    bot_id,
                    operation_id,
                    i32::from(effective_tainted),
                    now_ms,
                    prompt_text,
                ],
            )?;
            append_turn_message_tx(
                &tx,
                &bot_id,
                &turn_id,
                "user",
                None,
                None,
                &prompt_text,
                effective_tainted,
                now_ms,
            )?;
            let turn = query_turn_by_id(&tx, &turn_id)?;
            tx.commit()?;
            Ok(turn)
        })
    }

    /// Monotonically latches `tainted = 1` on an active/parked turn.
    pub fn mark_turn_tainted(
        &self,
        turn_id: &str,
        taint_source: Option<&str>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let turn_id = turn_id.to_owned();
        let taint_source = taint_source.map(ToOwned::to_owned);
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE bot_turns
                 SET tainted = 1,
                     taint_source = COALESCE(taint_source, ?1),
                     updated_at = ?2
                 WHERE id = ?3",
                params![taint_source, now_ms, turn_id],
            )?;
            Ok(())
        })
    }

    pub fn set_turn_status(
        &self,
        turn_id: &str,
        status: &str,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let turn_id = turn_id.to_owned();
        let status = status.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE bot_turns SET status = ?1, updated_at = ?2 WHERE id = ?3",
                params![status, now_ms, turn_id],
            )?;
            Ok(())
        })
    }

    pub fn mark_bot_read(
        &self,
        bot_id: &str,
        read_seq: u32,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE bot_bots
                 SET read_seq = MAX(read_seq, MIN(last_message_seq, ?1)),
                     updated_at = ?2
                 WHERE id = ?3",
                params![read_seq, now_ms, bot_id],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            query_bot_by_id(conn, &bot_id)
        })
    }

    // ---- Write-Ahead Tool Idempotency Journal ----

    pub fn get_tool_call(
        &self,
        bot_id: &str,
        call_id: &str,
    ) -> Result<Option<ToolIdempotencyRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let call_id = call_id.to_owned();
        self.sqlite
            .read(move |conn| query_tool_call(conn, &bot_id, &call_id))
    }

    pub fn list_tool_calls_for_turn(
        &self,
        bot_id: &str,
        turn_id: &str,
    ) -> Result<Vec<ToolIdempotencyRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                        args_json, args_hash, status, result_json, task_id,
                        signal_key, card_id, tainted_at_call, updated_at
                 FROM bot_tool_idempotency
                 WHERE bot_id = ?1 AND turn_id = ?2
                 ORDER BY updated_at ASC",
            )?;
            let rows = stmt.query_map(params![bot_id, turn_id], map_tool_row)?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    /// Phase 1 write-ahead commit BEFORE invoking any tool side effect.
    #[allow(clippy::too_many_arguments)]
    pub fn record_tool_in_flight(
        &self,
        bot_id: &str,
        call_id: &str,
        turn_id: &str,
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
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO bot_tool_idempotency (
                    bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                    args_json, args_hash, status, result_json, task_id, signal_key, card_id,
                    tainted_at_call, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'in_flight', NULL, NULL, NULL, NULL, ?8, ?9)
                 ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
                    status = 'in_flight',
                    updated_at = excluded.updated_at",
                params![
                    bot_id,
                    call_id,
                    turn_id,
                    tool_name,
                    effect.as_str(),
                    args_json,
                    args_hash,
                    i32::from(tainted_at_call),
                    now_ms,
                ],
            )?;
            Ok(())
        })
    }

    /// Phase 3 atomic result commit AFTER tool execution finishes.
    #[allow(clippy::too_many_arguments)]
    pub fn record_tool_committed(
        &self,
        bot_id: &str,
        call_id: &str,
        turn_id: &str,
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
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE bot_tool_idempotency
                 SET status = 'committed', result_json = ?1, updated_at = ?2
                 WHERE bot_id = ?3 AND pi_tool_call_id = ?4",
                params![result_json, now_ms, bot_id, call_id],
            )?;
            if tainted_result {
                tx.execute(
                    "UPDATE bot_turns SET tainted = 1, updated_at = ?1 WHERE id = ?2",
                    params![now_ms, turn_id],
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
    }

    // ---- Parked Human Decisions & CAS Settlement ----

    /// Atomically parks a turn behind a non-delegable guardrail DecisionCard.
    pub fn park_turn_for_decision(
        &self,
        input: ParkTurnDecisionInput,
    ) -> Result<Option<ParkTurnDecisionOutcome>, StoreError> {
        self.sqlite.write(move |conn| {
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
                    bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                    args_json, args_hash, status, result_json, task_id, signal_key, card_id,
                    tainted_at_call, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'parked', NULL, NULL, ?8, ?9, ?10, ?11)
                 ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
                    status = 'parked',
                    signal_key = excluded.signal_key,
                    card_id = excluded.card_id,
                    updated_at = excluded.updated_at",
                params![
                    input.bot_id,
                    input.call_id,
                    input.turn_id,
                    input.tool_name,
                    input.effect.as_str(),
                    input.args_json,
                    input.args_hash,
                    input.signal_key,
                    card.id,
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
                 WHERE id = ?4",
                params![card.id, input.call_id, input.now_ms, input.turn_id],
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
    }

    pub fn open_decision_card(
        &self,
        bot_id: &str,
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
        self.sqlite.write(move |conn| {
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
    }

    pub fn mark_decision_card_stale(
        &self,
        bot_id: &str,
        card_id: &str,
        expected_version: u32,
        stale_reason: &str,
        now_ms: i64,
    ) -> Result<Option<(DecisionCardView, BotSummary)>, StoreError> {
        let bot_id = bot_id.to_owned();
        let card_id = card_id.to_owned();
        let stale_reason = stale_reason.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.unchecked_transaction()?;
            let changed = tx.execute(
                "UPDATE bot_decision_cards
                 SET status = 'stale',
                     version = version + 1,
                     stale_reason = ?1,
                     updated_at = ?2,
                     settled_at = ?2
                 WHERE id = ?3 AND scope_id = ?4 AND status = 'pending' AND version = ?5",
                params![stale_reason, now_ms, card_id, bot_id, expected_version],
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
    }

    pub fn list_decision_cards(&self, bot_id: &str) -> Result<Vec<DecisionCardView>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read(move |conn| query_cards_by_bot(conn, &bot_id))
    }

    pub fn list_all_pending_decision_cards(&self) -> Result<Vec<DecisionCardView>, StoreError> {
        self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                        answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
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
    }

    pub fn get_decision_card(&self, card_id: &str) -> Result<Option<DecisionCardView>, StoreError> {
        let card_id = card_id.to_owned();
        self.sqlite
            .read(move |conn| query_card_by_id(conn, &card_id))
    }

    /// Optimistic CAS settlement of a pending DecisionCard.
    /// If the card belongs to a `parked_decision` turn, atomically transitions the turn back to
    /// `running` (recording rejection immediately when declined).
    #[allow(clippy::too_many_arguments)]
    pub fn answer_decision_card(
        &self,
        environment_id: &str,
        bot_id: &str,
        card_id: &str,
        expected_version: u32,
        answer: &Value,
        answered_by: &str,
        now_ms: i64,
    ) -> Result<AnswerCardOutcome, StoreError> {
        let environment_id = environment_id.to_owned();
        let bot_id = bot_id.to_owned();
        let card_id = card_id.to_owned();
        let answer = answer.clone();
        let answered_by = answered_by.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(current) = query_card_by_id(&tx, &card_id)? else {
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "not_found",
                    detail: None,
                    card: None,
                    bot: None,
                });
            };
            if current.bot_id != bot_id {
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "not_found",
                    detail: None,
                    card: None,
                    bot: None,
                });
            }
            if current.status != "pending" {
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "already_settled",
                    detail: None,
                    card: Some(current),
                    bot: query_bot_by_id(&tx, &bot_id)?,
                });
            }
            if current.expires_at.is_some_and(|exp| now_ms >= exp) {
                tx.execute(
                    "UPDATE bot_decision_cards
                     SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                     WHERE id = ?2 AND status = 'pending' AND version = ?3",
                    params![now_ms, card_id, current.version],
                )?;
                recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
                let expired = query_card_by_id(&tx, &card_id)?;
                let bot = query_bot_by_id(&tx, &bot_id)?;
                tx.commit()?;
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "expired",
                    detail: None,
                    card: expired,
                    bot,
                });
            }
            if current.version != expected_version {
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "conflict",
                    detail: None,
                    card: Some(current),
                    bot: query_bot_by_id(&tx, &bot_id)?,
                });
            }
            if let Err(err) = validate_card_answer(&current.kind, &current.payload, &answer) {
                return Ok(AnswerCardOutcome::Rejected {
                    reason: "invalid_answer",
                    detail: Some(err.to_string()),
                    card: Some(current),
                    bot: query_bot_by_id(&tx, &bot_id)?,
                });
            }

            let answer_json = serde_json::to_string(&answer)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
            let changed = tx.execute(
                "UPDATE bot_decision_cards
                 SET status = 'answered', version = version + 1, answer_json = ?1,
                     answered_by = ?2, updated_at = ?3, settled_at = ?3
                 WHERE id = ?4 AND status = 'pending' AND version = ?5",
                params![answer_json, answered_by, now_ms, card_id, expected_version],
            )?;
            if changed != 1 {
                let latest = query_card_by_id(&tx, &card_id)?;
                let reason = if latest.as_ref().is_some_and(|c| c.status == "pending") {
                    "conflict"
                } else {
                    "already_settled"
                };
                return Ok(AnswerCardOutcome::Rejected {
                    reason,
                    detail: None,
                    card: latest,
                    bot: query_bot_by_id(&tx, &bot_id)?,
                });
            }

            let settled = query_card_by_id(&tx, &card_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("settled card missing")))?;

            // Check if a parked turn is waiting on this DecisionCard.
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

            let mut resumed_turn = None;
            if let Some(turn) = parked_turn {
                let approved = answer.get("decision").and_then(Value::as_str) == Some("approve");
                let rejection_note = answer
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                if let Some(ref call_id) = turn.parked_call_id
                    && let Some(tool_call) = query_tool_call(&tx, &bot_id, call_id)?
                {
                    if approved {
                        // Unlock turn for exact single-call execution while preserving `turn.tainted`.
                        tx.execute(
                            "UPDATE bot_turns
                             SET status = 'running', parked_card_id = NULL, updated_at = ?1
                             WHERE id = ?2",
                            params![now_ms, turn.id],
                        )?;
                    } else {
                        let suffix = rejection_note
                            .as_deref()
                            .map(|n| format!(" ({n})"))
                            .unwrap_or_default();
                        let declined_result = ToolExecutionResult {
                            text: format!(
                                "{} was declined by the user{suffix}.",
                                tool_call.tool_name
                            ),
                            is_error: true,
                            details: None,
                        };
                        let res_json = serde_json::to_string(&declined_result)
                            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
                        tx.execute(
                            "UPDATE bot_tool_idempotency
                             SET status = 'committed', result_json = ?1, updated_at = ?2
                             WHERE bot_id = ?3 AND pi_tool_call_id = ?4",
                            params![res_json, now_ms, bot_id, call_id],
                        )?;
                        append_turn_message_tx(
                            &tx,
                            &bot_id,
                            &turn.id,
                            "toolResult",
                            Some(&tool_call.tool_name),
                            Some(call_id),
                            &declined_result.text,
                            turn.tainted,
                            now_ms,
                        )?;
                        tx.execute(
                            "UPDATE bot_turns
                             SET status = 'running', parked_card_id = NULL, parked_call_id = NULL,
                                 updated_at = ?1
                             WHERE id = ?2",
                            params![now_ms, turn.id],
                        )?;
                    }
                    let refreshed_turn = query_turn_by_id(&tx, &turn.id)?.unwrap_or(turn);
                    resumed_turn = Some(ResumedParkedTurn {
                        turn: refreshed_turn,
                        tool_call,
                        approved,
                        rejection_note,
                    });
                }
            }

            let updated_task =
                apply_decision_answer_to_task_tx(&tx, &environment_id, &settled, now_ms)?;

            let mut change_feedback_item = None;
            if settled.kind == "delivery"
                && answer.get("decision").and_then(Value::as_str) == Some("request_changes")
                && let Some(note) = answer
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                let turn_id = format!("turn_{}", short_hex_12());
                let title = settled
                    .payload
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Delivery");
                let mut feedback_payload = serde_json::json!({
                    "kind": "user_message",
                    "turnId": turn_id,
                    "text": note,
                    "replyToCardId": settled.id,
                    "replyToTitle": title,
                });
                if let Some(tnum) = settled.task_number
                    && let Some(obj) = feedback_payload.as_object_mut()
                {
                    obj.insert("replyToTaskNumber".to_owned(), Value::from(tnum));
                }
                let preview = truncate_preview(note, 160);
                let (item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "user_message",
                    Some(&turn_id),
                    &feedback_payload,
                    now_ms,
                    Some(&preview),
                    true,
                )?;
                change_feedback_item = Some(item);
            }

            recompute_needs_you_count_tx(&tx, &bot_id, now_ms)?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot disappeared")))?;
            tx.commit()?;
            Ok(AnswerCardOutcome::Answered {
                card: settled,
                bot,
                resumed_turn: resumed_turn.map(Box::new),
                updated_task: updated_task.map(Box::new),
                change_feedback_item: change_feedback_item.map(Box::new),
            })
        })
    }

    /// Settles a turn as `done`, atomically appending optional `activity_summary` and
    /// `assistant_message` items and expiring stale prior turn `Error` cards.
    #[allow(clippy::too_many_arguments)]
    pub fn settle_turn_done(
        &self,
        bot_id: &str,
        turn_id: &str,
        reply_text: &str,
        activity_entries: &[Value],
        duration_ms: i64,
        finished_at: i64,
    ) -> Result<Option<SettledTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let reply_text = reply_text.trim().to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }

            let mut appended = Vec::new();
            let activity_payload = serde_json::json!({
                "kind": "activity_summary",
                "turnId": turn_id,
                "label": format_worked_duration(duration_ms),
                "durationMs": duration_ms.max(0),
                "entries": activity_entries,
            });
            let (act_item, _) = append_conversation_item_tx(
                &tx,
                &bot_id,
                "activity_summary",
                Some(&turn_id),
                &activity_payload,
                finished_at,
                None,
                false,
            )?;
            appended.push(act_item);

            if !reply_text.is_empty() {
                let assistant_payload = serde_json::json!({
                    "kind": "assistant_message",
                    "turnId": turn_id,
                    "parts": [{ "id": "reply", "kind": "text", "text": reply_text }],
                    "durationMs": duration_ms.max(0),
                });
                let preview = truncate_preview(&reply_text, 160);
                let (msg_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "assistant_message",
                    Some(&turn_id),
                    &assistant_payload,
                    finished_at,
                    Some(&preview),
                    false,
                )?;
                appended.push(msg_item);
            }

            tx.execute(
                "UPDATE bot_turns
                 SET status = 'done', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                params![finished_at, turn_id],
            )?;

            // Expire stale pending turn Error cards from earlier turns.
            let expired_cards =
                expire_stale_turn_error_cards_tx(&tx, &bot_id, &turn_id, finished_at)?;
            recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((appended, expired_cards, bot)))
        })
    }

    /// Settles a stopped turn as `aborted`, preserving any streamed partial reply and appending
    /// a `"Stopped"` system notice.
    #[allow(clippy::too_many_arguments)]
    pub fn settle_turn_aborted(
        &self,
        bot_id: &str,
        turn_id: &str,
        partial_text: &str,
        activity_entries: &[Value],
        duration_ms: i64,
        finished_at: i64,
    ) -> Result<Option<SettledTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let partial_text = partial_text.to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }

            // If this turn was parked on a pending card, supersede that card.
            let mut superseded_cards = Vec::new();
            if let Some(turn) = query_turn_by_id(&tx, &turn_id)?
                && let Some(card_id) = turn.parked_card_id
                && let Some(card) = query_card_by_id(&tx, &card_id)?
                && card.status == "pending"
            {
                tx.execute(
                    "UPDATE bot_decision_cards
                     SET status = 'superseded', version = version + 1,
                         stale_reason = 'Turn stopped', updated_at = ?1, settled_at = ?1
                     WHERE id = ?2 AND status = 'pending'",
                    params![finished_at, card_id],
                )?;
                if let Some(updated) = query_card_by_id(&tx, &card_id)? {
                    superseded_cards.push(updated);
                }
            }

            let mut appended = Vec::new();
            let activity_payload = serde_json::json!({
                "kind": "activity_summary",
                "turnId": turn_id,
                "label": format_worked_duration(duration_ms),
                "durationMs": duration_ms.max(0),
                "entries": activity_entries,
            });
            let (act_item, _) = append_conversation_item_tx(
                &tx,
                &bot_id,
                "activity_summary",
                Some(&turn_id),
                &activity_payload,
                finished_at,
                None,
                false,
            )?;
            appended.push(act_item);

            if !partial_text.is_empty() {
                let assistant_payload = serde_json::json!({
                    "kind": "assistant_message",
                    "turnId": turn_id,
                    "parts": [{ "id": "reply", "kind": "text", "text": partial_text }],
                    "durationMs": duration_ms.max(0),
                });
                let preview = truncate_preview(&partial_text, 160);
                let (msg_item, _) = append_conversation_item_tx(
                    &tx,
                    &bot_id,
                    "assistant_message",
                    Some(&turn_id),
                    &assistant_payload,
                    finished_at,
                    Some(&preview),
                    false,
                )?;
                appended.push(msg_item);
            }

            let notice_payload = serde_json::json!({
                "kind": "system_notice",
                "code": "stopped",
                "text": "Stopped",
            });
            let (notice_item, _) = append_conversation_item_tx(
                &tx,
                &bot_id,
                "system_notice",
                None,
                &notice_payload,
                finished_at,
                None,
                false,
            )?;
            appended.push(notice_item);

            tx.execute(
                "UPDATE bot_turns
                 SET status = 'aborted', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                params![finished_at, turn_id],
            )?;
            recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((appended, superseded_cards, bot)))
        })
    }

    /// Settles a turn as `failed`, appending its activity summary and optionally opening an
    /// `Error` DecisionCard (ADR-0057: errors never become assistant messages).
    #[allow(clippy::too_many_arguments)]
    pub fn settle_turn_failed(
        &self,
        bot_id: &str,
        turn_id: &str,
        activity_entries: &[Value],
        duration_ms: i64,
        error_card_payload: Option<Value>,
        finished_at: i64,
    ) -> Result<Option<FailedTurnTuple>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        let activity_entries = activity_entries.to_vec();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(None);
            }

            let mut appended = Vec::new();
            let activity_payload = serde_json::json!({
                "kind": "activity_summary",
                "turnId": turn_id,
                "label": format_worked_duration(duration_ms),
                "durationMs": duration_ms.max(0),
                "entries": activity_entries,
            });
            let (act_item, _) = append_conversation_item_tx(
                &tx,
                &bot_id,
                "activity_summary",
                Some(&turn_id),
                &activity_payload,
                finished_at,
                None,
                false,
            )?;
            appended.push(act_item);

            tx.execute(
                "UPDATE bot_turns
                 SET status = 'failed', finished_at = ?1, parked_card_id = NULL,
                     parked_call_id = NULL, updated_at = ?1
                 WHERE id = ?2",
                params![finished_at, turn_id],
            )?;

            let mut opened_card = None;
            if let Some(payload) = error_card_payload {
                let intent_hash = compute_intent_hash(&serde_json::json!({
                    "kind": "error",
                    "intentKey": format!("turn_failed:{turn_id}"),
                }));
                let (created, card) = create_or_dedupe_card_tx(
                    &tx,
                    &bot_id,
                    "error",
                    &intent_hash,
                    &payload,
                    None,
                    finished_at,
                )?;
                if created {
                    let card_item_payload = serde_json::json!({
                        "kind": "decision_card",
                        "cardId": card.id,
                    });
                    let (card_item, _) = append_conversation_item_tx(
                        &tx,
                        &bot_id,
                        "decision_card",
                        Some(&turn_id),
                        &card_item_payload,
                        finished_at,
                        None,
                        false,
                    )?;
                    appended.push(card_item);
                }
                opened_card = Some(card);
            }

            recompute_needs_you_count_tx(&tx, &bot_id, finished_at)?;
            let bot = query_bot_by_id(&tx, &bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing")))?;
            tx.commit()?;
            Ok(Some((appended, opened_card, bot)))
        })
    }

    // ---- Context Compaction Checkpointing ----

    pub fn get_compaction_mirror(
        &self,
        bot_id: &str,
    ) -> Result<Option<CompactionMirrorRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read(move |conn| query_compaction_mirror(conn, &bot_id))
    }

    pub fn any_bot_turn_tainted(&self, bot_id: &str) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(move |conn| {
            let found: Option<i32> = conn
                .query_row(
                    "SELECT 1 FROM bot_turns WHERE bot_id = ?1 AND tainted != 0 LIMIT 1",
                    params![bot_id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(found.is_some())
        })
    }

    /// Commits a compaction checkpoint atomically in one SQLite WAL transaction, latching
    /// `tainted` monotonically and clearing stale CLI session cursors.
    pub fn commit_compaction_checkpoint(
        &self,
        record: CompactionMirrorRecord,
        active_turn_id: Option<&str>,
    ) -> Result<CompactionMirrorRecord, StoreError> {
        let active_turn_id = active_turn_id.map(ToOwned::to_owned);
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let prev = query_compaction_mirror(&tx, &record.bot_id)?;
            let prev_tainted = prev.as_ref().is_some_and(|m| m.tainted);
            let effective_tainted = record.tainted || prev_tainted;
            let constraints_json = serde_json::to_string(&record.constraints)
                .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

            tx.execute(
                "INSERT INTO bot_compaction_mirror (
                    bot_id, compaction_epoch, summary, constraints_json,
                    compacted_through_seq, tainted, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (bot_id) DO UPDATE SET
                    compaction_epoch = excluded.compaction_epoch,
                    summary = excluded.summary,
                    constraints_json = excluded.constraints_json,
                    compacted_through_seq = excluded.compacted_through_seq,
                    tainted = CASE WHEN bot_compaction_mirror.tainted != 0 THEN 1 ELSE excluded.tainted END,
                    updated_at = excluded.updated_at",
                params![
                    record.bot_id,
                    record.compaction_epoch,
                    record.summary,
                    constraints_json,
                    record.compacted_through_seq,
                    i32::from(effective_tainted),
                    record.updated_at,
                ],
            )?;

            tx.execute(
                "DELETE FROM bot_cli_cursors WHERE bot_id = ?1 AND compaction_epoch < ?2",
                params![record.bot_id, record.compaction_epoch],
            )?;

            if let Some(ref turn_id) = active_turn_id {
                tx.execute(
                    "UPDATE bot_turns
                     SET status = 'running',
                         tainted = CASE WHEN ?1 != 0 THEN 1 ELSE tainted END,
                         updated_at = ?2
                     WHERE id = ?3 AND status = 'compacting'",
                    params![i32::from(effective_tainted), record.updated_at, turn_id],
                )?;
            }

            let saved = query_compaction_mirror(&tx, &record.bot_id)?
                .ok_or_else(|| StoreError::Io(std::io::Error::other("mirror missing")))?;
            tx.commit()?;
            Ok(saved)
        })
    }

    // ---- Turn Messages & CLI Cursors ----

    pub fn list_turn_messages(
        &self,
        bot_id: &str,
        turn_id: &str,
    ) -> Result<Vec<TurnMessageRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let turn_id = turn_id.to_owned();
        self.sqlite.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
                 FROM bot_turn_messages
                 WHERE bot_id = ?1 AND turn_id = ?2
                 ORDER BY seq ASC",
            )?;
            let rows = stmt.query_map(params![bot_id, turn_id], |r| {
                Ok(TurnMessageRecord {
                    id: r.get(0)?,
                    bot_id: r.get(1)?,
                    turn_id: r.get(2)?,
                    seq: r.get(3)?,
                    role: r.get(4)?,
                    tool_name: r.get(5)?,
                    tool_call_id: r.get(6)?,
                    content: r.get(7)?,
                    tainted: r.get::<_, i32>(8)? != 0,
                    created_at: r.get(9)?,
                })
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            Ok(out)
        })
    }

    pub fn get_cli_cursor(
        &self,
        bot_id: &str,
        adapter: &str,
        compaction_epoch: u32,
    ) -> Result<Option<CliCursorRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let adapter = adapter.to_owned();
        self.sqlite.read(move |conn| {
            conn.query_row(
                "SELECT bot_id, adapter, compaction_epoch, cli_session_id,
                        synced_message_count, prefix_hash, updated_at
                 FROM bot_cli_cursors
                 WHERE bot_id = ?1 AND adapter = ?2 AND compaction_epoch = ?3",
                params![bot_id, adapter, compaction_epoch],
                |r| {
                    Ok(CliCursorRecord {
                        bot_id: r.get(0)?,
                        adapter: r.get(1)?,
                        compaction_epoch: r.get(2)?,
                        cli_session_id: r.get(3)?,
                        synced_message_count: r.get(4)?,
                        prefix_hash: r.get(5)?,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
        })
    }

    /// Resolves whether a durable SQLite CLI session cursor exists for `(bot_id, adapter,
    /// compaction_epoch)` and matches `(model_id, system_prompt, messages[..synced_message_count])`.
    /// Stale or mismatched cursors are deleted so the caller cleanly re-seeds a fresh session.
    pub fn resolve_cli_cursor(
        &self,
        bot_id: &str,
        adapter: &str,
        model_id: &str,
        compaction_epoch: u32,
        system_prompt: &str,
        messages: &[BrainMessage],
    ) -> Result<CliCursorResolution, StoreError> {
        let Some(cursor) = self.get_cli_cursor(bot_id, adapter, compaction_epoch)? else {
            return Ok(CliCursorResolution::Seed);
        };
        let synced = cursor.synced_message_count as usize;
        if !cursor.cli_session_id.is_empty() && synced > 0 && messages.len() >= synced {
            let expected = compute_cli_cursor_prefix_hash(
                adapter,
                model_id,
                system_prompt,
                &messages[..synced],
            );
            if expected == cursor.prefix_hash {
                return Ok(CliCursorResolution::Resume {
                    cli_session_id: cursor.cli_session_id,
                    delta_start_index: synced,
                });
            }
        }
        // Model changed, system prompt edited, or transcript rewound/diverged: purge stale cursor.
        self.delete_cli_cursor(bot_id, adapter)?;
        Ok(CliCursorResolution::Seed)
    }

    pub fn upsert_cli_cursor(&self, cursor: CliCursorRecord) -> Result<(), StoreError> {
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            // Purge cursors belonging to other adapters or superseded compaction epochs for this Bot.
            tx.execute(
                "DELETE FROM bot_cli_cursors
                 WHERE bot_id = ?1 AND (adapter != ?2 OR compaction_epoch != ?3)",
                params![cursor.bot_id, cursor.adapter, cursor.compaction_epoch],
            )?;
            tx.execute(
                "INSERT INTO bot_cli_cursors (
                    bot_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (bot_id, adapter, compaction_epoch) DO UPDATE SET
                    cli_session_id = excluded.cli_session_id,
                    synced_message_count = excluded.synced_message_count,
                    prefix_hash = excluded.prefix_hash,
                    updated_at = excluded.updated_at",
                params![
                    cursor.bot_id,
                    cursor.adapter,
                    cursor.compaction_epoch,
                    cursor.cli_session_id,
                    cursor.synced_message_count,
                    cursor.prefix_hash,
                    cursor.updated_at,
                ],
            )?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn delete_cli_cursor(&self, bot_id: &str, adapter: &str) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let adapter = adapter.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "DELETE FROM bot_cli_cursors WHERE bot_id = ?1 AND adapter = ?2",
                params![bot_id, adapter],
            )?;
            Ok(())
        })
    }

    pub fn delete_all_cli_cursors_for_bot(&self, bot_id: &str) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "DELETE FROM bot_cli_cursors WHERE bot_id = ?1",
                params![bot_id],
            )?;
            Ok(())
        })
    }

    // ---- Startup Crash Recovery (Spec Section 7) ----

    /// Reconciles durable state immediately on `sigo-runtime` boot before accepting RPC traffic:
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

// ---- Transaction helpers ----

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

pub fn format_worked_duration(duration_ms: i64) -> String {
    let total_secs = (duration_ms.max(0) / 1000) as u64;
    if total_secs < 60 {
        format!("Worked for {}s", total_secs.max(1))
    } else {
        let mins = total_secs / 60;
        let secs = total_secs % 60;
        if secs == 0 {
            format!("Worked for {mins}m")
        } else {
            format!("Worked for {mins}m {secs}s")
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn append_conversation_item_tx(
    conn: &Connection,
    bot_id: &str,
    kind: &str,
    turn_id: Option<&str>,
    payload: &Value,
    created_at: i64,
    preview: Option<&str>,
    mark_read: bool,
) -> Result<(BotConversationItem, BotSummary), StoreError> {
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_conversation_items WHERE bot_id = ?1",
        params![bot_id],
        |r| r.get(0),
    )?;
    let item_id = format!("item_{}", short_hex_12());
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    conn.execute(
        "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![bot_id, next_seq, item_id, kind, turn_id, payload_json, created_at],
    )?;

    if let Some(preview_text) = preview {
        if mark_read {
            conn.execute(
                "UPDATE bot_bots
                 SET last_message_seq = ?1,
                     read_seq = MAX(read_seq, ?1),
                     last_message_preview = ?2,
                     last_activity_at = MAX(last_activity_at, ?3),
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_seq, preview_text, created_at, bot_id],
            )?;
        } else {
            conn.execute(
                "UPDATE bot_bots
                 SET last_message_seq = ?1,
                     last_message_preview = ?2,
                     last_activity_at = MAX(last_activity_at, ?3),
                     updated_at = ?3
                 WHERE id = ?4",
                params![next_seq, preview_text, created_at, bot_id],
            )?;
        }
    } else if mark_read {
        conn.execute(
            "UPDATE bot_bots
             SET last_message_seq = ?1,
                 read_seq = MAX(read_seq, ?1),
                 last_activity_at = MAX(last_activity_at, ?2),
                 updated_at = ?2
             WHERE id = ?3",
            params![next_seq, created_at, bot_id],
        )?;
    } else {
        conn.execute(
            "UPDATE bot_bots
             SET last_activity_at = MAX(last_activity_at, ?1),
                 updated_at = ?1
             WHERE id = ?2",
            params![created_at, bot_id],
        )?;
    }

    let item = conn.query_row(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
         FROM bot_conversation_items
         WHERE bot_id = ?1 AND seq = ?2",
        params![bot_id, next_seq],
        map_item_row,
    )?;
    let bot = query_bot_by_id(conn, bot_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("bot missing after append")))?;
    Ok((item, bot))
}

#[allow(clippy::too_many_arguments)]
fn append_turn_message_tx(
    conn: &Connection,
    bot_id: &str,
    turn_id: &str,
    role: &str,
    tool_name: Option<&str>,
    tool_call_id: Option<&str>,
    content: &str,
    tainted: bool,
    created_at: i64,
) -> Result<(), StoreError> {
    let next_seq: u32 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_turn_messages WHERE bot_id = ?1 AND turn_id = ?2",
        params![bot_id, turn_id],
        |r| r.get(0),
    )?;
    let id = format!("tmsg_{}", short_hex_12());
    conn.execute(
        "INSERT INTO bot_turn_messages (
            id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            bot_id,
            turn_id,
            next_seq,
            role,
            tool_name,
            tool_call_id,
            content,
            i32::from(tainted),
            created_at,
        ],
    )?;
    Ok(())
}

fn create_or_dedupe_card_tx(
    conn: &Connection,
    bot_id: &str,
    kind: &str,
    intent_hash: &str,
    payload: &Value,
    expires_at: Option<i64>,
    now_ms: i64,
) -> Result<(bool, DecisionCardView), StoreError> {
    let existing = conn
        .query_row(
            "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                    answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
             FROM bot_decision_cards
             WHERE scope_id = ?1 AND intent_hash = ?2 AND status = 'pending'",
            params![bot_id, intent_hash],
            map_card_row,
        )
        .optional()?;
    if let Some(card) = existing {
        if card.expires_at.is_some_and(|exp| now_ms >= exp) {
            conn.execute(
                "UPDATE bot_decision_cards
                 SET status = 'expired', version = version + 1, updated_at = ?1, settled_at = ?1
                 WHERE id = ?2 AND status = 'pending' AND version = ?3",
                params![now_ms, card.id, card.version],
            )?;
        } else {
            return Ok((false, card));
        }
    }

    let id = format!("card_{}", short_hex_12());
    let payload_json =
        serde_json::to_string(payload).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO bot_decision_cards (
            id, scope_id, kind, intent_hash, status, version, payload_json,
            created_at, updated_at, expires_at
         ) VALUES (?1, ?2, ?3, ?4, 'pending', 1, ?5, ?6, ?6, ?7)",
        params![
            id,
            bot_id,
            kind,
            intent_hash,
            payload_json,
            now_ms,
            expires_at
        ],
    )?;
    let created = query_card_by_id(conn, &id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("card missing after insert")))?;
    Ok((true, created))
}

fn expire_stale_turn_error_cards_tx(
    conn: &Connection,
    bot_id: &str,
    answered_turn_id: &str,
    now_ms: i64,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let cards = query_cards_by_bot(conn, bot_id)?;
    let mut expired = Vec::new();
    for card in cards {
        if card.status != "pending" || card.kind != "error" {
            continue;
        }
        let cause = card.payload.get("cause").and_then(Value::as_str);
        if !matches!(cause, Some("model" | "interrupted")) {
            continue;
        }
        if card.payload.get("turnId").and_then(Value::as_str) == Some(answered_turn_id) {
            continue;
        }
        let changed = conn.execute(
            "UPDATE bot_decision_cards
             SET status = 'expired', version = version + 1,
                 stale_reason = 'A newer message already went through',
                 updated_at = ?1, settled_at = ?1
             WHERE id = ?2 AND status = 'pending' AND version = ?3",
            params![now_ms, card.id, card.version],
        )?;
        if changed == 1
            && let Some(updated) = query_card_by_id(conn, &card.id)?
        {
            expired.push(updated);
        }
    }
    Ok(expired)
}

fn recompute_needs_you_count_tx(
    conn: &Connection,
    bot_id: &str,
    now_ms: i64,
) -> Result<(), StoreError> {
    sync_bot_task_counts_tx(conn, bot_id)?;
    conn.execute(
        "UPDATE bot_bots SET updated_at = ?1 WHERE id = ?2",
        params![now_ms, bot_id],
    )?;
    Ok(())
}

/// Reason an answer does not fit its Decision card. The text is returned to the client.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
enum CardAnswerError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Unknown option key \"{0}\".")]
    UnknownOption(String),
    #[error("Unknown DecisionCard kind: {0}")]
    UnknownKind(String),
}

fn validate_card_answer(
    kind: &str,
    payload: &Value,
    answer: &Value,
) -> Result<(), CardAnswerError> {
    let Some(obj) = answer.as_object() else {
        return Err(CardAnswerError::Invalid(
            "Decision card answer must be an object.",
        ));
    };
    match kind {
        "guardrail" => match obj.get("decision").and_then(Value::as_str) {
            Some("approve" | "reject") => Ok(()),
            _ => Err(CardAnswerError::Invalid(
                "Guardrail answer decision must be 'approve' or 'reject'.",
            )),
        },
        "error" => match obj.get("decision").and_then(Value::as_str) {
            Some("retry" | "dismiss" | "cancel_task") => Ok(()),
            Some("retry_direction") => {
                let instr = obj
                    .get("instruction")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if instr.is_empty() {
                    Err(CardAnswerError::Invalid(
                        "retry_direction requires a non-empty instruction.",
                    ))
                } else {
                    Ok(())
                }
            }
            _ => Err(CardAnswerError::Invalid("Invalid error decision answer.")),
        },
        "question" => match obj.get("kind").and_then(Value::as_str) {
            Some("option") => {
                let option_key = obj.get("optionKey").and_then(Value::as_str).unwrap_or("");
                if let Some(options) = payload.get("options").and_then(Value::as_array) {
                    let valid = options
                        .iter()
                        .any(|opt| opt.get("key").and_then(Value::as_str) == Some(option_key));
                    if !valid {
                        return Err(CardAnswerError::UnknownOption(option_key.to_owned()));
                    }
                }
                Ok(())
            }
            Some("text") => {
                let text = obj
                    .get("text")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if text.is_empty() {
                    Err(CardAnswerError::Invalid(
                        "Question text answer must be non-empty.",
                    ))
                } else {
                    Ok(())
                }
            }
            Some("picks") => {
                let Some(questions) = payload.get("questions").and_then(Value::as_array) else {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                };
                let Some(picks) = obj.get("picks").and_then(Value::as_array) else {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                };
                if questions.is_empty() || picks.len() != questions.len() {
                    return Err(CardAnswerError::Invalid(
                        "Picks do not answer every question.",
                    ));
                }
                for (index, question) in questions.iter().enumerate() {
                    let Some(picked) = picks.get(index).and_then(Value::as_array) else {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    };
                    let multiple = question.get("multiple").and_then(Value::as_bool) == Some(true);
                    if picked.is_empty() || (!multiple && picked.len() != 1) {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    }
                    let valid_keys: std::collections::HashSet<&str> = question
                        .get("options")
                        .and_then(Value::as_array)
                        .map(|opts| {
                            opts.iter()
                                .filter(|o| o.get("typed").and_then(Value::as_bool) != Some(true))
                                .filter_map(|o| o.get("key").and_then(Value::as_str))
                                .collect()
                        })
                        .unwrap_or_default();
                    if !picked
                        .iter()
                        .all(|k| k.as_str().is_some_and(|s| valid_keys.contains(s)))
                    {
                        return Err(CardAnswerError::Invalid(
                            "Picks do not answer every question.",
                        ));
                    }
                }
                Ok(())
            }
            _ => Err(CardAnswerError::Invalid(
                "Question answer kind must be 'option', 'text', or 'picks'.",
            )),
        },
        "delivery" => match obj.get("decision").and_then(Value::as_str) {
            Some("approve_merge" | "request_changes") => Ok(()),
            _ => Err(CardAnswerError::Invalid(
                "Delivery answer decision must be 'approve_merge' or 'request_changes'.",
            )),
        },
        "setting" => match obj.get("decision").and_then(Value::as_str) {
            Some("confirm" | "later") => Ok(()),
            _ => Err(CardAnswerError::Invalid(
                "Setting answer decision must be 'confirm' or 'later'.",
            )),
        },
        _ => Err(CardAnswerError::UnknownKind(kind.to_owned())),
    }
}

fn query_turn_by_id(conn: &Connection, turn_id: &str) -> Result<Option<TurnRecord>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at
         FROM bot_turns WHERE id = ?1",
        params![turn_id],
        map_turn_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_turn_by_op(conn: &Connection, op_id: &str) -> Result<Option<TurnRecord>, StoreError> {
    conn.query_row(
        "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                started_at, finished_at, steering_count, parked_card_id,
                parked_call_id, prompt_text, updated_at
         FROM bot_turns WHERE operation_id = ?1",
        params![op_id],
        map_turn_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_tool_call(
    conn: &Connection,
    bot_id: &str,
    call_id: &str,
) -> Result<Option<ToolIdempotencyRecord>, StoreError> {
    conn.query_row(
        "SELECT bot_id, pi_tool_call_id, turn_id, tool_name, effect_class,
                args_json, args_hash, status, result_json, task_id,
                signal_key, card_id, tainted_at_call, updated_at
         FROM bot_tool_idempotency
         WHERE bot_id = ?1 AND pi_tool_call_id = ?2",
        params![bot_id, call_id],
        map_tool_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_card_by_id(
    conn: &Connection,
    card_id: &str,
) -> Result<Option<DecisionCardView>, StoreError> {
    conn.query_row(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards WHERE id = ?1",
        params![card_id],
        map_card_row,
    )
    .optional()
    .map_err(StoreError::from)
}

fn query_cards_by_bot(
    conn: &Connection,
    bot_id: &str,
) -> Result<Vec<DecisionCardView>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, scope_id, kind, status, version, payload_json, answer_json,
                answered_by, stale_reason, created_at, updated_at, expires_at, settled_at
         FROM bot_decision_cards
         WHERE scope_id = ?1
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id], map_card_row)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn query_compaction_mirror(
    conn: &Connection,
    bot_id: &str,
) -> Result<Option<CompactionMirrorRecord>, StoreError> {
    conn.query_row(
        "SELECT bot_id, compaction_epoch, summary, constraints_json,
                compacted_through_seq, tainted, updated_at
         FROM bot_compaction_mirror
         WHERE bot_id = ?1",
        params![bot_id],
        |r| {
            let constraints_raw: String = r.get(3)?;
            let constraints: Vec<ConstraintLedgerEntry> =
                serde_json::from_str(&constraints_raw).unwrap_or_default();
            Ok(CompactionMirrorRecord {
                bot_id: r.get(0)?,
                compaction_epoch: r.get(1)?,
                summary: r.get(2)?,
                constraints,
                compacted_through_seq: r.get(4)?,
                tainted: r.get::<_, i32>(5)? != 0,
                updated_at: r.get(6)?,
            })
        },
    )
    .optional()
    .map_err(StoreError::from)
}

fn map_turn_row(row: &Row<'_>) -> rusqlite::Result<TurnRecord> {
    Ok(TurnRecord {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        operation_id: row.get(2)?,
        kind: row.get(3)?,
        status: row.get(4)?,
        tainted: row.get::<_, i32>(5)? != 0,
        taint_source: row.get(6)?,
        started_at: row.get(7)?,
        finished_at: row.get(8)?,
        steering_count: row.get(9)?,
        parked_card_id: row.get(10)?,
        parked_call_id: row.get(11)?,
        prompt_text: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn map_tool_row(row: &Row<'_>) -> rusqlite::Result<ToolIdempotencyRecord> {
    let effect_raw: String = row.get(4)?;
    let result_raw: Option<String> = row.get(8)?;
    let result = result_raw.and_then(|raw| serde_json::from_str::<ToolExecutionResult>(&raw).ok());
    Ok(ToolIdempotencyRecord {
        bot_id: row.get(0)?,
        pi_tool_call_id: row.get(1)?,
        turn_id: row.get(2)?,
        tool_name: row.get(3)?,
        effect_class: ToolEffect::from_str_lossy(&effect_raw),
        args_json: row.get(5)?,
        args_hash: row.get(6)?,
        status: row.get(7)?,
        result,
        task_id: row.get(9)?,
        signal_key: row.get(10)?,
        card_id: row.get(11)?,
        tainted_at_call: row.get::<_, i32>(12)? != 0,
        updated_at: row.get(13)?,
    })
}

fn map_card_row(row: &Row<'_>) -> rusqlite::Result<DecisionCardView> {
    let payload_raw: String = row.get(5)?;
    let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
    let answer_raw: Option<String> = row.get(6)?;
    let answer = answer_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let task_number = payload
        .get("taskNumber")
        .and_then(Value::as_u64)
        .map(|n| n as u32);
    Ok(DecisionCardView {
        id: row.get(0)?,
        bot_id: row.get(1)?,
        task_id,
        task_number,
        kind: row.get(2)?,
        status: row.get(3)?,
        version: row.get(4)?,
        payload,
        answer,
        answered_by: row.get(7)?,
        stale_reason: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        expires_at: row.get(11)?,
        settled_at: row.get(12)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{BotStore, InsertBotRecord};
    use sigo_store::ensure_private_dir;

    fn test_msg(role: &str, text: &str) -> BrainMessage {
        BrainMessage {
            role: role.to_owned(),
            text: text.to_owned(),
            tool_name: None,
            tool_call_id: None,
        }
    }

    fn seed_test_bot(store: &BotStore, bot_id: &str) {
        let _ = store
            .insert_bot_with_opening(InsertBotRecord {
                id: bot_id.to_owned(),
                environment_id: "env_test".to_owned(),
                name: "CursorBot".to_owned(),
                preset: "blank".to_owned(),
                avatar_seed: 1,
                avatar_tone: 1,
                responsibility: "Testing durable CLI cursors".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                now_ms: 1_000,
                memory_note_count: 0,
                notice_item_id: format!("item_n_{bot_id}"),
                created_notice_text: "Created".to_owned(),
                greeting_item_id: format!("item_g_{bot_id}"),
                opening_turn_id: format!("turn_g_{bot_id}"),
                opening_text: "Hello!".to_owned(),
                opening_preview: "Hello!".to_owned(),
            })
            .unwrap();
    }

    #[test]
    fn cli_cursor_persists_across_reopen_and_invalidates_on_tuple_change() {
        let dir = std::env::temp_dir().join(format!("sigo-cursor-test-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();

        let messages_turn1 = vec![
            test_msg("assistant", "Hello!"),
            test_msg("user", "Turn 1"),
            test_msg("assistant", "Reply 1"),
        ];
        let sys_v1 = "<soul>\nBe concise.\n</soul>";

        {
            let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
            seed_test_bot(&bot_store, "bot_1");
            let turn_store = TurnStore::new(bot_store.sqlite().clone());

            let prefix_hash = compute_cli_cursor_prefix_hash(
                "claude-agent-sdk",
                "claude-sonnet-4-5",
                sys_v1,
                &messages_turn1,
            );
            turn_store
                .upsert_cli_cursor(CliCursorRecord {
                    bot_id: "bot_1".to_owned(),
                    adapter: "claude-agent-sdk".to_owned(),
                    compaction_epoch: 0,
                    cli_session_id: "sess_alpha".to_owned(),
                    synced_message_count: messages_turn1.len() as u32,
                    prefix_hash,
                    updated_at: 2_000,
                })
                .unwrap();
            bot_store.close();
        }

        // Reopen SQLite store to simulate Runtime process restart.
        let bot_store = BotStore::open_in_state_dir(&dir).unwrap();
        let turn_store = TurnStore::new(bot_store.sqlite().clone());

        let mut messages_turn2 = messages_turn1.clone();
        messages_turn2.push(test_msg("user", "Turn 2"));

        // 1. Exact 4-tuple match -> Resume at delta_start_index = 3.
        let res = turn_store
            .resolve_cli_cursor(
                "bot_1",
                "claude-agent-sdk",
                "claude-sonnet-4-5",
                0,
                sys_v1,
                &messages_turn2,
            )
            .unwrap();
        assert_eq!(
            res,
            CliCursorResolution::Resume {
                cli_session_id: "sess_alpha".to_owned(),
                delta_start_index: 3,
            }
        );

        // 2. Switching model_id invalidates & deletes cursor -> Seed.
        let model_changed = turn_store
            .resolve_cli_cursor(
                "bot_1",
                "claude-agent-sdk",
                "claude-opus-4-5",
                0,
                sys_v1,
                &messages_turn2,
            )
            .unwrap();
        assert_eq!(model_changed, CliCursorResolution::Seed);
        assert!(
            turn_store
                .get_cli_cursor("bot_1", "claude-agent-sdk", 0)
                .unwrap()
                .is_none()
        );

        // Re-save cursor to test prompt-change invalidation.
        let prefix_hash = compute_cli_cursor_prefix_hash(
            "claude-agent-sdk",
            "claude-sonnet-4-5",
            sys_v1,
            &messages_turn1,
        );
        turn_store
            .upsert_cli_cursor(CliCursorRecord {
                bot_id: "bot_1".to_owned(),
                adapter: "claude-agent-sdk".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "sess_beta".to_owned(),
                synced_message_count: messages_turn1.len() as u32,
                prefix_hash,
                updated_at: 3_000,
            })
            .unwrap();

        // 3. System prompt changed -> Seed & deleted.
        let prompt_changed = turn_store
            .resolve_cli_cursor(
                "bot_1",
                "claude-agent-sdk",
                "claude-sonnet-4-5",
                0,
                "<soul>\nUpdated soul.\n</soul>",
                &messages_turn2,
            )
            .unwrap();
        assert_eq!(prompt_changed, CliCursorResolution::Seed);

        // 4. Compaction epoch bump deletes prior epoch cursors atomically.
        let prefix_hash = compute_cli_cursor_prefix_hash(
            "codex-app-server",
            "gpt-5-codex",
            sys_v1,
            &messages_turn1,
        );
        turn_store
            .upsert_cli_cursor(CliCursorRecord {
                bot_id: "bot_1".to_owned(),
                adapter: "codex-app-server".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "thread_1".to_owned(),
                synced_message_count: messages_turn1.len() as u32,
                prefix_hash,
                updated_at: 4_000,
            })
            .unwrap();
        turn_store
            .commit_compaction_checkpoint(
                CompactionMirrorRecord {
                    bot_id: "bot_1".to_owned(),
                    compaction_epoch: 1,
                    summary: "Compacted".to_owned(),
                    constraints: Vec::new(),
                    compacted_through_seq: 2,
                    tainted: false,
                    updated_at: 5_000,
                },
                None,
            )
            .unwrap();
        assert!(
            turn_store
                .get_cli_cursor("bot_1", "codex-app-server", 0)
                .unwrap()
                .is_none()
        );

        bot_store.close();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

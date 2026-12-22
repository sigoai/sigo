use super::{
    BotConversationItem, BotSummary, BrainMessage, CliCursorRecord, CliCursorResolution,
    CompactionMirrorRecord, InsertUserTurnInput, InsertUserTurnOutcome, StoreError,
    TurnMessageRecord, TurnRecord, TurnStore, Value, append_conversation_item_tx,
    append_turn_message_tx, compute_cli_cursor_prefix_hash, map_item_row, map_turn_row,
    query_bot_by_id, query_compaction_mirror, query_turn_by_id, query_turn_by_op, truncate_preview,
};
use rusqlite::{OptionalExtension, params};

impl TurnStore {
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
        if !cursor.cli_session_id.is_empty()
            && synced > 0
            && let Some(synced_messages) = messages.get(..synced)
        {
            let expected =
                compute_cli_cursor_prefix_hash(adapter, model_id, system_prompt, synced_messages);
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
}

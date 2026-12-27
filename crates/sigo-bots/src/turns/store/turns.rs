use super::machine::load_conversation_state_conn;
use super::{
    BotConversationItem, BotSummary, BrainMessage, CliCursorRecord, CliCursorResolution,
    CompactionMirrorRecord, EarlierTurn, InsertQuietTurnInput, InsertUserTurnInput,
    InsertUserTurnOutcome, QuietTurnOutcome, StoreError, TurnMessageRecord, TurnRecord, TurnStore,
    Value, append_conversation_item_tx, append_turn_message_tx, compute_cli_cursor_prefix_hash,
    map_item_row, map_turn_row, query_bot_by_id, query_compaction_mirror, query_turn_by_id,
    query_turn_by_op, truncate_preview,
};
use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{
    BotId, ConversationId, ConversationItemId, ModelId, OperationId, TaskId, TurnId,
};

/// [`crate::turn_machine::BotDurableState::context_tainted`] of the stored conversation.
pub(crate) fn context_tainted_conn(conn: &Connection, bot_id: &BotId) -> Result<bool, StoreError> {
    Ok(
        load_conversation_state_conn(conn, &ConversationId::owner(bot_id), "")?
            .is_some_and(|state| state.context_tainted()),
    )
}

impl TurnStore {
    pub async fn get_turn(&self, turn_id: &TurnId) -> Result<Option<TurnRecord>, StoreError> {
        let id = turn_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_turn_by_id(conn, &id))
            .await
    }

    pub(crate) async fn get_turn_by_operation_id(
        &self,
        conversation: &ConversationId,
        operation_id: &OperationId,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let (conversation, op) = (conversation.clone(), operation_id.clone());
        self.sqlite
            .read_async(move |conn| query_turn_by_op(conn, &conversation, &op))
            .await
    }

    pub async fn get_running_or_parked_turn(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let conversation = ConversationId::owner(bot_id);
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                        started_at, finished_at, steering_count, parked_card_id,
                        parked_call_id, prompt_text, updated_at, conversation_id
                 FROM bot_turns
                 WHERE conversation_id = ?1 AND status IN ('running', 'compacting', 'parked_decision')
                 ORDER BY started_at DESC
                 LIMIT 1",
                    params![conversation.as_str()],
                    map_turn_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    pub async fn find_user_item_for_turn(
        &self,
        conversation: &ConversationId,
        turn_id: &TurnId,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let conversation = conversation.clone();
        let turn_id = turn_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id
                 FROM bot_conversation_items
                 WHERE conversation_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                 ORDER BY seq ASC LIMIT 1",
                    params![conversation.as_str(), turn_id.as_str()],
                    map_item_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    pub async fn find_item_by_id(
        &self,
        bot_id: &BotId,
        item_id: &ConversationItemId,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        let conversation = ConversationId::owner(bot_id);
        let item_id = item_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id
                 FROM bot_conversation_items
                 WHERE conversation_id = ?1 AND id = ?2
                 LIMIT 1",
                    params![conversation.as_str(), item_id.as_str()],
                    map_item_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    /// Atomically inserts a user turn (idempotent on `operation_id`), appends its `user_message`
    /// item, updates the conversation preview/seq/read_seq, and handles steering + monotonic taint latch.
    pub async fn insert_user_turn_and_message(
        &self,
        input: InsertUserTurnInput,
    ) -> Result<super::UserTurnAdmission, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let Some(bot) = query_bot_by_id(&tx, &input.bot_id)? else {
                    return Ok(super::UserTurnAdmission::Unavailable);
                };

                let conversation = input.conversation_id;
                if let Some(existing_turn) = query_turn_by_op(&tx, &conversation, &input.operation_id)? {
                    let existing_item = tx
                        .query_row(
                            "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at, conversation_id
                         FROM bot_conversation_items
                         WHERE conversation_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                         ORDER BY seq ASC LIMIT 1",
                            params![conversation.as_str(), existing_turn.id.as_str()],
                            map_item_row,
                        )
                        .optional()?;
                    if let Some(item) = existing_item {
                        let steered = serde_json::from_str::<Value>(&item.payload_json)
                            .ok()
                            .and_then(|v| v.get("steered").and_then(Value::as_bool))
                            .unwrap_or(false);
                        tx.commit()?;
                        return Ok(super::UserTurnAdmission::Accepted(Box::new(InsertUserTurnOutcome {
                            replayed: true,
                            turn: existing_turn,
                            user_item: item,
                            bot,
                            steered,
                        })));
                    }
                }

                let outside = conversation != ConversationId::owner(&input.bot_id);
                if outside && !tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_conversations WHERE id = ?1 AND bot_id = ?2 AND ended = 0 AND kind = 'outside')",
                    [conversation.as_str(), input.bot_id.as_str()], |row| row.get::<_, bool>(0)
                )? {
                    return Ok(super::UserTurnAdmission::Unavailable);
                }
                // SIGO-1339 replaces the single slot with per-conversation admission.
                // Keep the existing owner steering path within its own conversation.
                if let Some(active) = tx.query_row(
                    "SELECT id FROM bot_turns
                     WHERE bot_id = ?1 AND status IN ('running', 'compacting', 'parked_decision')
                       AND (?2 OR conversation_id != bot_id) LIMIT 1",
                    params![input.bot_id.as_str(), outside], |row| row_id(row, 0)
                ).optional()? {
                    return Ok(super::UserTurnAdmission::Busy(active));
                }
                let effective_tainted = outside || input.tainted || context_tainted_conn(&tx, &input.bot_id)?;

                tx.execute(
                    "INSERT INTO bot_turns (
                    id, bot_id, conversation_id, operation_id, kind, status, tainted, taint_source,
                    started_at, finished_at, steering_count, parked_card_id, parked_call_id,
                    prompt_text, updated_at
                 ) VALUES (?1, ?2, ?8, ?3, 'user', 'running', ?4, ?5, ?6, NULL, 0, NULL, NULL, ?7, ?6)",
                    params![
                        input.turn_id.as_str(),
                        input.bot_id.as_str(),
                        input.operation_id.as_str(),
                        i32::from(effective_tainted),
                        input.taint_source,
                        input.now_ms,
                        input.prompt_text,
                        conversation.as_str(),
                    ],
                )?;

                let steered = input.steered_turn_id.is_some();
                if let Some(ref active_turn_id) = input.steered_turn_id {
                    tx.execute(
                        "UPDATE bot_turns
                     SET steering_count = steering_count + 1,
                         tainted = CASE WHEN ?1 != 0 THEN 1 ELSE tainted END,
                         updated_at = ?2
                     WHERE id = ?3 AND conversation_id = ?4",
                        params![
                            i32::from(effective_tainted),
                            input.now_ms,
                            active_turn_id.as_str(),
                            conversation.as_str()
                        ],
                    )?;
                }

                let mut payload = serde_json::json!({
                    "kind": "user_message",
                    "turnId": input.turn_id,
                    "text": input.display_text,
                    "source": input.source,
                });
                if let Some(obj) = payload.as_object_mut() {
                    if let Some(speaker) = input.speaker {
                        obj.insert("speaker".to_owned(), Value::String(speaker));
                    }
                    if let Some(quote) = input.quote {
                        obj.insert("quote".to_owned(), Value::String(quote));
                    }
                    if steered {
                        obj.insert("steered".to_owned(), Value::Bool(true));
                    }
                    if let Some(ref card_id) = input.reply_to_card_id {
                        obj.insert(
                            "replyToCardId".to_owned(),
                            Value::String(card_id.to_string()),
                        );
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
                Ok(super::UserTurnAdmission::Accepted(Box::new(InsertUserTurnOutcome {
                    replayed: false,
                    turn,
                    user_item,
                    bot: updated_bot,
                    steered,
                })))
            })
            .await
    }

    /// Only the Bot conversation can hold up Task review.
    pub(crate) async fn is_through_with(
        &self,
        bot: &BotId,
        task: &TaskId,
    ) -> Result<bool, StoreError> {
        let (conversation, task) = (ConversationId::owner(bot), task.clone());
        self.sqlite
            .read_async(move |conn| {
                Ok(conn.query_row(
                    "SELECT NOT EXISTS (SELECT 1 FROM bot_turns
                         WHERE conversation_id = ?1 AND status IN ('running', 'compacting', 'parked_decision'))
                     AND NOT EXISTS (SELECT 1 FROM bot_decision_cards
                         WHERE conversation_id = ?1 AND status = 'pending'
                           AND json_extract(payload_json, '$.taskId') = ?2)",
                    [conversation.as_str(), task.as_str()],
                    |row| row.get(0),
                )?)
            })
            .await
    }

    /// Inserts a turn that adds no message to the conversation: a retry, or a wake-up.
    ///
    /// The `operation_id` starts one turn at most, also after a restart.
    pub async fn insert_quiet_turn(
        &self,
        input: InsertQuietTurnInput,
    ) -> Result<QuietTurnOutcome, StoreError> {
        let insert = move |conn: &mut Connection| {
            let tx = conn.transaction()?;
            let InsertQuietTurnInput {
                bot_id,
                turn_id,
                operation_id,
                kind,
                prompt_text,
                tainted,
                only_when_idle,
                now_ms,
            } = input;
            if query_bot_by_id(&tx, &bot_id)?.is_none() {
                return Ok(QuietTurnOutcome::NoBot);
            }
            let conversation = ConversationId::owner(&bot_id);
            if let Some(turn) = query_turn_by_op(&tx, &conversation, &operation_id)? {
                return Ok(QuietTurnOutcome::InsertedBefore(
                    match turn.status.as_str() {
                        "running" | "compacting" => EarlierTurn::Runs,
                        "interrupted" => EarlierTurn::Interrupted,
                        _ => EarlierTurn::Over,
                    },
                ));
            }
            let busy: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM bot_turns
                     WHERE bot_id = ?1 AND status IN ('running', 'compacting'))",
                [bot_id.as_str()],
                |row| row.get(0),
            )?;
            if only_when_idle && busy {
                return Ok(QuietTurnOutcome::Busy);
            }
            let effective_tainted = tainted || context_tainted_conn(&tx, &bot_id)?;
            tx.execute(
                "INSERT INTO bot_turns (
                    id, bot_id, conversation_id, operation_id, kind, status, tainted, taint_source,
                    started_at, finished_at, steering_count, parked_card_id, parked_call_id,
                    prompt_text, updated_at
                 ) VALUES (?1, ?2, ?2, ?3, ?4, 'running', ?5, NULL, ?6, NULL, 0, NULL, NULL, ?7, ?6)",
                params![
                    turn_id.as_str(),
                    bot_id.as_str(),
                    operation_id.as_str(),
                    kind,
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
            let turn = query_turn_by_id(&tx, &turn_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("turn missing after insert"))
            })?;
            tx.commit()?;
            Ok(QuietTurnOutcome::Inserted(Box::new(turn)))
        };
        self.sqlite.write_async(insert).await
    }

    /// Monotonically latches `tainted = 1` on an active/parked turn.
    pub async fn mark_turn_tainted(
        &self,
        turn_id: &TurnId,
        taint_source: Option<&str>,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let turn_id = turn_id.to_owned();
        let taint_source = taint_source.map(ToOwned::to_owned);
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE bot_turns
                 SET tainted = 1,
                     taint_source = COALESCE(taint_source, ?1),
                     updated_at = ?2
                 WHERE id = ?3",
                    params![taint_source, now_ms, turn_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    pub async fn set_turn_status(
        &self,
        turn_id: &TurnId,
        status: &str,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let turn_id = turn_id.to_owned();
        let status = status.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE bot_turns SET status = ?1, updated_at = ?2 WHERE id = ?3",
                    params![status, now_ms, turn_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }

    pub async fn mark_bot_read(
        &self,
        bot_id: &BotId,
        conversation_id: &ConversationId,
        read_seq: u32,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let conversation_id = conversation_id.clone();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let changed = tx.execute(
                    "UPDATE bot_conversations
                     SET read_seq = MAX(read_seq, MIN(last_message_seq, ?1)) WHERE id = ?2 AND bot_id = ?3",
                    params![read_seq, conversation_id.as_str(), bot_id.as_str()],
                )?;
                if changed == 0 {
                    return Ok(None);
                }
                if conversation_id == ConversationId::owner(&bot_id) {
                    tx.execute(
                        "UPDATE bot_bots SET updated_at = ?1 WHERE id = ?2",
                        params![now_ms, bot_id.as_str()],
                    )?;
                }
                let bot = query_bot_by_id(&tx, &bot_id)?;
                tx.commit()?;
                Ok(bot)
            })
            .await
    }

    pub async fn get_compaction_mirror(
        &self,
        bot_id: &BotId,
    ) -> Result<Option<CompactionMirrorRecord>, StoreError> {
        self.get_conversation_mirror(&ConversationId::owner(bot_id))
            .await
    }

    pub async fn get_conversation_mirror(
        &self,
        conversation: &ConversationId,
    ) -> Result<Option<CompactionMirrorRecord>, StoreError> {
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| query_compaction_mirror(conn, &conversation))
            .await
    }

    pub async fn list_turn_messages(
        &self,
        conversation: &ConversationId,
        turn_id: &TurnId,
    ) -> Result<Vec<TurnMessageRecord>, StoreError> {
        let conversation = conversation.clone();
        let turn_id = turn_id.to_owned();
        self.sqlite.read_async(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at
                 FROM bot_turn_messages
                 WHERE conversation_id = ?1 AND turn_id = ?2
                 ORDER BY seq ASC",
            )?;
            let rows = stmt.query_map(params![conversation.as_str(), turn_id.as_str()], |r| {
                Ok(TurnMessageRecord {
                    id: row_id(r, 0)?,
                    bot_id: row_id(r, 1)?,
                    turn_id: row_id(r, 2)?,
                    seq: r.get(3)?,
                    role: r.get(4)?,
                    tool_name: r.get(5)?,
                    tool_call_id: row_optional_id(r, 6)?,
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
        }).await
    }

    pub async fn get_cli_cursor(
        &self,
        bot_id: &BotId,
        adapter: &str,
        compaction_epoch: u32,
    ) -> Result<Option<CliCursorRecord>, StoreError> {
        let bot_id = bot_id.to_owned();
        let adapter = adapter.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT bot_id, adapter, compaction_epoch, cli_session_id,
                        synced_message_count, prefix_hash, updated_at
                 FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND adapter = ?2 AND compaction_epoch = ?3",
                    params![
                        ConversationId::owner(&bot_id).as_str(),
                        adapter,
                        compaction_epoch
                    ],
                    |r| {
                        Ok(CliCursorRecord {
                            bot_id: row_id(r, 0)?,
                            adapter: r.get(1)?,
                            compaction_epoch: r.get(2)?,
                            cli_session_id: row_id(r, 3)?,
                            synced_message_count: r.get(4)?,
                            prefix_hash: r.get(5)?,
                            updated_at: r.get(6)?,
                        })
                    },
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    /// Resolves whether a durable SQLite CLI session cursor exists for `(conversation_id, adapter,
    /// compaction_epoch)` and matches `(model_id, system_prompt, messages[..synced_message_count])`.
    /// Stale or mismatched cursors are deleted so the caller cleanly re-seeds a fresh session.
    pub async fn resolve_cli_cursor(
        &self,
        bot_id: &BotId,
        adapter: &str,
        model_id: &ModelId,
        compaction_epoch: u32,
        system_prompt: &str,
        messages: &[BrainMessage],
    ) -> Result<CliCursorResolution, StoreError> {
        let Some(cursor) = self
            .get_cli_cursor(bot_id, adapter, compaction_epoch)
            .await?
        else {
            return Ok(CliCursorResolution::Seed);
        };
        let synced = cursor.synced_message_count as usize;
        if synced > 0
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
        self.delete_cli_cursor(bot_id, adapter).await?;
        Ok(CliCursorResolution::Seed)
    }

    pub async fn upsert_cli_cursor(&self, cursor: CliCursorRecord) -> Result<(), StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                // Purge cursors belonging to other adapters or superseded compaction epochs for this Bot.
                tx.execute(
                    "DELETE FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND (adapter != ?2 OR compaction_epoch != ?3)",
                    params![
                        ConversationId::owner(&cursor.bot_id).as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch
                    ],
                )?;
                tx.execute(
                    "INSERT INTO bot_cli_cursors (
                    bot_id, conversation_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at
                 ) VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (conversation_id, adapter, compaction_epoch) DO UPDATE SET
                    cli_session_id = excluded.cli_session_id,
                    synced_message_count = excluded.synced_message_count,
                    prefix_hash = excluded.prefix_hash,
                    updated_at = excluded.updated_at",
                    params![
                        cursor.bot_id.as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch,
                        cursor.cli_session_id.as_str(),
                        cursor.synced_message_count,
                        cursor.prefix_hash,
                        cursor.updated_at,
                    ],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    pub async fn delete_cli_cursor(&self, bot_id: &BotId, adapter: &str) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let adapter = adapter.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1 AND adapter = ?2",
                    params![ConversationId::owner(&bot_id).as_str(), adapter],
                )?;
                Ok(())
            })
            .await
    }

    pub async fn delete_all_cli_cursors_for_bot(&self, bot_id: &BotId) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1",
                    params![ConversationId::owner(&bot_id).as_str()],
                )?;
                Ok(())
            })
            .await
    }
}

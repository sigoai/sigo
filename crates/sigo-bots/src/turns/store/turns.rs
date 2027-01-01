use super::helpers::{append_item_with_id_tx, name_attachments_tx};
use super::machine::load_main_state;
use super::slots::{SlotGroup, StartedBy, must_wait};
use super::waits::{held, name_item_tx, wait_tx};
use super::{
    BotConversationItem, BotSummary, BrainMessage, CliCursorRecord, CliCursorResolution,
    CliSessionBasis, CompactionMirrorRecord, EarlierTurn, InsertQuietTurnInput,
    InsertUserTurnInput, InsertUserTurnOutcome, QuietTurnOutcome, StoreError, TurnMessageRecord,
    TurnRecord, TurnStore, Value, append_turn_message_tx, compute_cli_cursor_prefix_hash,
    map_item_row, map_turn_row, query_bot_by_id, query_compaction_mirror, query_turn_by_id,
    query_turn_by_op, truncate_preview,
};
use crate::attachments::{
    PicturesSeen, attach_tx, named_attachments, preview_of_names, take_along_tx,
};
use crate::turns::{
    reply::TurnReply,
    taint::{QUOTED_MESSAGE, sha256_hex},
};
use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{row_id, row_optional_id};
use sigo_types::id::{
    AttachmentId, BotId, ConversationId, ConversationItemId, OperationId, TaskId, TurnId,
};

/// [`crate::turn_machine::BotDurableState::context_tainted`] of the stored conversation.
pub(crate) fn context_tainted_conn(conn: &Connection, bot_id: &BotId) -> Result<bool, StoreError> {
    Ok(load_main_state(conn, bot_id)?.is_some_and(|state| state.context_tainted()))
}

/// A steered operation owns an item but no second turn. Keep operation IDs private and
/// distinguish equal operations in different conversations, including after restart.
/// See [`TurnStore::insert_unanswered_message`].
pub(crate) struct UnansweredMessage {
    pub bot: BotId,
    pub conversation: ConversationId,
    pub operation: OperationId,
    pub turn: TurnId,
    pub source: crate::MessageSource,
    pub speaker: Option<String>,
    pub skipped: Vec<crate::SkippedAttachment>,
    pub now_ms: i64,
}

fn message_id(
    conversation: &ConversationId,
    op: &OperationId,
) -> Result<ConversationItemId, StoreError> {
    let key = serde_json::to_vec(&(conversation, op)).map_err(std::io::Error::other)?;
    Ok(format!("item_{}", sha256_hex(&key))
        .parse()
        .map_err(std::io::Error::other)?)
}

fn replay(
    conn: &Connection,
    bot: BotSummary,
    conversation: &ConversationId,
    op: &OperationId,
) -> Result<Option<InsertUserTurnOutcome>, StoreError> {
    let item_id = message_id(conversation, op)?;
    let turn = query_turn_by_op(conn, conversation, op)?;
    let item = conn.query_row(
        &format!("SELECT {} FROM bot_conversation_items WHERE conversation_id = ?1 AND bot_id = ?2 AND kind IN ('user_message', 'canceled_message')
           AND (id = ?3 OR turn_id = ?4) ORDER BY id = ?3 DESC, seq LIMIT 1", crate::store::item_columns()),
        params![conversation.as_str(), bot.id.as_str(), item_id.as_str(), turn.as_ref().map(|t| t.id.as_str())], map_item_row,
    ).optional()?;
    let Some(item) = item else {
        return Ok(None);
    };
    let Some(turn_id) = &item.turn_id else {
        return Ok(None);
    };
    let Some(turn) = query_turn_by_id(conn, turn_id)? else {
        return Ok(None);
    };
    let steered = serde_json::from_str::<Value>(&item.payload_json)
        .is_ok_and(|v| v.get("steered").and_then(Value::as_bool) == Some(true));
    Ok(Some(InsertUserTurnOutcome {
        reset: None,
        replayed: true,
        turn,
        user_item: item,
        bot,
        steered,
    }))
}

fn conversation_at(
    tx: &Connection,
    bot: &BotId,
    place: &super::QuietPlace,
    now_ms: i64,
) -> Result<ConversationId, StoreError> {
    match place {
        super::QuietPlace::Main => Ok(crate::store::main_conversation(tx, bot)?),
        super::QuietPlace::There(id) => Ok(id.clone()),
        super::QuietPlace::Task(task) => super::open_task_tx(tx, bot, task, now_ms),
    }
}

/// The turn that a wake-up or a judgement started. Before a Task had a conversation it ran in Main.
pub(crate) fn wake_turn(
    conn: &Connection,
    bot: &BotId,
    operation: &OperationId,
) -> Result<Option<TurnRecord>, StoreError> {
    let id: Option<TurnId> = conn
        .query_row(
            "SELECT id FROM bot_turns WHERE bot_id = ?1 AND operation_id = ?2
               AND kind IN ('wake', 'judge')",
            [bot.as_str(), operation.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?;
    match id {
        Some(id) => query_turn_by_id(conn, &id),
        None => Ok(None),
    }
}

pub(in crate::turns) fn insert_quiet_turn_tx(
    tx: &Connection,
    input: InsertQuietTurnInput,
    status: crate::turn_machine::TurnStatus,
) -> Result<TurnRecord, StoreError> {
    let InsertQuietTurnInput {
        bot_id,
        place,
        turn_id,
        operation_id,
        kind,
        prompt_text,
        item,
        attachments,
        tainted,
        reply,
        now_ms,
        ..
    } = input;
    let conversation = conversation_at(tx, &bot_id, &place, now_ms)?;
    let effective_tainted = tainted
        || super::machine::load_conversation_state_conn(tx, &conversation, "")?
            .is_some_and(|state| state.context_tainted());
    tx.execute(
        "INSERT INTO bot_turns (
            id, bot_id, conversation_id, operation_id, kind, status, tainted, taint_source,
            started_at, finished_at, steering_count, parked_card_id, parked_call_id,
            prompt_text, updated_at, reply
         ) VALUES (?1, ?2, ?9, ?3, ?4, ?8, ?5, NULL, ?6, NULL, 0, NULL, NULL, ?7, ?6, ?10)",
        params![
            turn_id.as_str(),
            bot_id.as_str(),
            operation_id.as_str(),
            kind,
            i32::from(effective_tainted),
            now_ms,
            prompt_text,
            status.as_str(),
            conversation.as_str(),
            reply,
        ],
    )?;
    append_turn_message_tx(
        tx,
        &bot_id,
        &turn_id,
        "user",
        None,
        None,
        &prompt_text,
        effective_tainted,
        now_ms,
    )?;
    name_attachments_tx(tx, &turn_id, &attachments)?;
    if let Some(item) = &item {
        name_item_tx(tx, &turn_id, item, now_ms)?;
    }
    query_turn_by_id(tx, &turn_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("turn missing after insert")))
}

impl TurnStore {
    /// A CLI can have side effects of its own. Once disabled or consumed, the retry
    /// stays disabled even if a later step uses HTTP.
    pub async fn record_model_step(&self, turn: &TurnId, http: bool) -> Result<(), StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                // From here on the work of the turn can have begun, and a crash no longer undoes its start.
                tx.execute(
                    "UPDATE bot_turn_waits SET state = 'started' WHERE turn_id = ?1",
                    [turn.as_str()],
                )?;
                tx.execute(
                    "UPDATE bot_turns SET model_retry = ?2
                 WHERE id = ?1 AND status = 'running'
                   AND (model_retry IS NULL OR (model_retry = 1 AND ?2 = 0))",
                    params![turn.as_str(), http],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn quiet_routine(&self, turn: &TurnId) -> Result<bool, StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE bot_turns SET reply = 'silent'
                WHERE id = ?1 AND status = 'running' AND kind = 'routine' AND steering_count = 0",
                    [turn.as_str()],
                )? == 1)
            })
            .await
    }

    /// `false` when the turn no longer has to say whether it answers.
    pub(crate) async fn decide_reply(
        &self,
        turn: &TurnId,
        reply: TurnReply,
    ) -> Result<bool, StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE bot_turns SET reply = ?2
                     WHERE id = ?1 AND status = 'running' AND reply = 'undecided'",
                    params![turn.as_str(), reply],
                )? == 1)
            })
            .await
    }

    pub(crate) async fn has_unfinished_turns(&self, bot: &BotId) -> Result<bool, StoreError> {
        let bot = bot.clone();
        self.sqlite.read_async(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM bot_turns WHERE bot_id = ?1 AND status IN ('queued', 'running', 'compacting'))",
                [bot.as_str()], |row| row.get(0),
            )?)
        }).await
    }

    pub(crate) async fn waiting_turns(&self, bot: &BotId) -> Result<Vec<TurnId>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn
                    .prepare("SELECT id FROM bot_turns WHERE bot_id = ?1 AND status = 'queued'")?;
                Ok(stmt
                    .query_map([bot.as_str()], |row| row_id(row, 0))?
                    .collect::<Result<_, _>>()?)
            })
            .await
    }

    pub(crate) async fn waiting_bots(&self) -> Result<Vec<BotId>, StoreError> {
        self.sqlite
            .read_async(move |conn| {
                let mut stmt =
                    conn.prepare("SELECT DISTINCT bot_id FROM bot_turns WHERE status = 'queued'")?;
                Ok(stmt
                    .query_map([], |row| row_id(row, 0))?
                    .collect::<Result<_, _>>()?)
            })
            .await
    }

    pub async fn get_turn(&self, turn_id: &TurnId) -> Result<Option<TurnRecord>, StoreError> {
        let id = turn_id.to_owned();
        self.sqlite
            .read_async(move |conn| query_turn_by_id(conn, &id))
            .await
    }

    pub(crate) async fn replay_message(
        &self,
        bot: BotSummary,
        conversation: &ConversationId,
        op: &OperationId,
    ) -> Result<Option<InsertUserTurnOutcome>, StoreError> {
        let (conversation, op) = (conversation.clone(), op.clone());
        self.sqlite
            .read_async(move |conn| replay(conn, bot, &conversation, &op))
            .await
    }

    pub(crate) async fn wake_turn(
        &self,
        bot: &BotId,
        operation: &OperationId,
    ) -> Result<Option<TurnRecord>, StoreError> {
        let (bot, operation) = (bot.clone(), operation.clone());
        self.sqlite
            .read_async(move |conn| wake_turn(conn, &bot, &operation))
            .await
    }

    /// Ends a turn that Sigo started with the decision it just made. `false` when it is a turn of the
    /// owner, or when the owner joined it and has to be answered.
    pub(crate) async fn end_with_decision(&self, turn: &TurnId) -> Result<bool, StoreError> {
        let turn = turn.clone();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE bot_turns SET reply = 'silent'
                     WHERE id = ?1 AND status = 'running' AND kind IN ('wake', 'judge')
                       AND steering_count = 0",
                    [turn.as_str()],
                )? == 1)
            })
            .await
    }

    #[cfg(test)]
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
        let bot = bot_id.clone();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT id, bot_id, operation_id, kind, status, tainted, taint_source,
                        started_at, finished_at, steering_count, parked_card_id,
                        parked_call_id, prompt_text, updated_at, conversation_id, reply
                 FROM bot_turns
                 WHERE conversation_id = (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND scope = 'main') AND status IN ('running', 'compacting', 'parked_decision')
                 ORDER BY started_at DESC
                 LIMIT 1",
                    params![bot.as_str()],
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
                    &format!(
                        "SELECT {} FROM bot_conversation_items
                 WHERE conversation_id = ?1 AND turn_id = ?2 AND kind = 'user_message'
                 ORDER BY seq ASC LIMIT 1",
                        crate::store::item_columns()
                    ),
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
        let bot = bot_id.clone();
        let item_id = item_id.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    &format!(
                        "SELECT {} FROM bot_conversation_items
                 WHERE conversation_id IN (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND scope IN ('main', 'side', 'task')) AND id = ?2
                 LIMIT 1",
                        crate::store::item_columns()
                    ),
                    params![bot.as_str(), item_id.as_str()],
                    map_item_row,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await
    }

    /// Adds a message that no model is asked about: nothing of it arrived, and the owner has to see why.
    /// Its turn is over from the start. `None` when it is there already, or the conversation is not.
    pub(crate) async fn insert_unanswered_message(
        &self,
        message: UnansweredMessage,
    ) -> Result<Option<BotConversationItem>, StoreError> {
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let UnansweredMessage {
                    bot,
                    conversation,
                    operation,
                    turn,
                    source,
                    speaker,
                    skipped,
                    now_ms,
                } = message;
                let is_open: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM bot_conversations
                         WHERE id = ?1 AND bot_id = ?2 AND ended = 0)
                     AND NOT EXISTS (SELECT 1 FROM bot_turns
                         WHERE conversation_id = ?1 AND operation_id = ?3)",
                    [conversation.as_str(), bot.as_str(), operation.as_str()],
                    |row| row.get(0),
                )?;
                if !is_open {
                    return Ok(None);
                }
                tx.execute(
                    "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status,
                         tainted, started_at, finished_at, steering_count, prompt_text, updated_at)
                     VALUES (?1, ?2, ?3, ?4, 'user', 'done', 0, ?5, ?5, 0, '', ?5)",
                    params![
                        turn.as_str(),
                        bot.as_str(),
                        conversation.as_str(),
                        operation.as_str(),
                        now_ms,
                    ],
                )?;
                let names: Vec<_> = skipped.iter().map(|one| one.name.as_str()).collect();
                let preview = truncate_preview(&names.join(", "), 160);
                let mut payload = serde_json::json!({
                    "kind": "user_message",
                    "turnId": turn,
                    "text": "",
                    "source": source,
                    "skippedAttachments": skipped,
                });
                if let (Some(speaker), Some(fields)) = (speaker, payload.as_object_mut()) {
                    fields.insert("speaker".to_owned(), Value::String(speaker));
                }
                let (item, _) = append_item_with_id_tx(
                    &tx,
                    &bot,
                    "user_message",
                    Some(&turn),
                    &payload,
                    now_ms,
                    Some(&preview),
                    true,
                    &message_id(&conversation, &operation)?,
                )?;
                tx.commit()?;
                Ok(Some(item))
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

                let opens_side = matches!(input.opens, Some(super::OpenedConversation::Side));
                // A first message that is sent again belongs to the conversation it created.
                let conversation = match super::side::opened_by(&tx, &input.bot_id, &input.operation_id)? {
                    Some(earlier) if opens_side => earlier,
                    _ => input.conversation_id,
                };
                if let Some(outcome) = replay(&tx, bot.clone(), &conversation, &input.operation_id)? {
                    return Ok(super::UserTurnAdmission::Accepted(Box::new(outcome)));
                }

                let blocked = match input.unanswerable {
                    super::Unanswerable::Refuse if bot.status != "active" => {
                        return Ok(super::UserTurnAdmission::Paused(bot.name));
                    }
                    super::Unanswerable::Refuse => None,
                    super::Unanswerable::Wait(_) if bot.status != "active" => {
                        Some(crate::records::WaitReason::Paused)
                    }
                    super::Unanswerable::Wait(reason) => reason,
                };
                let routine = input.opens.as_ref().and_then(super::OpenedConversation::routine);
                if let Some(context) = routine {
                    tx.execute("INSERT INTO bot_conversations(id,bot_id,kind,scope,routine_context,webhook_verified) VALUES (?1,?2,'owner','routine',?3,?4)",
                       params![conversation.as_str(), input.bot_id.as_str(),context.text,context.webhook_verified])?;
                }
                if opens_side && super::side::open_tx(
                    &tx, &input.bot_id, &conversation, &input.operation_id,
                    (!input.tainted).then_some(input.display_text.as_str()), input.now_ms,
                )?.is_none() {
                    return Ok(super::UserTurnAdmission::WrongConversation);
                }
                // A new message brings an archived conversation back into the list.
                tx.execute(
                    "UPDATE bot_conversations SET archived_at = NULL WHERE id = ?1 AND bot_id = ?2 AND archived_at IS NOT NULL",
                    [conversation.as_str(), input.bot_id.as_str()],
                )?;
                let Some(kind) = tx.query_row(
                    "SELECT kind, access_level, scope, webhook_verified FROM bot_conversations
                     WHERE id = ?1 AND bot_id = ?2 AND ended = 0",
                    [conversation.as_str(), input.bot_id.as_str()], |row| super::machine::conversation_kind(row, 0)
                ).optional()? else {
                    return Ok(super::UserTurnAdmission::Unavailable);
                };
                let outside = kind.is_outside();
                let reset = if outside {
                    super::outside::expire_idle_tx(&tx, &input.bot_id, &conversation, input.now_ms)?
                } else { None };
                // A turn that asks the owner about old messages takes no new one, which would wait with them.
                let active: Option<(TurnId, bool)> = tx.query_row(
                    concat!("SELECT t.id, t.status = 'queued' AND ", held!("t"), " FROM bot_turns t
                     WHERE t.conversation_id = ?1 AND t.status IN ('running', 'compacting', 'queued')
                       AND NOT EXISTS (SELECT 1 FROM bot_turn_waits a
                           WHERE a.turn_id = t.id AND a.state = 'asks' AND t.status = 'queued')
                     ORDER BY t.status = 'queued', t.rowid LIMIT 1"),
                    [conversation.as_str()], |row| Ok((row_id(row, 0)?, row.get(1)?)),
                ).optional()?;
                let joined = active.is_some();
                let joins_wait = active.as_ref().is_some_and(|(_, held)| *held);
                let steered = joined && !joins_wait;
                let turn_id = active.map_or(input.turn_id, |(id, _)| id);
                if let Some(main) = &input.staged_in && !outside {
                    take_along_tx(&tx, main, &conversation, &input.attachments.ids)?;
                }
                let ids = serde_json::json!(
                    input.attachments.ids.iter().map(AttachmentId::as_str).collect::<Vec<_>>()
                );
                let attachments = named_attachments(&tx, &conversation, &ids.to_string())?;
                // What another message brought is as untrusted as its words.
                let quotes_one = attachments.iter().any(|one| one.quoted);
                let taint_source = input
                    .taint_source
                    .or_else(|| quotes_one.then(|| QUOTED_MESSAGE.to_owned()));
                let effective_tainted = kind.always_tainted() || input.tainted || quotes_one ||
                    super::machine::load_conversation_state_conn(&tx, &conversation, "")?
                        .is_some_and(|state| state.context_tainted());

                if joined {
                    let now: TurnReply = tx.query_row(
                        "SELECT reply FROM bot_turns WHERE id = ?1", [turn_id.as_str()], |row| row.get(0),
                    )?;
                    tx.execute(
                        "UPDATE bot_turns SET steering_count = steering_count + 1,
                         tainted = MAX(tainted, ?1), taint_source = COALESCE(taint_source, ?2), updated_at = ?3, reply = ?6
                         WHERE id = ?4 AND conversation_id = ?5",
                        params![effective_tainted, taint_source, input.now_ms, turn_id.as_str(), conversation.as_str(), now.joined_by(input.reply)],
                    )?;
                } else {
                    // A Routine hit is refused while any turn waits, and asks again.
                    let by = if outside || routine.is_some() { StartedBy::Others } else { StartedBy::Owner };
                    let queued = blocked.is_some() || match SlotGroup::of(kind) {
                        Some(group) => must_wait(&tx, &input.bot_id, group, by)?,
                        None => false,
                    };
                    if routine.is_some() && (queued || !sigo_routines::admit_turn_tx(
                        &tx, &input.bot_id, &turn_id, input.now_ms,
                        |previous, replace| super::routine::parked_decision(&tx, &input.bot_id, previous, replace, input.now_ms),
                    )?) {
                        return Ok(super::UserTurnAdmission::AtCapacity);
                    }
                tx.execute(
                    "INSERT INTO bot_turns (
                    id, bot_id, conversation_id, operation_id, kind, status, tainted, taint_source,
                    started_at, finished_at, steering_count, parked_card_id, parked_call_id,
                    prompt_text, updated_at, reply
                 ) VALUES (?1, ?2, ?8, ?3, ?11, ?9, ?4, ?5, ?6, NULL, 0, NULL, NULL, ?7, ?6, ?10)",
                    params![
                        turn_id.as_str(),
                        input.bot_id.as_str(),
                        input.operation_id.as_str(),
                        i32::from(effective_tainted),
                        taint_source,
                        input.now_ms,
                        input.prompt_text,
                        conversation.as_str(),
                        if queued { "queued" } else { "running" },
                        input.reply,
                        if routine.is_some() { "routine" } else { "user" },
                    ],
                )?;
                    if let Some(reason) = &blocked {
                        wait_tx(&tx, &turn_id, reason, input.now_ms)?;
                    }

                }
                let item_id = message_id(&conversation, &input.operation_id)?;
                if !attach_tx(&tx, &conversation, &item_id, &input.attachments.ids)? {
                    return Ok(super::UserTurnAdmission::UnknownAttachment);
                }
                let mut payload = serde_json::json!({
                    "kind": "user_message",
                    "turnId": turn_id,
                    "text": input.display_text,
                    "source": input.source,
                });
                if let Some(obj) = payload.as_object_mut() {
                    // The device that sent it knows its message by this, also when the answer was lost.
                    if matches!(input.source, crate::MessageSource::TrustedDevice) {
                        obj.insert(
                            "operationId".to_owned(),
                            Value::String(input.operation_id.to_string()),
                        );
                    }
                    if let Some(speaker) = input.speaker {
                        obj.insert("speaker".to_owned(), Value::String(speaker));
                    }
                    if let Some(quote) = input.quote {
                        obj.insert("quote".to_owned(), Value::String(quote));
                    }
                    if !input.attachments.skipped.is_empty() {
                        obj.insert(
                            "skippedAttachments".to_owned(),
                            serde_json::json!(input.attachments.skipped),
                        );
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
                let preview = if input.display_text.is_empty() {
                    preview_of_names(&attachments)
                } else {
                    input.display_text
                };
                let preview = truncate_preview(&preview, 160);
                let (user_item, updated_bot) = append_item_with_id_tx(
                    &tx,
                    &input.bot_id,
                    "user_message",
                    Some(&turn_id),
                    &payload,
                    input.now_ms,
                    Some(&preview),
                    true,
                    &item_id,
                )?;

                let prompt = if kind.read_or_propose() {
                    format!("Message {}\n{}", user_item.seq, input.prompt_text)
                } else {
                    input.prompt_text
                };
                append_turn_message_tx(
                    &tx,
                    &input.bot_id,
                    &turn_id,
                    "user",
                    None,
                    None,
                    &prompt,
                    effective_tainted,
                    input.now_ms,
                )?;
                name_attachments_tx(&tx, &turn_id, &input.attachments)?;
                let wanted_at = input.wanted_at.map_or(input.now_ms, |at| at.min(input.now_ms));
                name_item_tx(&tx, &turn_id, &item_id, wanted_at)?;

                let turn = query_turn_by_id(&tx, &turn_id)?.ok_or_else(|| {
                    StoreError::Io(std::io::Error::other("turn missing after insert"))
                })?;
                tx.commit()?;
                Ok(super::UserTurnAdmission::Accepted(Box::new(InsertUserTurnOutcome {
                    reset,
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
        let (bot, task) = (bot.clone(), task.clone());
        self.sqlite
            .read_async(move |conn| {
                Ok(conn.query_row(
                    "SELECT NOT EXISTS (SELECT 1 FROM bot_turns
                         WHERE conversation_id = (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND task_id = ?2)
                           AND status IN ('running', 'compacting', 'parked_decision', 'queued')
                           AND NOT EXISTS (SELECT 1 FROM bot_turn_waits w
                               WHERE w.turn_id = bot_turns.id AND w.state IN ('blocked', 'asks')
                                 AND bot_turns.status = 'queued'))
                     AND NOT EXISTS (SELECT 1 FROM bot_decision_cards
                         WHERE scope_id = ?1 AND status = 'pending'
                           AND (json_extract(payload_json, '$.taskId') = ?2 OR conversation_id =
                                (SELECT id FROM bot_conversations WHERE bot_id = ?1 AND task_id = ?2)))",
                    [bot.as_str(), task.as_str()],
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
            let bot_id = &input.bot_id;
            let only_when_idle = input.only_when_idle;
            let Some(bot) = query_bot_by_id(&tx, bot_id)? else {
                return Ok(QuietTurnOutcome::NoBot);
            };
            if only_when_idle && bot.status != "active" {
                return Ok(QuietTurnOutcome::Busy);
            }
            if let super::QuietPlace::There(id) = &input.place {
                // The owner may have deleted it.
                let kind = super::machine::kind_if_there(&tx, bot_id, id)?;
                if !kind.is_some_and(crate::ConversationKind::owner_talks) {
                    return Ok(QuietTurnOutcome::NoBot);
                }
            }
            let conversation = conversation_at(&tx, bot_id, &input.place, input.now_ms)?;
            let earlier = match query_turn_by_op(&tx, &conversation, &input.operation_id)? {
                None if matches!(input.place, super::QuietPlace::Task(_)) => {
                    wake_turn(&tx, bot_id, &input.operation_id)?
                }
                earlier => earlier,
            };
            if let Some(turn) = earlier {
                return Ok(QuietTurnOutcome::InsertedBefore(
                    match turn.status.as_str() {
                        "running" | "compacting" => EarlierTurn::Runs,
                        "interrupted" => EarlierTurn::Interrupted,
                        _ => EarlierTurn::Over,
                    },
                ));
            }
            let busy: bool = tx.query_row(
                concat!(
                    "SELECT EXISTS (SELECT 1 FROM bot_turns t
                         WHERE t.conversation_id = ?1 AND (t.status IN ('running', 'compacting')
                             OR (t.status = 'queued' AND NOT ",
                    held!("t"),
                    ")))"
                ),
                [conversation.as_str()],
                |row| row.get(0),
            )?;
            let kind = super::machine::kind_for(&tx, bot_id, &conversation)?;
            let no_slot = match SlotGroup::of(kind) {
                Some(group) => must_wait(&tx, bot_id, group, StartedBy::Owner)?,
                None => false,
            };
            if only_when_idle && (busy || no_slot) {
                return Ok(QuietTurnOutcome::Busy);
            }
            let status = if busy || no_slot || bot.status != "active" {
                crate::turn_machine::TurnStatus::Queued
            } else {
                crate::turn_machine::TurnStatus::Running
            };
            let turn = insert_quiet_turn_tx(&tx, input, status)?;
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
                if super::machine::kind_for(&tx, &bot_id, &conversation_id)? == crate::ConversationKind::MAIN {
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
        let bot = bot_id.clone();
        self.sqlite
            .read_async(move |conn| {
                let Some(main) = crate::store::main_conversation(conn, &bot).optional()? else {
                    return Ok(None);
                };
                query_compaction_mirror(conn, &main)
            })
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
                "SELECT id, bot_id, turn_id, seq, role, tool_name, tool_call_id, content, tainted, created_at,
                        attachment_ids, skipped_attachments
                 FROM bot_turn_messages
                 WHERE conversation_id = ?1 AND turn_id = ?2
                 ORDER BY seq ASC",
            )?;
            let rows = stmt.query_map(params![conversation.as_str(), turn_id.as_str()], |r| {
                Ok((TurnMessageRecord {
                    id: row_id(r, 0)?,
                    bot_id: row_id(r, 1)?,
                    turn_id: row_id(r, 2)?,
                    seq: r.get(3)?,
                    role: r.get(4)?,
                    tool_name: r.get(5)?,
                    tool_call_id: row_optional_id(r, 6)?,
                    content: r.get(7)?,
                    attachments: Vec::new(),
                    skipped_attachments: Vec::new(),
                    tainted: r.get::<_, i32>(8)? != 0,
                    created_at: r.get(9)?,
                }, r.get::<_, String>(10)?, r.get::<_, String>(11)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (mut message, ids, skipped) = row?;
                message.attachments = named_attachments(conn, &conversation, &ids)?;
                message.skipped_attachments =
                    serde_json::from_str(&skipped).map_err(std::io::Error::other)?;
                out.push(message);
            }
            Ok(out)
        }).await
    }

    pub async fn get_cli_cursor(
        &self,
        conversation: &ConversationId,
        adapter: &str,
        compaction_epoch: u32,
    ) -> Result<Option<CliCursorRecord>, StoreError> {
        let conversation = conversation.clone();
        let adapter = adapter.to_owned();
        self.sqlite
            .read_async(move |conn| {
                conn.query_row(
                    "SELECT bot_id, adapter, compaction_epoch, cli_session_id,
                        synced_message_count, prefix_hash, updated_at
                 FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND adapter = ?2 AND compaction_epoch = ?3",
                    params![conversation.as_str(), adapter, compaction_epoch],
                    |r| {
                        Ok(CliCursorRecord {
                            conversation_id: conversation.clone(),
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
    /// compaction_epoch)` and matches `(basis, messages[..synced_message_count])`.
    /// Stale or mismatched cursors are deleted so the caller cleanly re-seeds a fresh session.
    pub(crate) async fn resolve_cli_cursor(
        &self,
        conversation: &ConversationId,
        compaction_epoch: u32,
        basis: CliSessionBasis<'_>,
        messages: &[BrainMessage],
    ) -> Result<CliCursorResolution, StoreError> {
        let Some(cursor) = self
            .get_cli_cursor(conversation, basis.adapter, compaction_epoch)
            .await?
        else {
            return Ok(CliCursorResolution::Seed);
        };
        let synced = cursor.synced_message_count as usize;
        if synced > 0
            && let Some(synced_messages) = messages.get(..synced)
        {
            let expected = compute_cli_cursor_prefix_hash(basis, synced_messages);
            if expected == cursor.prefix_hash {
                return Ok(CliCursorResolution::Resume {
                    cli_session_id: cursor.cli_session_id,
                    delta_start_index: synced,
                });
            }
        }
        // Model or tools changed, system prompt edited, or transcript rewound/diverged: purge stale cursor.
        self.delete_cli_cursor(conversation, basis.adapter).await?;
        Ok(CliCursorResolution::Seed)
    }

    /// Does nothing when a picture that the session may hold was removed meanwhile. The next turn
    /// then starts a new session.
    pub(crate) async fn upsert_cli_cursor(
        &self,
        cursor: CliCursorRecord,
        pictures: PicturesSeen,
    ) -> Result<(), StoreError> {
        self.sqlite
            .write_async(move |conn| {
                if !pictures.still_there() {
                    return Ok(());
                }
                let tx = conn.transaction()?;
                // Purge cursors belonging to other adapters or superseded compaction epochs for this conversation.
                tx.execute(
                    "DELETE FROM bot_cli_cursors
                 WHERE conversation_id = ?1 AND (adapter != ?2 OR compaction_epoch != ?3)",
                    params![
                        cursor.conversation_id.as_str(),
                        cursor.adapter,
                        cursor.compaction_epoch
                    ],
                )?;
                tx.execute(
                    "INSERT INTO bot_cli_cursors (
                    bot_id, conversation_id, adapter, compaction_epoch, cli_session_id,
                    synced_message_count, prefix_hash, updated_at
                 ) VALUES (?1, ?8, ?2, ?3, ?4, ?5, ?6, ?7)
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
                        cursor.conversation_id.as_str(),
                    ],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await
    }

    pub async fn delete_cli_cursor(
        &self,
        conversation: &ConversationId,
        adapter: &str,
    ) -> Result<(), StoreError> {
        let conversation = conversation.clone();
        let adapter = adapter.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1 AND adapter = ?2",
                    params![conversation.as_str(), adapter],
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
                    "DELETE FROM bot_cli_cursors WHERE bot_id = ?1",
                    params![bot_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }
}

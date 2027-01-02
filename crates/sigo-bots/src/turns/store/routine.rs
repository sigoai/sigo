use rusqlite::{OptionalExtension, Transaction, params};
use sigo_store::StoreError;
use sigo_types::id::{BotId, TurnId};

pub(super) fn parked_decision(
    tx: &Transaction<'_>,
    bot: &BotId,
    turn: &TurnId,
    replace: bool,
    now: i64,
) -> Result<bool, StoreError> {
    let pending = super::TurnStore::awaits_decision(tx, bot, turn)?;
    if pending && replace {
        tx.execute("UPDATE bot_decision_cards SET status='superseded', version=version+1,
            stale_reason='A newer Routine hit started.', updated_at=?1, settled_at=?1
            WHERE status='pending' AND conversation_id = (SELECT conversation_id FROM bot_turns WHERE id=?2)",
            params![now,turn.as_str()])?;
        tx.execute("UPDATE bot_turns SET status='aborted',finished_at=?1,updated_at=?1,parked_card_id=NULL,parked_call_id=NULL
            WHERE id=?2",params![now,turn.as_str()])?;
        super::recompute_needs_you_count_tx(tx, bot, now)?;
    }
    Ok(pending)
}

impl super::TurnStore {
    /// A transferred transcript retains the item and its turn ID even without a live turn.
    pub fn routine_report(
        db: &rusqlite::Connection,
        bot: &BotId,
        conversation: &sigo_types::id::ConversationId,
        turn: &TurnId,
    ) -> Result<String, StoreError> {
        Ok(db.query_row(
            "SELECT json_extract(i.payload_json, '$.parts[0].text')
             FROM bot_conversation_items i JOIN bot_conversations c ON c.id = i.conversation_id
             WHERE c.scope = 'routine' AND c.bot_id = ?1 AND i.bot_id = ?1
               AND i.conversation_id = ?2 AND i.turn_id = ?3 AND i.kind = 'assistant_message'
               AND json_extract(i.payload_json, '$.parts[0].kind') = 'text'
             ORDER BY i.seq DESC LIMIT 1",
            params![bot.as_str(), conversation.as_str(), turn.as_str()],
            |row| row.get(0),
        )?)
    }

    pub fn awaits_decision(
        db: &rusqlite::Connection,
        bot: &BotId,
        turn: &TurnId,
    ) -> Result<bool, StoreError> {
        Ok(db.query_row("SELECT EXISTS (
        SELECT 1 FROM bot_turns t JOIN bot_decision_cards d ON d.id = t.parked_card_id AND d.conversation_id = t.conversation_id
        WHERE t.id = ?1 AND t.bot_id = ?2 AND t.status = 'parked_decision' AND d.status = 'pending'
    )", params![turn.as_str(),bot.as_str()],|row| row.get::<_,bool>(0))?)
    }

    /// The initial instructions are the first user item. A second one is
    /// owner participation, even when it steers an existing turn.
    pub fn remove_routine_conversation_tx(
        tx: &Transaction<'_>,
        conversation: &sigo_types::id::ConversationId,
        deleting: bool,
    ) -> Result<bool, StoreError> {
        if !deleting && tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM bot_decision_cards WHERE conversation_id=?1 AND status='pending')
                 OR EXISTS (SELECT 1 FROM bot_conversation_items WHERE conversation_id=?1 AND kind='user_message' LIMIT 1 OFFSET 1)",
            [conversation.as_str()],|row| row.get::<_,bool>(0)
        )? {
            return Ok(false);
        }
        let removed = tx
            .query_row(
                "DELETE FROM bot_conversations WHERE id=?1 AND scope='routine' RETURNING bot_id",
                [conversation.as_str()],
                |row| sigo_store::row_id::<BotId>(row, 0),
            )
            .optional()?;
        if deleting && let Some(bot) = removed {
            crate::store::sync_bot_task_counts_tx(tx, &bot)?;
        }
        Ok(true)
    }
}

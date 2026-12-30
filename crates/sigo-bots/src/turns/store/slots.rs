//! The four slots of a Bot, and the line of turns that wait for one (ADR-0105, ADR-0116). Main
//! has a slot of its own. Every other conversation shares three, and a turn that finds them taken
//! waits in `bot_turns` as `queued`.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, TurnId};

use super::{TurnRecord, TurnStore, query_turn_by_id};
use crate::records::TurnWait;

/// One of the four slots belongs to Main, even while it is idle.
const MAX_CONCURRENT_TURNS: u32 = 4;
const SHARED_SLOTS: u32 = MAX_CONCURRENT_TURNS - 1;

/// The turns of every conversation but Main, over `bot_turns t` and `bot_conversations c`.
const SHARED: &str = "bot_turns t JOIN bot_conversations c ON c.id = t.conversation_id \
     WHERE t.bot_id = ?1 AND c.scope IS NOT 'main'";

/// A turn that a message of the owner started: any turn of a conversation with the owner but the
/// first turn of a Routine hit, which a restart can put back into the line.
const BY_OWNER: &str = "(c.kind = 'owner' AND t.kind <> 'routine')";

/// Whether a turn that waits is the one of its conversation that starts next: none runs there, and
/// none waited there before it. A conversation has one running turn at most.
const NEXT_THERE: &str = "NOT EXISTS (SELECT 1 FROM bot_turns o \
     WHERE o.conversation_id = t.conversation_id AND (o.status IN ('running', 'compacting') \
        OR (o.status = 'queued' AND o.rowid < t.rowid)))";

/// Who a turn that asks for a shared slot was started by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StartedBy {
    Owner,
    /// Other people in an Outside conversation, or a Routine hit.
    Others,
}

pub(super) fn owner_idle(conn: &Connection, bot: &BotId) -> Result<bool, StoreError> {
    Ok(!conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM bot_turns t JOIN bot_conversations c ON c.id = t.conversation_id WHERE t.bot_id = ?1 AND c.scope = 'main' AND t.status IN ('running','compacting'))",
        [bot.as_str()], |row| row.get::<_, bool>(0),
    )?)
}

pub(super) fn shared_slots(conn: &Connection, bot: &BotId) -> Result<u32, StoreError> {
    let used: u32 = conn.query_row(
        &format!("SELECT COUNT(*) FROM {SHARED} AND t.status IN ('running', 'compacting')"),
        [bot.as_str()],
        |row| row.get(0),
    )?;
    Ok(SHARED_SLOTS.saturating_sub(used))
}

/// Whether a new turn of a conversation other than Main has to wait: no shared slot is free, or a
/// turn that goes before it waits already. A turn of the owner goes before the turns of others, so
/// only another turn of the owner holds it up. A turn that waits for its own conversation holds up
/// no other one.
pub(super) fn must_wait(conn: &Connection, bot: &BotId, by: StartedBy) -> Result<bool, StoreError> {
    if shared_slots(conn, bot)? == 0 {
        return Ok(true);
    }
    let ahead = match by {
        StartedBy::Owner => format!("AND {BY_OWNER}"),
        StartedBy::Others => String::new(),
    };
    Ok(conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM {SHARED} AND t.status = 'queued' AND {NEXT_THERE} {ahead})"),
        [bot.as_str()],
        |row| row.get(0),
    )?)
}

/// What the turn of each Side conversation waits for, while the shared slots are taken. A turn
/// that waits for something else, such as a Bot that is paused, is not in it.
fn waits_conn(
    conn: &Connection,
    bot: &BotId,
) -> Result<HashMap<ConversationId, TurnWait>, StoreError> {
    let (owner, outside): (u32, u32) = conn.query_row(
        &format!(
            "SELECT COALESCE(SUM(c.kind = 'owner'), 0), COALESCE(SUM(c.kind <> 'owner'), 0)
             FROM {SHARED} AND t.status IN ('running', 'compacting')"
        ),
        [bot.as_str()],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if owner + outside < SHARED_SLOTS {
        return Ok(HashMap::new());
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT t.conversation_id, t.id FROM {SHARED} AND c.scope = 'side' AND t.status = 'queued'
           AND {NEXT_THERE}"
    ))?;
    let rows = stmt.query_map([bot.as_str()], |row| {
        Ok((row_id::<ConversationId>(row, 0)?, row_id::<TurnId>(row, 1)?))
    })?;
    let mut waits = HashMap::new();
    for row in rows {
        let (conversation, turn_id) = row?;
        waits.insert(
            conversation,
            TurnWait {
                turn_id,
                busy_owner_conversations: owner,
                busy_outside_conversations: outside,
            },
        );
    }
    Ok(waits)
}

/// Says of each listed conversation whether its turn waits for a shared slot.
pub(super) fn add_waits(
    conn: &Connection,
    bot: &BotId,
    listed: &mut [crate::records::BotConversationSummary],
) -> Result<(), StoreError> {
    let mut waits = waits_conn(conn, bot)?;
    for conversation in listed {
        conversation.waiting_turn = waits.remove(&conversation.id);
    }
    Ok(())
}

impl TurnStore {
    /// Starts the turns that waited longest, as many as there are free slots. A turn that a
    /// message of the owner started goes before the turns of Outside conversations and before a
    /// Routine turn; each of the two groups starts in the order it arrived, also where two turns
    /// read the same clock. Of one conversation only the turn that is next there starts, and only
    /// when no other one runs in it.
    pub async fn claim_waiting(
        &self,
        bot: &BotId,
        now: i64,
    ) -> Result<Vec<TurnRecord>, StoreError> {
        let bot = bot.clone();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let slots = shared_slots(&tx, &bot)?;
            let owner_idle = owner_idle(&tx, &bot)?;
            let mut ids: Vec<TurnId> = {
                let mut stmt = tx.prepare(&format!(
                    "SELECT t.id FROM bot_turns t JOIN bot_bots b ON b.id = t.bot_id
                     JOIN bot_conversations c ON c.id = t.conversation_id
                     WHERE t.bot_id = ?1 AND b.status = 'active' AND c.ended = 0 AND t.status = 'queued' AND c.scope IS NOT 'main'
                       AND {NEXT_THERE}
                     ORDER BY {BY_OWNER} DESC, t.rowid LIMIT ?2"))?;
                stmt.query_map(params![bot.as_str(), slots], |row| row_id(row, 0))?.collect::<Result<_, _>>()?
            };
            if owner_idle {
                let owner = tx.query_row(
                    "SELECT t.id FROM bot_turns t JOIN bot_bots b ON b.id = t.bot_id JOIN bot_conversations c ON c.id = t.conversation_id WHERE t.bot_id = ?1 AND c.scope = 'main'
                     AND b.status = 'active' AND t.status = 'queued' ORDER BY t.rowid LIMIT 1",
                    [bot.as_str()], |row| row_id(row, 0),
                ).optional()?;
                ids.extend(owner);
            }
            let mut turns = Vec::new();
            for id in ids {
                tx.execute("UPDATE bot_turns SET status = 'running', started_at = ?1, updated_at = ?1 WHERE id = ?2", params![now, id.as_str()])?;
                turns.extend(query_turn_by_id(&tx, &id)?);
            }
            tx.commit()?;
            Ok(turns)
        }).await
    }

    /// The Side conversations in which a turn waits to start.
    pub(crate) async fn side_conversations_in_line(
        &self,
        bot: &BotId,
    ) -> Result<Vec<ConversationId>, StoreError> {
        let bot = bot.clone();
        self.sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(&format!(
                    "SELECT DISTINCT t.conversation_id FROM {SHARED} AND c.scope = 'side'
                       AND t.status = 'queued'"
                ))?;
                let rows = stmt.query_map([bot.as_str()], |row| row_id(row, 0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await
    }
}

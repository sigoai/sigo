//! What the tools of a Bot gave back, in a migration bundle, so that a moved Bot still finds it
//! (ADR-0133). The turns stay behind, so on the new computer all of it counts as text from outside.

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, ToolCallId, TurnId};

/// The Service keeps a bundle of at most 10 MiB for a computer that is offline, and a direct move takes
/// 16 MiB. What was said goes first. The results take the room that it leaves below this, the newest
/// ones first, so that they never make a Bot too large to move.
const ROOM_FOR_TEXT: usize = 6 * 1024 * 1024;
const MOST: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedToolSummary {
    pub conversation_id: ConversationId,
    pub call_id: ToolCallId,
    pub turn_id: TurnId,
    pub tool_name: String,
    pub summary: String,
    pub created_at: i64,
}

impl MovedToolSummary {
    pub(super) fn read_all(conn: &Connection, bot: &BotId) -> Result<Vec<Self>, StoreError> {
        let said: i64 = conn.query_row(
            "SELECT COALESCE(SUM(octet_length(payload_json)), 0) FROM bot_conversation_items
             WHERE bot_id = ?1",
            [bot.as_str()],
            |row| row.get(0),
        )?;
        let said = usize::try_from(said).unwrap_or(usize::MAX);
        Self::read_up_to(conn, bot, ROOM_FOR_TEXT.saturating_sub(said).min(MOST))
    }

    fn read_up_to(conn: &Connection, bot: &BotId, room: usize) -> Result<Vec<Self>, StoreError> {
        let mut stmt = conn.prepare(
            "SELECT conversation_id, call_id, turn_id, tool_name, summary, created_at
             FROM bot_tool_summaries WHERE bot_id = ?1 ORDER BY created_at DESC, rowid DESC",
        )?;
        let mut rows = stmt.query([bot.as_str()])?;
        let (mut moved, mut left) = (Vec::new(), room);
        while let Some(row) = rows.next()? {
            let summary: String = row.get(4)?;
            let Some(rest) = left.checked_sub(summary.len()) else {
                break;
            };
            left = rest;
            moved.push(Self {
                conversation_id: row_id(row, 0)?,
                call_id: row_id(row, 1)?,
                turn_id: row_id(row, 2)?,
                tool_name: row.get(3)?,
                summary,
                created_at: row.get(5)?,
            });
        }
        Ok(moved)
    }

    /// Only into a conversation of `bot` with its owner, which the bundle has brought before.
    pub(super) fn restore(&self, tx: &Connection, bot: &BotId) -> Result<(), StoreError> {
        let added = tx.execute(
            "INSERT INTO bot_tool_summaries
                (bot_id, conversation_id, call_id, turn_id, tool_name, summary, created_at)
             SELECT bot_id, id, ?3, ?4, ?5, ?6, ?7 FROM bot_conversations
             WHERE bot_id = ?1 AND id = ?2 AND kind = 'owner'",
            params![
                bot.as_str(),
                self.conversation_id.as_str(),
                self.call_id.as_str(),
                self.turn_id.as_str(),
                self.tool_name,
                self.summary,
                self.created_at,
            ],
        )?;
        if added == 1 {
            Ok(())
        } else {
            let unknown = "A tool result belongs to no conversation of this Bot with its owner.";
            Err(StoreError::Io(std::io::Error::other(unknown)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_results_move_when_not_all_of_them_fit() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bot_tool_summaries (bot_id, conversation_id, call_id, turn_id, tool_name,
                summary, created_at);
             INSERT INTO bot_tool_summaries VALUES
                ('bot_1', 'main', 'old', 'turn_1', 'web', '12345', 1),
                ('bot_1', 'main', 'new', 'turn_2', 'web', '12345', 3),
                ('bot_1', 'main', 'middle', 'turn_1', 'web', '12345', 2);",
        )
        .unwrap();
        let bot = "bot_1".parse().unwrap();
        let calls = |room| {
            let moved = MovedToolSummary::read_up_to(&conn, &bot, room).unwrap();
            let calls = moved.into_iter().map(|one| one.call_id.into_inner());
            calls.collect::<Vec<_>>()
        };
        assert_eq!(calls(14), ["new", "middle"]);
        assert_eq!(calls(15), ["new", "middle", "old"]);
        assert_eq!(calls(0).len(), 0);
    }
}

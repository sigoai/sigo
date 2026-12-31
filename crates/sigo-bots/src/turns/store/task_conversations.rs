//! Task conversations: what happens to a Task, and what the owner and the Bot say about it
//! (ADR-0116). Sigo starts one when a Task is assigned to a Bot.

use rusqlite::{Connection, OptionalExtension, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConversationId, TaskId};

/// A Task conversation, and where the owner asked for the Task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TaskConversation {
    pub id: ConversationId,
    /// `None` when nobody asked in a conversation, or when that one was deleted.
    pub asked_in: Option<ConversationId>,
}

pub(crate) fn of_task(
    conn: &Connection,
    bot: &BotId,
    task: &TaskId,
) -> Result<Option<TaskConversation>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT c.id, (SELECT o.id FROM bot_conversations o WHERE o.id = c.asked_in)
             FROM bot_conversations c
             WHERE c.bot_id = ?1 AND c.task_id = ?2 AND c.scope = 'task'",
            [bot.as_str(), task.as_str()],
            |row| {
                Ok(TaskConversation {
                    id: row_id(row, 0)?,
                    asked_in: sigo_store::row_optional_id(row, 1)?,
                })
            },
        )
        .optional()?)
}

/// The conversation of `bot` about `task`, which is made when there is none.
pub(crate) fn open_task_tx(
    tx: &Connection,
    bot: &BotId,
    task: &TaskId,
    now_ms: i64,
) -> Result<ConversationId, StoreError> {
    if let Some(known) = of_task(tx, bot, task)? {
        return Ok(known.id);
    }
    let id: ConversationId = format!("conversation_{}", uuid::Uuid::new_v4().simple())
        .parse()
        .map_err(std::io::Error::other)?;
    tx.execute(
        "INSERT INTO bot_conversations (id, bot_id, kind, scope, task_id, last_activity_at)
         VALUES (?1, ?2, 'owner', 'task', ?3, ?4)",
        params![id.as_str(), bot.as_str(), task.as_str(), now_ms],
    )?;
    Ok(id)
}

/// Keeps in which conversation the owner asked for `task`.
pub(crate) fn asked_in_tx(
    tx: &Connection,
    bot: &BotId,
    task: &TaskId,
    conversation: &ConversationId,
) -> Result<(), StoreError> {
    tx.execute(
        "UPDATE bot_conversations SET asked_in = ?3
         WHERE bot_id = ?1 AND task_id = ?2 AND scope = 'task'",
        [bot.as_str(), task.as_str(), conversation.as_str()],
    )?;
    Ok(())
}

/// Gives every open Task of a Bot its conversation: the ones from before there were any.
pub(crate) fn open_missing_tx(tx: &Connection, now_ms: i64) -> Result<(), StoreError> {
    let missing = tx
        .prepare(
            "SELECT t.assignee_bot, t.id FROM task_tasks t JOIN bot_bots b ON b.id = t.assignee_bot
             WHERE t.outcome = 'open' AND NOT EXISTS (SELECT 1 FROM bot_conversations c
                 WHERE c.bot_id = t.assignee_bot AND c.task_id = t.id)",
        )?
        .query_map([], |row| Ok((row_id(row, 0)?, row_id(row, 1)?)))?
        .collect::<rusqlite::Result<Vec<(BotId, TaskId)>>>()?;
    for (bot, task) in missing {
        open_task_tx(tx, &bot, &task, now_ms)?;
    }
    Ok(())
}

/// The Task that a conversation is about. `None` for every other conversation.
pub(crate) fn task_of(
    conn: &Connection,
    conversation: &ConversationId,
) -> Result<Option<TaskId>, StoreError> {
    let task: Option<Option<TaskId>> = conn
        .query_row(
            "SELECT task_id FROM bot_conversations WHERE id = ?1",
            [conversation.as_str()],
            |row| sigo_store::row_optional_id(row, 0),
        )
        .optional()?;
    Ok(task.flatten())
}

impl super::TurnStore {
    pub(crate) async fn task_of_conversation(
        &self,
        conversation: &ConversationId,
    ) -> Result<Option<TaskId>, StoreError> {
        let conversation = conversation.clone();
        self.sqlite
            .read_async(move |conn| task_of(conn, &conversation))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_open_task_from_before_gets_one_conversation_and_a_closed_one_gets_none() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bot_bots (id);
             CREATE TABLE task_tasks (id, assignee_bot, outcome);
             CREATE TABLE bot_conversations (id, bot_id, kind, scope, task_id, asked_in, last_activity_at);
             INSERT INTO bot_bots VALUES ('iris');
             INSERT INTO task_tasks VALUES ('open', 'iris', 'open'), ('done', 'iris', 'accepted'),
                 ('mine', NULL, 'open');",
        )
        .unwrap();
        open_missing_tx(&conn, 1).unwrap();
        open_missing_tx(&conn, 2).unwrap();
        let mut stmt = conn
            .prepare("SELECT task_id FROM bot_conversations")
            .unwrap();
        let tasks: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(tasks, ["open"]);
        let (bot, task) = (BotId::from_static("iris"), TaskId::from_static("open"));
        let known = of_task(&conn, &bot, &task).unwrap().unwrap();
        assert_eq!(task_of(&conn, &known.id).unwrap(), Some(task));
    }
}

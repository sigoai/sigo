use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;
use sigo_types::id::{ConversationId, DecisionCardId, TurnId};

use super::ReplyOf;
use crate::{
    GroupReply,
    account::App,
    groups::UNFINISHED,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SavedGroup {
    pub id: String,
    pub chat: ChatId,
    pub name: String,
    pub state: String,
    pub access: String,
    pub question: Option<DecisionCardId>,
    pub warned: bool,
    pub model_blocked: bool,
    pub paused_at: Option<i64>,
    pub limited_at: Option<i64>,
    pub threads: Vec<SavedThread>,
    /// Who may go on without a mention, and in which thread.
    pub people: Vec<(ThreadId, PersonId)>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SavedThread {
    pub id: ConversationId,
    pub chat_thread: Option<ThreadId>,
    pub turns: Vec<Turn>,
    pub replies: Vec<(ChatId, MessageId)>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Turn {
    pub id: TurnId,
    pub event: EventId,
    pub original_chat: ChatId,
    pub message: MessageId,
    pub created: i64,
    pub reply: Option<String>,
    pub parts: Option<String>,
    pub next: u32,
    pub sent: bool,
}

pub(super) fn export(
    conn: &Connection,
    account: &str,
    app: App,
    reply_of: &ReplyOf<'_>,
) -> Result<Vec<SavedGroup>, StoreError> {
    let mut query = conn.prepare(
        "SELECT id,chat,name,state,access,question,warned,model_blocked,paused_at,limited_at
        FROM chatapp_groups WHERE account_id=?1 ORDER BY id",
    )?;
    let mut groups = query
        .query_map([account], |r| {
            Ok(SavedGroup {
                id: r.get(0)?,
                chat: r.get(1)?,
                name: r.get(2)?,
                state: r.get(3)?,
                access: r.get(4)?,
                question: sigo_store::row_optional_id(r, 5)?,
                warned: r.get(6)?,
                model_blocked: r.get(7)?,
                paused_at: r.get(8)?,
                limited_at: r.get(9)?,
                threads: Vec::new(),
                people: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for group in &mut groups {
        group.people = conn
            .prepare(
                "SELECT chat_thread,person FROM chatapp_thread_people WHERE group_id=?1
                 ORDER BY chat_thread,person",
            )?
            .query_map([&group.id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut query = conn
            .prepare("SELECT id,chat_thread FROM chatapp_threads WHERE group_id=?1 ORDER BY id")?;
        group.threads = query
            .query_map([&group.id], |r| {
                Ok(SavedThread {
                    id: sigo_store::row_id(r, 0)?,
                    chat_thread: r.get(1)?,
                    turns: Vec::new(),
                    replies: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        for thread in &mut group.threads {
            let mut turns = conn.prepare(
                "SELECT turn,event,original_chat,message,created,reply,parts,next_part,sent
                FROM chatapp_group_turns WHERE thread=?1 ORDER BY rowid",
            )?;
            thread.turns = turns
                .query_map([thread.id.as_str()], |r| {
                    Ok(Turn {
                        id: sigo_store::row_id(r, 0)?,
                        event: r.get(1)?,
                        original_chat: r.get(2)?,
                        message: r.get(3)?,
                        created: r.get(4)?,
                        reply: r.get(5)?,
                        parts: r.get(6)?,
                        next: r.get(7)?,
                        sent: r.get(8)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            for turn in &mut thread.turns {
                if turn.sent || turn.parts.is_some() || turn.reply.is_some() {
                    continue;
                }
                // A transfer retains history, but the destination does not reconstruct settled turn
                // rows, so what the group is still to hear goes along.
                match reply_of(&thread.id, &turn.id)? {
                    GroupReply::Undecided | GroupReply::Replying => {}
                    GroupReply::Replied(text) if !text.is_empty() => turn.reply = Some(text),
                    GroupReply::Unfinished => {
                        let parts = serde_json::to_string(&[app.plain(UNFINISHED)]);
                        turn.parts = Some(parts.map_err(|_| rusqlite::Error::InvalidQuery)?);
                    }
                    GroupReply::Replied(_) | GroupReply::Silent | GroupReply::Stopped => {
                        turn.sent = true;
                    }
                }
            }
            let mut replies=conn.prepare("SELECT chat,message FROM chatapp_group_replies WHERE thread=?1 ORDER BY chat,message")?;
            thread.replies = replies
                .query_map([thread.id.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
        }
    }
    Ok(groups)
}

pub(super) fn import(
    conn: &Connection,
    account: &str,
    groups: &[SavedGroup],
) -> Result<(), StoreError> {
    for group in groups {
        if uuid::Uuid::parse_str(&group.id).is_err()
            || group.name.trim().is_empty()
            || group.name.encode_utf16().count() > 160
            || (group.state != "allowed"
                && (!group.threads.is_empty()
                    || !group.people.is_empty()
                    || group.access != "answer_only"))
        {
            return Err(rusqlite::Error::InvalidQuery.into());
        }
        conn.execute("INSERT INTO chatapp_groups(id,account_id,chat,name,state,access,question,warned,model_blocked,paused_at,limited_at)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![
            group.id,account,group.chat,group.name,group.state,group.access,group.question.as_ref().map(DecisionCardId::as_str),group.warned,
            group.model_blocked,group.paused_at,group.limited_at])?;
        for (thread, person) in &group.people {
            conn.execute(
                "INSERT INTO chatapp_thread_people(group_id,chat_thread,person) VALUES(?1,?2,?3)",
                params![group.id, thread, person],
            )?;
        }
        for thread in &group.threads {
            conn.execute(
                "INSERT INTO chatapp_threads(id,group_id,chat_thread) VALUES(?1,?2,?3)",
                params![thread.id.as_str(), group.id, thread.chat_thread],
            )?;
            for turn in &thread.turns {
                conn.execute("INSERT INTO chatapp_group_turns(thread,event,turn,original_chat,message,created,reply,parts,next_part,sent)
                    VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![thread.id.as_str(),turn.event,turn.id.as_str(),turn.original_chat,
                    turn.message,turn.created,turn.reply,turn.parts,turn.next,turn.sent])?;
            }
            for (chat, message) in &thread.replies {
                conn.execute(
                    "INSERT INTO chatapp_group_replies(thread,chat,message) VALUES(?1,?2,?3)",
                    params![thread.id.as_str(), chat, message],
                )?;
            }
        }
    }
    Ok(())
}

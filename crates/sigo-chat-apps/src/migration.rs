//! The chat accounts of a Bot in its migration bundle (ADR-0030).
//!
//! Account identity, pairing and delivery records travel. Credentials, pairing links and connection
//! state belong to the source Environment.

mod groups;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationId, DecisionCardId, TurnId};

use crate::{
    GroupReply,
    account::Identity,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::Work,
};

/// The form of this part of the bundle. Version 11 has the files that a waiting message
/// names, and the conversation that was opened for it. Version 12 has the topics of the direct chat
/// and the conversation that every delivered part came from.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
struct Version;

impl Version {
    const NUMBER: u32 = 12;
}

impl From<Version> for u32 {
    fn from(_: Version) -> Self {
        Version::NUMBER
    }
}

impl TryFrom<u32> for Version {
    type Error = &'static str;

    fn try_from(number: u32) -> Result<Self, Self::Error> {
        if number == Self::NUMBER {
            Ok(Self)
        } else {
            Err("another version of the chat accounts")
        }
    }
}

/// All chat accounts of one Bot, at most one for each chat app.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatAccounts {
    version: Version,
    accounts: Vec<Account>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Account {
    id: String,
    identity: Identity,
    pairing: Option<Pairing>,
    events: Vec<Event>,
    replies: Vec<Delivery>,
    notices: Vec<Notice>,
    sent_parts: Vec<SentPart>,
    topics: Vec<SavedTopic>,
    groups: Vec<groups::SavedGroup>,
    cards: Vec<WorkingCard>,
}

/// A topic of the owner's direct chat, and the Side conversation that it is.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedTopic {
    thread: ThreadId,
    conversation: ConversationId,
}

/// A card that still says that a turn works. The turn does not move, so the destination says on the
/// card that it was not finished.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkingCard {
    turn: TurnId,
    thread: Option<ConversationId>,
    chat: ChatId,
    message: MessageId,
    begun_ms: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pairing {
    owner: PersonId,
    chat: ChatId,
    at_ms: i64,
    /// When the owner last spoke there.
    used_at_ms: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    id: EventId,
    turn: Option<TurnId>,
    /// What the Bot has not begun yet. The chat app does not send it again.
    work: Option<Work>,
    /// The conversation that was opened for it, so that the other computer opens no second one.
    opened: Option<Opened>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Opened {
    thread: ConversationId,
    chat: ChatId,
    message: MessageId,
    at_ms: i64,
}

/// A part of a reply that reached the direct chat, and the conversation that it came from.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SentPart {
    turn: TurnId,
    conversation: ConversationId,
    part: u32,
    message: MessageId,
    last: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Notice {
    source: String,
    card: DecisionCardId,
    version: u32,
    message: MessageId,
    waits: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delivery {
    turn_id: TurnId,
    reply: Option<String>,
    sent: bool,
    parts: Option<String>,
    next_part: i64,
    /// The topic that the reply goes into, and the message there that it answers. Absent for a reply
    /// that is a message of the direct chat.
    thread: Option<ThreadId>,
    answers: Option<MessageId>,
}

/// How far the reply of a turn in a group is, as Bots says inside the transaction of the export.
pub type ReplyOf<'a> = dyn Fn(&ConversationId, &TurnId) -> Result<GroupReply, StoreError> + 'a;

/// `None` for a Bot without a chat account.
pub fn export(
    conn: &Connection,
    bot: &BotId,
    reply_of: &ReplyOf<'_>,
) -> Result<Option<ChatAccounts>, StoreError> {
    let mut query = conn.prepare(&format!(
        "SELECT id, owner, owner_chat, paired_at_ms, used_at_ms, {}
         FROM chatapp_accounts WHERE bot_id = ?1 ORDER BY app",
        Identity::COLUMNS
    ))?;
    let mut accounts = query
        .query_map([bot.as_str()], |row| {
            Ok(Account {
                id: row.get(0)?,
                identity: Identity::read(row, 5)?,
                pairing: match row.get(1)? {
                    Some(owner) => Some(Pairing {
                        owner,
                        chat: row.get(2)?,
                        at_ms: row.get(3)?,
                        used_at_ms: row.get(4)?,
                    }),
                    None => None,
                },
                events: Vec::new(),
                replies: Vec::new(),
                notices: Vec::new(),
                sent_parts: Vec::new(),
                topics: Vec::new(),
                groups: Vec::new(),
                cards: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for account in &mut accounts {
        read_records(conn, account, reply_of)?;
    }
    Ok((!accounts.is_empty()).then_some(ChatAccounts {
        version: Version,
        accounts,
    }))
}

fn read_records(
    conn: &Connection,
    account: &mut Account,
    reply_of: &ReplyOf<'_>,
) -> Result<(), StoreError> {
    account.events = conn
        .prepare(
            "SELECT e.event, e.turn_id, e.work, i.thread, i.chat, i.message, i.created
             FROM chatapp_events e LEFT JOIN chatapp_group_inflight i
               ON i.account_id = e.account_id AND i.event = e.event AND e.work IS NOT NULL
             WHERE e.account_id = ?1 ORDER BY e.rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(Event {
                id: row.get(0)?,
                turn: sigo_store::row_optional_id(row, 1)?,
                work: row.get(2)?,
                opened: match sigo_store::row_optional_id(row, 3)? {
                    Some(thread) => Some(Opened {
                        thread,
                        chat: row.get(4)?,
                        message: row.get(5)?,
                        at_ms: row.get(6)?,
                    }),
                    None => None,
                },
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    account.replies = conn
        .prepare(
            "SELECT turn_id, reply, sent, parts, next_part, chat_thread, answers
             FROM chatapp_replies WHERE account_id = ?1 ORDER BY rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(Delivery {
                turn_id: sigo_store::row_id(row, 0)?,
                reply: row.get(1)?,
                sent: row.get(2)?,
                parts: row.get(3)?,
                next_part: row.get(4)?,
                thread: row.get(5)?,
                answers: row.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    // Only confirmed notices travel. Pending ones are recomputed with the destination link.
    account.notices = conn
        .prepare(
            "SELECT n.source, n.card_id, n.version, n.message, n.waits FROM chatapp_decision_notices n
             JOIN chatapp_accounts a ON a.id = n.account_id AND a.owner = n.owner
             WHERE n.account_id = ?1 AND n.message IS NOT NULL ORDER BY n.rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(Notice {
                source: row.get(0)?,
                card: sigo_store::row_id(row, 1)?,
                version: row.get(2)?,
                message: row.get(3)?,
                waits: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    account.topics = conn
        .prepare(
            "SELECT t.chat_thread, t.conversation_id FROM chatapp_topics t
             JOIN chatapp_accounts a ON a.id = t.account_id AND a.owner = t.owner
             WHERE t.account_id = ?1 ORDER BY t.rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(SavedTopic {
                thread: row.get(0)?,
                conversation: sigo_store::row_id(row, 1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    account.sent_parts = conn
        .prepare(
            "SELECT r.turn_id, r.conversation_id, r.part, r.message, r.last_part
             FROM chatapp_sent_parts r
             JOIN chatapp_accounts a ON a.id = r.account_id AND a.owner = r.owner
             WHERE r.account_id = ?1 ORDER BY r.rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(SentPart {
                turn: sigo_store::row_id(row, 0)?,
                conversation: sigo_store::row_id(row, 1)?,
                part: row.get(2)?,
                message: row.get(3)?,
                last: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    account.groups = groups::export(conn, &account.id, account.identity.app(), reply_of)?;
    account.cards = conn
        .prepare(
            "SELECT turn, thread, chat, message, begun_ms FROM chatapp_working_cards
             WHERE account_id = ?1 AND message IS NOT NULL ORDER BY rowid",
        )?
        .query_map([&account.id], |row| {
            Ok(WorkingCard {
                turn: sigo_store::row_id(row, 0)?,
                thread: sigo_store::row_optional_id(row, 1)?,
                chat: row.get(2)?,
                message: row.get(3)?,
                begun_ms: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(())
}

/// Replaces every chat account of the Bot. Each imported one waits for its credential.
pub fn import(
    conn: &Connection,
    bot: &BotId,
    accounts: Option<&ChatAccounts>,
) -> Result<(), StoreError> {
    conn.execute(
        "DELETE FROM chatapp_accounts WHERE bot_id = ?1",
        [bot.as_str()],
    )?;
    for account in accounts.map_or(&[][..], |saved| &saved.accounts) {
        import_account(conn, bot, account)?;
    }
    Ok(())
}

fn import_account(conn: &Connection, bot: &BotId, account: &Account) -> Result<(), StoreError> {
    let identity = &account.identity;
    if uuid::Uuid::parse_str(&account.id).is_err() || !identity.is_plausible() {
        return Err(rusqlite::Error::InvalidQuery.into());
    }
    let pairing = account.pairing.as_ref();
    let owner = pairing.map(|pairing| &pairing.owner);
    conn.execute(
        "INSERT INTO chatapp_accounts
             (id, bot_id, app, app_account, name, username, region, owner, owner_chat, paired_at_ms,
              used_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            account.id,
            bot.as_str(),
            identity.app().key(),
            identity.id,
            identity.name,
            identity.profile.username(),
            identity.profile.region(),
            owner,
            pairing.map(|pairing| &pairing.chat),
            pairing.map(|pairing| pairing.at_ms),
            pairing.map(|pairing| pairing.used_at_ms),
        ],
    )?;
    groups::import(conn, &account.id, &account.groups)?;
    for card in &account.cards {
        conn.execute(
            "INSERT INTO chatapp_working_cards (account_id, turn, thread, chat, message, begun_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                account.id,
                card.turn.as_str(),
                card.thread.as_ref().map(ConversationId::as_str),
                card.chat,
                card.message,
                card.begun_ms
            ],
        )?;
    }
    for notice in &account.notices {
        conn.execute(
            "INSERT INTO chatapp_decision_notices (account_id, owner, source, card_id, version, message, waits)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![account.id, owner, notice.source, notice.card.as_str(), notice.version, notice.message, notice.waits],
        )?;
    }
    for part in &account.sent_parts {
        conn.execute(
            "INSERT INTO chatapp_sent_parts
             (account_id, owner, turn_id, conversation_id, part, message, last_part)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                account.id,
                owner,
                part.turn.as_str(),
                part.conversation.as_str(),
                part.part,
                part.message,
                part.last
            ],
        )?;
    }
    for topic in &account.topics {
        conn.execute(
            "INSERT INTO chatapp_topics (account_id, owner, chat_thread, conversation_id)
             VALUES (?1, ?2, ?3, ?4)",
            params![account.id, owner, topic.thread, topic.conversation.as_str()],
        )?;
    }
    for event in &account.events {
        conn.execute(
            "INSERT INTO chatapp_events (account_id, event, turn_id, work) VALUES (?1, ?2, ?3, ?4)",
            params![
                account.id,
                event.id,
                event.turn.as_ref().map(TurnId::as_str),
                event.work
            ],
        )?;
        if let Some(opened) = &event.opened {
            conn.execute(
                "INSERT INTO chatapp_group_inflight (account_id, event, thread, chat, message, created)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    account.id,
                    event.id,
                    opened.thread.as_str(),
                    opened.chat,
                    opened.message,
                    opened.at_ms
                ],
            )?;
        }
    }
    for reply in &account.replies {
        conn.execute(
            "INSERT INTO chatapp_replies
             (account_id, turn_id, reply, sent, parts, next_part, chat_thread, answers)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                account.id,
                reply.turn_id.as_str(),
                reply.reply,
                reply.sent,
                reply.parts,
                reply.next_part,
                reply.thread,
                reply.answers
            ],
        )?;
    }
    Ok(())
}

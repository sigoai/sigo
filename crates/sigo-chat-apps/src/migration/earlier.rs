//! Bundles of version 8 and 9 carry one Telegram account, with numbers for ids. They still arrive
//! with their pairing, as every earlier bundle does (ADR-0030).

use serde::Deserialize;
use sigo_types::id::{ConversationId, DecisionCardId, TurnId};

use super::{Account, ChatAccounts, Delivery, Event, Notice, Pairing, groups};
use crate::{
    account::{Identity, Profile},
    ids::{AppAccountId, ChatId, EventId, MessageId, PersonId, ThreadId},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TelegramAccount {
    id: String,
    telegram_id: i64,
    name: String,
    username: String,
    owner_id: Option<i64>,
    paired_at_ms: Option<i64>,
    updates: Vec<(i64, TurnId)>,
    replies: Vec<Delivery>,
    notices: Vec<TelegramNotice>,
    notice_replies: Vec<i64>,
    #[serde(default)]
    groups: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TelegramNotice {
    source: String,
    card: DecisionCardId,
    version: u32,
    message: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Group {
    id: String,
    chat: i64,
    name: String,
    state: String,
    access: String,
    question: Option<DecisionCardId>,
    warned: bool,
    model_blocked: bool,
    paused_at: Option<i64>,
    limited_at: Option<i64>,
    threads: Vec<Thread>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Thread {
    id: ConversationId,
    topic: Option<i64>,
    turns: Vec<Turn>,
    replies: Vec<(i64, i64)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Turn {
    id: TurnId,
    update: i64,
    original_chat: i64,
    message: i64,
    created: i64,
    parts: Option<String>,
    next: u32,
    sent: bool,
}

fn event(update: i64) -> EventId {
    EventId::new(update.to_string())
}

fn chat(id: i64) -> ChatId {
    ChatId::new(id.to_string())
}

fn message(id: i64) -> MessageId {
    MessageId::new(id.to_string())
}

impl From<TelegramAccount> for ChatAccounts {
    fn from(old: TelegramAccount) -> Self {
        let started = old.updates.into_iter().map(|(update, turn)| Event {
            id: event(update),
            turn: Some(turn),
            work: None,
        });
        let declined = old.notice_replies.into_iter().map(|update| Event {
            id: event(update),
            turn: None,
            work: None,
        });
        Self {
            accounts: vec![Account {
                id: old.id,
                identity: Identity {
                    id: AppAccountId::new(old.telegram_id.to_string()),
                    name: old.name,
                    profile: Profile::Telegram {
                        username: old.username,
                    },
                },
                // A private chat on Telegram has the id of the person in it.
                pairing: old
                    .owner_id
                    .zip(old.paired_at_ms)
                    .map(|(owner, at_ms)| Pairing {
                        owner: PersonId::new(owner.to_string()),
                        chat: chat(owner),
                        at_ms,
                        used_at_ms: at_ms,
                    }),
                events: started.chain(declined).collect(),
                replies: old.replies,
                sent_parts: Vec::new(),
                topics: Vec::new(),
                notices: old
                    .notices
                    .into_iter()
                    .map(|notice| Notice {
                        source: notice.source,
                        card: notice.card,
                        version: notice.version,
                        message: message(notice.message),
                        waits: false,
                    })
                    .collect(),
                groups: old.groups.into_iter().map(Into::into).collect(),
                cards: Vec::new(),
            }],
        }
    }
}

impl From<Group> for groups::SavedGroup {
    fn from(old: Group) -> Self {
        Self {
            id: old.id,
            chat: chat(old.chat),
            name: old.name,
            state: old.state,
            access: old.access,
            question: old.question,
            warned: old.warned,
            model_blocked: old.model_blocked,
            paused_at: old.paused_at,
            limited_at: old.limited_at,
            people: Vec::new(),
            threads: old.threads.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<Thread> for groups::SavedThread {
    fn from(old: Thread) -> Self {
        Self {
            id: old.id,
            chat_thread: old.topic.map(|topic| ThreadId::new(topic.to_string())),
            turns: old
                .turns
                .into_iter()
                .map(|turn| groups::Turn {
                    id: turn.id,
                    event: event(turn.update),
                    original_chat: chat(turn.original_chat),
                    message: message(turn.message),
                    created: turn.created,
                    reply: None,
                    parts: turn.parts,
                    next: turn.next,
                    sent: turn.sent,
                })
                .collect(),
            replies: old
                .replies
                .into_iter()
                .map(|(in_chat, id)| (chat(in_chat), message(id)))
                .collect(),
        }
    }
}

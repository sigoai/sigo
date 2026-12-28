use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Clone, Copy)]
pub(crate) struct Outbound<'a> {
    pub recipient: i64,
    pub reply: Option<i64>,
    pub topic: Option<i64>,
    pub text: &'a str,
    pub entities: &'a [crate::format::Entity],
}

/// Telegram accounts in this version receive plain text in private chats only.
pub(crate) struct Inbound {
    pub sender: i64,
    pub text: String,
    pub forwarded: bool,
    pub reply_to: Option<Quote>,
}

#[derive(Deserialize)]
struct User {
    id: i64,
    is_bot: bool,
}

#[derive(Deserialize)]
struct Chat {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
pub(crate) struct Quote {
    pub message_id: i64,
    chat: Chat,
    from: User,
    pub text: Option<String>,
}

impl Quote {
    pub(crate) fn authored_by(&self, telegram_id: i64) -> bool {
        self.from.is_bot && self.from.id == telegram_id
    }
}

#[derive(Deserialize)]
struct Message {
    from: User,
    chat: Chat,
    text: String,
    date: i64,
    #[serde(rename = "reply_to_message")]
    quoted: Option<Quote>,
}

impl Inbound {
    pub(crate) fn direct(raw: Value, now: i64) -> Option<Self> {
        let forwarded = [
            "forward_origin",
            "forward_from",
            "forward_from_chat",
            "forward_sender_name",
            "forward_date",
            "is_automatic_forward",
        ]
        .iter()
        .any(|key| raw.get(key).is_some());
        let message: Message = serde_json::from_value(raw).ok()?;
        let sender = message.from.id;
        if message.from.is_bot
            || sender <= 0
            || message.chat.kind != "private"
            || message.chat.id != sender
            || message.date.saturating_mul(1000) < now.saturating_sub(86_400_000)
            || message.text.trim().is_empty()
        {
            return None;
        }
        if message.quoted.as_ref().is_some_and(|quote| {
            quote.chat.id != sender || quote.chat.kind != "private" || quote.message_id <= 0
        }) {
            return None;
        }
        Some(Self {
            reply_to: message.quoted,
            sender,
            text: message.text,
            forwarded,
        })
    }

    pub(crate) fn pairing_hash(&self) -> Option<Vec<u8>> {
        if self.forwarded || self.reply_to.is_some() {
            return None;
        }
        let value = self.text.strip_prefix("/start ")?;
        if value.len() != 43 || URL_SAFE_NO_PAD.decode(value).ok()?.len() != 32 {
            return None;
        }
        Some(Sha256::digest(value.as_bytes()).to_vec())
    }
}

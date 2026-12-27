use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub(crate) struct Outbound<'a> {
    pub recipient: i64,
    pub text: &'a str,
    pub entities: &'a [crate::format::Entity],
}

/// Telegram accounts in this version receive plain text in private chats only.
pub(crate) struct Inbound {
    pub sender: i64,
    pub text: String,
    pub forwarded: bool,
    pub reply_to: Option<i64>,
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
struct Message {
    from: User,
    chat: Chat,
    text: String,
    date: i64,
    #[serde(rename = "reply_to_message")]
    quoted: Option<Value>,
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
        let reply_to = message.quoted.and_then(|quoted| {
            if quoted.get("chat")?.get("id")?.as_i64() != Some(sender) {
                return None;
            }
            quoted.get("message_id")?.as_i64()
        });
        Some(Self {
            reply_to,
            sender,
            text: message.text,
            forwarded,
        })
    }

    pub(crate) fn pairing_hash(&self) -> Option<Vec<u8>> {
        if self.forwarded {
            return None;
        }
        let value = self.text.strip_prefix("/start ")?;
        Some(Sha256::digest(value.as_bytes()).to_vec())
    }
}

use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
pub(super) struct Chat {
    pub id: i64,
    #[serde(rename = "type")]
    kind: String,
    pub title: Option<String>,
    #[serde(default)]
    is_forum: bool,
}

impl Chat {
    fn group(&self) -> bool {
        self.id < 0 && matches!(self.kind.as_str(), "group" | "supergroup")
    }
}

#[derive(Deserialize)]
struct User {
    id: i64,
    is_bot: bool,
    first_name: Option<String>,
    last_name: Option<String>,
}

#[derive(Deserialize)]
struct Membership {
    chat: Chat,
    from: User,
    old_chat_member: Participant,
    new_chat_member: Participant,
}

#[derive(Deserialize)]
struct Participant {
    user: User,
    status: String,
    #[serde(default)]
    is_member: bool,
}

impl Participant {
    fn present(&self) -> bool {
        matches!(self.status.as_str(), "member" | "administrator" | "creator")
            || self.status == "restricted" && self.is_member
    }
}

pub(super) enum Change {
    Added { chat: Chat, by_owner: bool },
    Left(i64),
}

pub(super) fn membership(raw: Value, bot: i64, owner: i64) -> Option<Change> {
    let m: Membership = serde_json::from_value(raw).ok()?;
    if !m.chat.group() || m.new_chat_member.user.id != bot || !m.new_chat_member.user.is_bot {
        return None;
    }
    match (m.old_chat_member.present(), m.new_chat_member.present()) {
        (false, true) => Some(Change::Added {
            chat: m.chat,
            by_owner: !m.from.is_bot && m.from.id == owner,
        }),
        (true, false) => Some(Change::Left(m.chat.id)),
        _ => None,
    }
}

pub(super) fn migration(raw: &Value) -> Option<(i64, i64)> {
    let chat: Chat = serde_json::from_value(raw.get("chat")?.clone()).ok()?;
    if !chat.group() {
        return None;
    }
    let (old, new) = if let Some(new) = raw["migrate_to_chat_id"].as_i64() {
        (chat.id, new)
    } else {
        (raw["migrate_from_chat_id"].as_i64()?, chat.id)
    };
    (old < 0 && new < 0 && old != new).then_some((old, new))
}

#[derive(Deserialize)]
struct Entity {
    #[serde(rename = "type")]
    kind: String,
    offset: usize,
    length: usize,
}

#[derive(Deserialize)]
struct Quote {
    chat: Chat,
    message_id: i64,
    from: Option<User>,
    text: Option<String>,
}

#[derive(Deserialize)]
struct Incoming {
    chat: Chat,
    from: User,
    message_id: i64,
    message_thread_id: Option<i64>,
    date: i64,
    text: String,
    #[serde(default)]
    entities: Vec<Entity>,
    reply_to_message: Option<Quote>,
}

pub(super) struct Inbound {
    pub chat: Chat,
    pub topic: Option<i64>,
    pub reply: Option<i64>,
    pub message: i64,
    pub speaker: String,
    pub text: String,
}

fn addressed(entity: &Entity, text: &str, username: &str) -> bool {
    let units = text.encode_utf16().collect::<Vec<_>>();
    let Some(end) = entity.offset.checked_add(entity.length) else {
        return false;
    };
    let Some(slice) = units.get(entity.offset..end) else {
        return false;
    };
    let Ok(value) = String::from_utf16(slice) else {
        return false;
    };
    let handle = match entity.kind.as_str() {
        "mention" => value.strip_prefix('@'),
        "bot_command" => value
            .strip_prefix('/')
            .and_then(|s| s.split_once('@'))
            .map(|(_, handle)| handle),
        _ => None,
    };
    handle.is_some_and(|s| s.eq_ignore_ascii_case(username))
}

fn fresh(date: i64, now: i64) -> bool {
    date.saturating_mul(1000) >= now.saturating_sub(1_800_000)
}

pub(super) fn normalize(raw: Value, bot: i64, username: &str, now: i64) -> Option<Inbound> {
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
    let m: Incoming = serde_json::from_value(raw).ok()?;
    if !m.chat.group()
        || m.from.is_bot
        || m.from.id <= 0
        || m.message_id <= 0
        || m.text.trim().is_empty()
        || !fresh(m.date, now)
    {
        return None;
    }
    let quote = m
        .reply_to_message
        .filter(|q| q.chat.id == m.chat.id && q.message_id > 0);
    let reply = quote
        .as_ref()
        .filter(|q| q.from.as_ref().is_some_and(|u| u.is_bot && u.id == bot))
        .map(|q| q.message_id);
    if reply.is_none() && !m.entities.iter().any(|e| addressed(e, &m.text, username)) {
        return None;
    }
    let speaker = format!(
        "{} {}",
        m.from.first_name.unwrap_or_default(),
        m.from.last_name.unwrap_or_default()
    );
    let speaker = label(&speaker, "Telegram member");
    let mut text = if forwarded {
        format!("Forwarded message:\n{}", m.text)
    } else {
        m.text
    };
    if let Some(quoted) = quote.and_then(|q| q.text) {
        text.push_str("\n\nQuoted message:\n");
        text.push_str(&quoted);
    }
    let topic = m.chat.is_forum.then_some(m.message_thread_id.unwrap_or(1));
    Some(Inbound {
        chat: m.chat,
        topic,
        reply,
        message: m.message_id,
        speaker,
        text,
    })
}

pub(super) fn label(value: &str, fallback: &str) -> String {
    let label = value
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2066}'..='\u{2069}'))
        .take(80)
        .collect::<String>();
    if label.trim().is_empty() {
        fallback.to_owned()
    } else {
        label
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn group_addressing_and_age_are_checked_before_admission() {
        for (kind, sender_bot, forwarded, age, text, entity, expected) in [
            ("group", false, false, 0, "@ada_bot", "mention", true),
            ("supergroup", false, true, 0, "@ADA_BOT", "mention", true),
            (
                "group",
                false,
                false,
                1800,
                "/go@ada_bot",
                "bot_command",
                true,
            ),
            ("group", false, false, 1801, "@ada_bot", "mention", false),
            ("private", false, false, 0, "@ada_bot", "mention", false),
            ("group", true, false, 0, "@ada_bot", "mention", false),
            ("group", false, false, 0, "@ada_bot", "code", false),
            ("group", false, false, 0, "@ada_bot2", "mention", false),
            ("group", false, false, 0, "/go", "bot_command", false),
        ] {
            let mut raw = json!({"chat":{"id":-8,"type":kind},"from":{"id":1,"is_bot":sender_bot},"message_id":3,
                "text":format!("\u{1f600}{text}"), "date": 2000-age, "entities":[{"type":entity,"offset":2,"length":text.len()}]});
            if forwarded {
                raw["forward_origin"] = json!({});
            }
            assert_eq!(
                normalize(raw, 9, "ada_bot", 2_000_000).is_some(),
                expected,
                "{text} {kind} {entity}"
            );
        }
    }
}

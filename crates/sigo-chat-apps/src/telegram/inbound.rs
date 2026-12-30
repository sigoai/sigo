//! Reads an update of the Bot API. What no person wrote or sent ends here. Whether a group message
//! is for the Bot is decided in the core, from what the message says about it.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::Value;

use super::{
    album::{AlbumId, Arrived},
    api,
};
use crate::{
    ids::{ChatId, MessageId, PersonId, ThreadId},
    inbox::{
        Addressee, DirectMessage, GroupMessage, Incoming, Quote, Said, SentFile, SentFileKind,
        Topic, Words,
    },
    platform::PairingCode,
};

pub(super) enum Update {
    Incoming(Box<Incoming>),
    /// The group became a supergroup and has another id from now on.
    Upgrade {
        from: ChatId,
        to: ChatId,
    },
}

fn chat(id: i64) -> ChatId {
    ChatId::new(id.to_string())
}

fn message(id: i64) -> MessageId {
    MessageId::new(id.to_string())
}

fn person(id: i64) -> PersonId {
    PersonId::new(id.to_string())
}

#[derive(Deserialize)]
struct User {
    id: i64,
    is_bot: bool,
    first_name: Option<String>,
    last_name: Option<String>,
}

#[derive(Deserialize)]
struct Chat {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
    title: Option<String>,
    #[serde(default)]
    is_forum: bool,
}

impl Chat {
    fn is_group(&self) -> bool {
        self.id < 0 && matches!(self.kind.as_str(), "group" | "supergroup")
    }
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

#[derive(Deserialize)]
struct Membership {
    chat: Chat,
    from: User,
    old_chat_member: Participant,
    new_chat_member: Participant,
}

#[derive(Deserialize)]
struct Entity {
    #[serde(rename = "type")]
    kind: String,
    offset: usize,
    length: usize,
    /// The person, when a mention has no username to show.
    user: Option<User>,
}

#[derive(Deserialize)]
struct Quoted {
    chat: Chat,
    message_id: i64,
    from: Option<User>,
    text: Option<String>,
    caption: Option<String>,
    #[serde(skip)]
    file: Option<SentFile>,
}

impl Quoted {
    fn by(&self, bot: i64) -> bool {
        self.from.as_ref().is_some_and(|u| u.is_bot && u.id == bot)
    }
}

#[derive(Deserialize)]
struct Posted {
    chat: Chat,
    from: User,
    message_id: i64,
    message_thread_id: Option<i64>,
    #[serde(default)]
    is_topic_message: bool,
    date: i64,
    #[serde(default)]
    text: String,
    /// The words of a message that has a picture or a file.
    #[serde(default)]
    caption: String,
    #[serde(default)]
    entities: Vec<Entity>,
    #[serde(default)]
    caption_entities: Vec<Entity>,
    #[serde(rename = "reply_to_message")]
    quoted: Option<Quoted>,
    #[serde(skip)]
    forwarded: bool,
    #[serde(skip)]
    files: Vec<SentFile>,
}

/// How long a new topic waits for a first message that does not name it, in seconds.
const FIRST_MESSAGE_S: i64 = 10;

/// A topic of a private chat that was made just now, and has no message yet that is known.
///
/// Telegram for Android sends the first message of a new topic without the topic. The message that
/// says that the topic was made comes right before it and names the topic, so the next one of the
/// chat is taken as its first (Orca, `src/main/telegram/telegram-router.ts`).
pub(super) struct NewTopic {
    chat: i64,
    thread: i64,
    made_at: i64,
}

impl NewTopic {
    fn read(raw: &Value) -> Option<Self> {
        #[derive(Deserialize)]
        struct Made {
            chat: Chat,
            message_thread_id: i64,
            date: i64,
            #[serde(rename = "forum_topic_created")]
            _topic: serde::de::IgnoredAny,
        }
        let made = Made::deserialize(raw).ok()?;
        (made.chat.kind == "private" && made.message_thread_id > 1).then_some(Self {
            chat: made.chat.id,
            thread: made.message_thread_id,
            made_at: made.date,
        })
    }

    /// The topic, when this message is the one that it waited for.
    fn begins_with(&self, m: &Posted) -> Option<i64> {
        let after = m.date.saturating_sub(self.made_at);
        let first = m.message_thread_id.is_none() && (0..=FIRST_MESSAGE_S).contains(&after);
        first.then_some(self.thread)
    }
}

impl Posted {
    /// The topic of a private chat that this was written in. Telegram says so only for a bot whose
    /// owner switched topics on for private chats, and never for what is written outside of one
    /// (Bot API 9.3). The first topic of a forum, with the id 1, is the chat itself.
    fn topic(&self) -> Option<i64> {
        let thread = self.message_thread_id.filter(|_| self.is_topic_message);
        thread.filter(|thread| *thread > 1)
    }
}

impl Posted {
    /// `None` when no person wrote it, or nothing in it can be told.
    fn read(raw: Value) -> Option<Self> {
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
        let own = file(&raw);
        let of_quoted = raw.get("reply_to_message").and_then(file);
        let mut m: Self = serde_json::from_value(raw).ok()?;
        m.forwarded = forwarded;
        m.files.extend(own);
        if let Some(quoted) = &mut m.quoted {
            quoted.file = of_quoted;
        }
        let said = !m.text.trim().is_empty() || !m.files.is_empty();
        (said && !m.from.is_bot && m.from.id > 0).then_some(m)
    }

    /// Adds the next item of the same album. People write under one of them, usually the first.
    fn join(mut self, next: Self) -> Self {
        if !self.caption.is_empty() && !next.caption.is_empty() {
            self.caption.push('\n');
        }
        let before = self.caption.encode_utf16().count();
        self.caption.push_str(&next.caption);
        let entities = next.caption_entities.into_iter().map(|entity| Entity {
            offset: entity.offset.saturating_add(before),
            ..entity
        });
        self.caption_entities.extend(entities);
        self.files.extend(next.files);
        self
    }
}

/// What a Bot does not take, and what the Bot reads that it was.
const NOT_ACCEPTED: [(&str, &str); 11] = [
    ("voice", "Voice message"),
    ("audio", "Audio"),
    ("video", "Video"),
    ("video_note", "Video message"),
    ("sticker", "Sticker"),
    ("animation", "Animation"),
    ("story", "Story"),
    ("location", "Location"),
    ("contact", "Contact"),
    ("poll", "Poll"),
    ("dice", "Dice"),
];

/// A message holds one at most.
fn file(message: &Value) -> Option<SentFile> {
    let id = message.get("message_id")?.as_i64()?;
    let sent = |kind, content: &Value, name: Option<&str>| {
        let key = match kind {
            SentFileKind::NotAccepted => "",
            _ => content["file_id"].as_str().filter(|key| !key.is_empty())?,
        };
        Some(SentFile {
            kind,
            key: key.to_owned(),
            message: self::message(id),
            name: content["file_name"].as_str().or(name).map(str::to_owned),
            size: content["file_size"].as_u64(),
        })
    };
    // An animation comes as a document too, so this is looked for first.
    for (field, name) in NOT_ACCEPTED {
        if let Some(content) = message.get(field) {
            return sent(SentFileKind::NotAccepted, content, Some(name));
        }
    }
    if let Some(sizes) = message.get("photo").and_then(Value::as_array) {
        let largest = sizes.iter().max_by_key(|size| {
            let side = |name: &str| size[name].as_u64().unwrap_or_default();
            side("width").saturating_mul(side("height"))
        });
        return sent(SentFileKind::Image, largest?, None);
    }
    sent(SentFileKind::File, message.get("document")?, None)
}

/// The album that a message is an item of.
pub(super) fn album(update: &api::Update) -> Option<AlbumId> {
    let message = update.message.as_ref()?;
    let chat = message.get("chat")?;
    Some(AlbumId {
        chat: chat["id"].as_i64()?,
        group: message["media_group_id"].as_str()?.to_owned(),
    })
}

/// `new_topic` is what the earlier updates of this connection left: a topic that still waits for
/// its first message.
pub(super) fn read(
    arrived: Arrived,
    bot: i64,
    username: &str,
    new_topic: &mut Option<NewTopic>,
) -> Option<Update> {
    let Arrived { update, more } = arrived;
    if let Some(raw) = update.my_chat_member {
        return membership(raw, bot).map(Box::new).map(Update::Incoming);
    }
    let raw = update.message?;
    if let Some(upgrade) = upgrade(&raw) {
        return Some(upgrade);
    }
    if let Some(made) = NewTopic::read(&raw) {
        *new_topic = Some(made);
        return None;
    }
    let more = more.into_iter().filter_map(|update| update.message);
    let m = std::iter::once(raw)
        .chain(more)
        .filter_map(Posted::read)
        .reduce(Posted::join)?;
    let incoming = if m.chat.is_group() {
        group(m, bot, username)
    } else {
        direct(m, bot, new_topic)
    };
    incoming.map(Box::new).map(Update::Incoming)
}

fn membership(raw: Value, bot: i64) -> Option<Incoming> {
    let m: Membership = serde_json::from_value(raw).ok()?;
    if !m.chat.is_group() || m.new_chat_member.user.id != bot || !m.new_chat_member.user.is_bot {
        return None;
    }
    match (m.old_chat_member.present(), m.new_chat_member.present()) {
        (false, true) => Some(Incoming::Joined {
            chat: chat(m.chat.id),
            name: m.chat.title,
            by: (!m.from.is_bot).then(|| person(m.from.id)),
        }),
        (true, false) => Some(Incoming::Left(chat(m.chat.id))),
        _ => None,
    }
}

fn upgrade(raw: &Value) -> Option<Update> {
    let group: Chat = serde_json::from_value(raw.get("chat")?.clone()).ok()?;
    if !group.is_group() {
        return None;
    }
    let (from, to) = if let Some(to) = raw["migrate_to_chat_id"].as_i64() {
        (group.id, to)
    } else {
        (raw["migrate_from_chat_id"].as_i64()?, group.id)
    };
    (from < 0 && to < 0 && from != to).then(|| Update::Upgrade {
        from: chat(from),
        to: chat(to),
    })
}

fn direct(m: Posted, bot: i64, new_topic: &mut Option<NewTopic>) -> Option<Incoming> {
    // A private chat has the id of the person in it.
    if m.chat.kind != "private" || m.chat.id != m.from.id {
        return None;
    }
    if m.quoted
        .as_ref()
        .is_some_and(|q| q.chat.id != m.chat.id || q.chat.kind != "private" || q.message_id <= 0)
    {
        return None;
    }
    let pairing_code = m
        .text
        .strip_prefix("/start ")
        .filter(|code| {
            !m.forwarded
                && m.quoted.is_none()
                && code.len() == 43
                && URL_SAFE_NO_PAD
                    .decode(code)
                    .is_ok_and(|bytes| bytes.len() == 32)
        })
        .map(|code| PairingCode::Link(code.to_owned()));
    // The next message of the chat ends the wait of a new topic, whether it is its first or not.
    let waited = new_topic.take_if(|made| made.chat == m.chat.id);
    let topic = m
        .topic()
        .or_else(|| waited.and_then(|made| made.begins_with(&m)));
    // Telegram can name the message that a topic begins with as what a message in it replies to
    // (Orca, `src/main/telegram/telegram-addressing.ts`). It says that the topic was made, and is
    // no message that anybody quotes.
    let quoted = m
        .quoted
        .filter(|q| topic.is_none_or(|top| q.message_id != top));
    let sent_at_ms = m.date.saturating_mul(1000);
    // The caption stands in for the text.
    let text = if m.text.is_empty() { m.caption } else { m.text };
    let said = Said::from(Words {
        text,
        sent_at_ms,
        forwarded: m.forwarded,
        quote: quoted.map(|q| Quote {
            message: message(q.message_id),
            by_bot: q.by(bot),
            text: q.text,
            files: q.file.into_iter().collect(),
        }),
        files: m.files,
        topic: topic.map(|top| Topic {
            thread: ThreadId::new(top.to_string()),
            message: message(m.message_id),
        }),
    });
    Some(Incoming::Direct(DirectMessage {
        sender: person(m.from.id),
        chat: chat(m.chat.id),
        pairing_code,
        said,
    }))
}

/// Whether an entity mentions this Bot or somebody else. `None` when it mentions nobody.
fn names_bot(entity: &Entity, text: &str, bot: i64, username: &str) -> Option<bool> {
    if entity.kind == "text_mention" {
        return entity.user.as_ref().map(|user| user.id == bot);
    }
    let units = text.encode_utf16().collect::<Vec<_>>();
    let end = entity.offset.checked_add(entity.length)?;
    let value = String::from_utf16(units.get(entity.offset..end)?).ok()?;
    let handle = match entity.kind.as_str() {
        "mention" => value.strip_prefix('@'),
        "bot_command" => value
            .strip_prefix('/')
            .and_then(|s| s.split_once('@'))
            .map(|(_, handle)| handle),
        _ => None,
    };
    handle.map(|handle| handle.eq_ignore_ascii_case(username))
}

fn mentions(entities: &[Entity], text: &str, bot: i64, username: &str) -> Addressee {
    let mut to = Addressee::Nobody;
    for entity in entities {
        match names_bot(entity, text, bot, username) {
            Some(true) => return Addressee::Bot,
            Some(false) => to = Addressee::SomebodyElse,
            None => {}
        }
    }
    to
}

/// The text without the mentions of this Bot. A command for it says something, and stays.
fn without_bot(entities: &[Entity], text: &str, bot: i64, username: &str) -> String {
    let named: Vec<_> = entities
        .iter()
        .filter(|entity| {
            entity.kind != "bot_command" && names_bot(entity, text, bot, username) == Some(true)
        })
        .map(|entity| entity.offset..entity.offset.saturating_add(entity.length))
        .collect();
    let units = text.encode_utf16().enumerate();
    let left = units.filter(|(place, _)| !named.iter().any(|name| name.contains(place)));
    String::from_utf16_lossy(&left.map(|(_, unit)| unit).collect::<Vec<_>>())
}

fn group(m: Posted, bot: i64, username: &str) -> Option<Incoming> {
    if m.message_id <= 0 {
        return None;
    }
    // The caption stands in for the text.
    let (mut text, entities) = if m.text.is_empty() {
        (m.caption, m.caption_entities)
    } else {
        (m.text, m.entities)
    };
    let quoted = m
        .quoted
        .filter(|q| q.chat.id == m.chat.id && q.message_id > 0);
    let reply = quoted
        .as_ref()
        .filter(|q| q.by(bot))
        .map(|q| message(q.message_id));
    let to = if reply.is_some() {
        Addressee::Bot
    } else {
        mentions(&entities, &text, bot, username)
    };
    // Outside a topic Telegram has no thread. The General topic is the main chat of the group, where
    // people go on talking about anything, so there the Bot follows nobody either.
    if to != Addressee::Bot && !(m.chat.is_forum && m.message_thread_id.is_some_and(|id| id != 1)) {
        return None;
    }
    // A mention under a picture only says whom the picture is for.
    if !m.files.is_empty()
        && without_bot(&entities, &text, bot, username)
            .trim()
            .is_empty()
    {
        text.clear();
    }
    let (quoted_text, quoted_file) =
        quoted.map_or((None, None), |q| (q.text.or(q.caption), q.file));
    let message = GroupMessage {
        chat: chat(m.chat.id),
        name: m.chat.title,
        // Messages of the General topic do not say so.
        thread: m
            .chat
            .is_forum
            .then(|| ThreadId::new(m.message_thread_id.unwrap_or(1).to_string())),
        reply,
        // The words of what it replies to come with it.
        quotes: None,
        message: message(m.message_id),
        speaker: Some(format!(
            "{} {}",
            m.from.first_name.unwrap_or_default(),
            m.from.last_name.unwrap_or_default()
        )),
        text,
        forwarded: m.forwarded,
        quoted: quoted_text,
        files: m.files,
        quoted_files: quoted_file.into_iter().collect(),
        sent_at_ms: m.date.saturating_mul(1000),
    };
    Some(Incoming::Group {
        from: person(m.from.id),
        to,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn alone(update: api::Update) -> Arrived {
        Arrived {
            update,
            more: Vec::new(),
        }
    }

    #[test]
    fn a_group_message_is_for_the_bot_when_a_person_names_it() {
        for (kind, sender_bot, forwarded, text, entity, expected) in [
            ("group", false, false, "@ada_bot", "mention", true),
            ("supergroup", false, true, "@ADA_BOT", "mention", true),
            ("group", false, false, "/go@ada_bot", "bot_command", true),
            ("private", false, false, "@ada_bot", "mention", false),
            ("group", true, false, "@ada_bot", "mention", false),
            ("group", false, false, "@ada_bot", "code", false),
            ("group", false, false, "@ada_bot2", "mention", false),
            ("group", false, false, "/go", "bot_command", false),
        ] {
            let mut raw = json!({"chat":{"id":-8,"type":kind},"from":{"id":1,"is_bot":sender_bot},"message_id":3,
                "text":format!("\u{1f600}{text}"), "date": 2000, "entities":[{"type":entity,"offset":2,"length":text.len()}]});
            if forwarded {
                raw["forward_origin"] = json!({});
            }
            let update = api::Update {
                id: 1,
                message: Some(raw),
                my_chat_member: None,
            };
            let for_bot = match read(alone(update), 9, "ada_bot", &mut None) {
                Some(Update::Incoming(incoming)) => matches!(
                    *incoming,
                    Incoming::Group {
                        to: Addressee::Bot,
                        ..
                    }
                ),
                _ => false,
            };
            assert_eq!(for_bot, expected, "{text} {kind} {entity}");
        }
    }

    #[test]
    fn in_a_topic_a_message_says_whether_it_is_for_somebody_else() {
        let mention = |text: &str, user: Option<i64>| {
            let kind = if user.is_some() {
                "text_mention"
            } else {
                "mention"
            };
            let mut entity = json!({"type":kind, "offset":0, "length":text.len()});
            if let Some(id) = user {
                entity["user"] = json!({"id":id,"is_bot":false});
            }
            json!([entity])
        };
        let read_in = |topic: Option<i64>, text: &str, entities: Value| {
            let raw = json!({"chat":{"id":-8,"type":"supergroup","is_forum":true},"from":{"id":1,"is_bot":false},
                "message_id":3, "message_thread_id":topic, "date":2000, "text":text, "entities":entities});
            let update = api::Update {
                id: 1,
                message: Some(raw),
                my_chat_member: None,
            };
            match read(alone(update), 9, "ada_bot", &mut None) {
                Some(Update::Incoming(incoming)) => match *incoming {
                    Incoming::Group { to, .. } => Some(to),
                    _ => None,
                },
                _ => None,
            }
        };
        let topic = Some(5);
        for (text, entities, expected) in [
            ("and then?", json!([]), Addressee::Nobody),
            ("@bob", mention("@bob", None), Addressee::SomebodyElse),
            ("Bob", mention("Bob", Some(2)), Addressee::SomebodyElse),
            ("Ada", mention("Ada", Some(9)), Addressee::Bot),
        ] {
            assert_eq!(read_in(topic, text, entities), Some(expected), "{text}");
        }
        // The General topic is the main chat of the group.
        assert_eq!(read_in(None, "and then?", json!([])), None);
        assert_eq!(read_in(Some(1), "@bob", mention("@bob", None)), None);
    }
}

//! Reads an event of the long connection. What is not for the Bot ends here.

use serde::Deserialize;
use serde_json::Value;

use crate::{
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::{
        Addressee, DirectMessage, GroupMessage, Incoming, Quote, Said, SentFile, SentFileKind,
        Topic, Words,
    },
    platform::PairingCode,
    store::Owner,
};

pub(super) enum Event {
    Incoming(Box<Received>),
    Group(Box<InGroup>),
    /// Somebody pressed a button on a card.
    Press(Box<Press>),
}

pub(super) struct Press {
    /// Who pressed, in Lark's own words. Nothing in `value` can stand in for it.
    pub operator: PersonId,
    /// The message that has the card.
    pub message: MessageId,
    /// What Sigo put into the button. It has been in the hands of clients, so it says which button
    /// it was, and proves nothing.
    pub value: Value,
}

pub(super) struct Received {
    pub event: EventId,
    /// What a reaction can go on.
    pub message: Option<MessageId>,
    pub incoming: Incoming,
}

impl Received {
    /// Lark can send one message in several events, and a message that is read back has none. So its
    /// own id is the key.
    fn message(id: MessageId, incoming: Incoming) -> Self {
        Self {
            event: EventId::new(id.as_ref()),
            message: Some(id),
            incoming,
        }
    }
}

/// A message in a group. Whom it is for shows only next to the id of the Bot.
pub(super) struct InGroup(MessageEvent);

#[derive(Deserialize)]
struct Envelope {
    header: Header,
    event: Value,
}

#[derive(Deserialize)]
struct Header {
    event_type: String,
    event_id: Option<EventId>,
}

#[derive(Deserialize)]
struct MessageEvent {
    sender: Sender,
    message: Message,
}

#[derive(Deserialize)]
struct Sender {
    sender_id: Ids,
    sender_type: String,
}

#[derive(Deserialize)]
struct Ids {
    open_id: PersonId,
}

#[derive(Deserialize)]
struct Message {
    #[serde(rename = "message_id")]
    id: MessageId,
    /// The message at the top of what this one belongs to: of its thread, if it is in one.
    root_id: Option<MessageId>,
    parent_id: Option<MessageId>,
    /// Only in a thread.
    thread_id: Option<ThreadId>,
    /// In milliseconds.
    create_time: String,
    chat_id: ChatId,
    chat_type: String,
    #[serde(rename = "message_type")]
    kind: String,
    /// JSON in a string.
    content: String,
    #[serde(default)]
    mentions: Vec<Mention>,
}

#[derive(Deserialize)]
struct Mention {
    key: String,
    #[serde(default)]
    name: String,
    /// An object in an event, and text in a list.
    #[serde(default)]
    id: Value,
}

impl Mention {
    fn open_id(&self) -> Option<&str> {
        self.id.get("open_id").unwrap_or(&self.id).as_str()
    }

    fn is_everyone(&self) -> bool {
        matches!(self.key.as_str(), "@_all" | "@all") || self.open_id() == Some("all")
    }
}

#[derive(Deserialize)]
struct Membership {
    chat_id: ChatId,
    operator_id: Option<Ids>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct PressEvent {
    operator: Ids,
    action: Action,
    context: Pressed,
}

#[derive(Deserialize)]
struct Action {
    #[serde(default)]
    value: Value,
}

#[derive(Deserialize)]
struct Pressed {
    open_message_id: MessageId,
}

/// Ids go into addresses, so they hold nothing that means something there.
fn is_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn read(payload: &[u8]) -> Option<Event> {
    let Envelope { header, event } = serde_json::from_slice(payload).ok()?;
    match header.event_type.as_str() {
        "im.message.receive_v1" => {
            let event: MessageEvent = serde_json::from_value(event).ok()?;
            match event.message.chat_type.as_str() {
                "p2p" => Some(Event::Incoming(Box::new(direct(event)?))),
                "group" | "topic_group" => Some(Event::Group(Box::new(InGroup(event)))),
                unknown => {
                    tracing::warn!(
                        chat_type = unknown,
                        "Lark has a kind of chat that is not known"
                    );
                    None
                }
            }
        }
        kind @ ("im.chat.member.bot.added_v1" | "im.chat.member.bot.deleted_v1") => {
            let Membership {
                chat_id: chat,
                operator_id,
                name,
            } = serde_json::from_value(event).ok()?;
            let event = header.event_id?;
            if !is_id(chat.as_ref()) {
                return None;
            }
            let incoming = if kind == "im.chat.member.bot.added_v1" {
                Incoming::Joined {
                    chat,
                    name,
                    by: operator_id.map(|operator| operator.open_id),
                }
            } else {
                Incoming::Left(chat)
            };
            Some(Event::Incoming(Box::new(Received {
                event,
                message: None,
                incoming,
            })))
        }
        "card.action.trigger" => {
            let press = pressed(serde_json::from_value(event).ok()?)?;
            Some(Event::Press(Box::new(press)))
        }
        _ => None,
    }
}

fn pressed(event: PressEvent) -> Option<Press> {
    let (operator, message) = (event.operator.open_id, event.context.open_message_id);
    (is_id(operator.as_ref()) && is_id(message.as_ref())).then(|| Press {
        operator,
        message,
        value: event.action.value,
    })
}

impl Message {
    /// The message at the top of the thread that this one is in. `None` outside of a thread, also
    /// for a message that only quotes another one.
    fn top(&self) -> Option<MessageId> {
        self.thread_id.as_ref()?;
        Some(self.root_id.clone().unwrap_or_else(|| self.id.clone()))
    }
}

impl MessageEvent {
    /// Whether a person wrote it. Another bot is never answered.
    fn is_by_a_person(&self) -> bool {
        let ids = [
            self.sender.sender_id.open_id.as_ref(),
            self.message.id.as_ref(),
            self.message.chat_id.as_ref(),
        ];
        self.sender.sender_type == "user" && ids.into_iter().all(is_id)
    }
}

fn addressee(mentions: &[Mention], bot: &PersonId) -> Addressee {
    let mut to = Addressee::Nobody;
    for mention in mentions.iter().filter(|mention| !mention.is_everyone()) {
        if mention.open_id() == Some(bot.as_ref()) {
            return Addressee::Bot;
        }
        to = Addressee::SomebodyElse;
    }
    to
}

/// Whether nothing is said but the name of this Bot.
fn is_only_a_mention(text: &str, mentions: &[Mention], bot: &PersonId) -> bool {
    let mut left = text.to_owned();
    for mention in mentions {
        if mention.open_id() == Some(bot.as_ref()) {
            left = left.replace(&format!("@{}", mention.name), "");
        }
    }
    left.trim().is_empty()
}

impl InGroup {
    /// `None` when it is nothing that a person said or sent.
    pub(super) fn received(self, bot: &PersonId) -> Option<Received> {
        if !self.0.is_by_a_person() {
            return None;
        }
        let MessageEvent { sender, message } = self.0;
        let text = text(
            &message.kind,
            &message.content,
            &message.mentions,
            Files::Apart,
        );
        let files = files(&message.id, &message.kind, &message.content);
        if text.is_none() && files.is_empty() {
            return None;
        }
        // A mention beside a picture only says whom the picture is for.
        let text = text
            .filter(|text| files.is_empty() || !is_only_a_mention(text, &message.mentions, bot))
            .unwrap_or_default();
        let to = addressee(&message.mentions, bot);
        // A thread is known by the message that it is under. That is there before the thread is,
        // which begins with the first answer. A message quoted outside of a thread is no such one.
        let top = message
            .top()
            .or_else(|| (to == Addressee::Bot).then(|| message.id.clone()));
        let top = top.filter(|top| is_id(top.as_ref()));
        let incoming = Incoming::Group {
            from: sender.sender_id.open_id,
            to,
            message: GroupMessage {
                chat: message.chat_id,
                name: None,
                thread: top.map(|top| ThreadId::new(top.as_ref())),
                // Lark does not say who wrote the message that is replied to.
                reply: None,
                quotes: message.parent_id.filter(|parent| is_id(parent.as_ref())),
                message: message.id.clone(),
                speaker: None,
                text,
                // Nor that it was forwarded.
                forwarded: false,
                quoted: None,
                files,
                // The event has only the id of that message.
                quoted_files: Vec::new(),
                sent_at_ms: message.create_time.parse().ok()?,
            },
        };
        Some(Received::message(message.id, incoming))
    }
}

fn direct(event: MessageEvent) -> Option<Received> {
    if !event.is_by_a_person() {
        return None;
    }
    let MessageEvent { sender, message } = event;
    let sent_at_ms = message.create_time.parse().ok()?;
    // Lark wrote it, such as that somebody joined.
    if message.kind == "system" {
        return None;
    }
    let text = text(
        &message.kind,
        &message.content,
        &message.mentions,
        Files::Apart,
    );
    let files = files(&message.id, &message.kind, &message.content);
    // A topic is known by the message that it is under, as a thread in a group is.
    let topic = message.top().filter(|top| is_id(top.as_ref()));
    let topic = topic.map(|top| Topic {
        thread: ThreadId::new(top.as_ref()),
        message: message.id.clone(),
    });
    // Every message of a thread has a parent, so inside of one Lark does not tell a quote from a
    // message that only goes on (Orca, `src/main/lark/lark-quoted-message.ts`). What a thread is
    // under is what its owner answered, so each message in it quotes the message at the top.
    let quoted = match &topic {
        Some(topic) => Some(MessageId::new(topic.thread.as_ref())).filter(|top| *top != message.id),
        None => message.parent_id.filter(|parent| is_id(parent.as_ref())),
    };
    let said = Said::from(Words {
        text: text.unwrap_or_default(),
        sent_at_ms,
        // Lark does not say that a message was forwarded.
        forwarded: false,
        // Lark says only which message it is. What that one holds is asked for later.
        quote: quoted.map(|parent| Quote {
            message: parent,
            by_bot: false,
            text: None,
            files: Vec::new(),
        }),
        files,
        topic,
    });
    let pairing_code = match &said {
        Said::Words(words) => typed_code(&words.text),
        Said::NotText { .. } => None,
    };
    let incoming = Incoming::Direct(DirectMessage {
        sender: sender.sender_id.open_id,
        chat: message.chat_id,
        pairing_code,
        said,
    });
    Some(Received::message(message.id, incoming))
}

/// The words of a message of this chat, as Lark gives it when it is asked for by its id.
pub(super) fn read_words(item: Value, chat: &ChatId) -> Option<String> {
    let item = in_chat(item, chat)?;
    text(
        &item.msg_type,
        &item.body?.content,
        &item.mentions,
        Files::Named,
    )
}

/// The pictures and files of a message of this chat, as Lark gives it.
pub(super) fn read_files(item: Value, chat: &ChatId) -> Vec<SentFile> {
    let Some(item) = in_chat(item, chat) else {
        return Vec::new();
    };
    let content = item.body.map(|body| body.content).unwrap_or_default();
    files(&item.message_id, &item.msg_type, &content)
}

/// `None` for a message of another chat, or one that was taken back.
fn in_chat(item: Value, chat: &ChatId) -> Option<Listed> {
    let in_chat = item.get("chat_id").and_then(Value::as_str) == Some(chat.as_ref());
    let item: Listed = serde_json::from_value(item).ok()?;
    (in_chat && !item.deleted).then_some(item)
}

/// A message as Lark lists it, which has other names for the same things than its event.
#[derive(Deserialize)]
struct Listed {
    message_id: MessageId,
    parent_id: Option<MessageId>,
    thread_id: Option<ThreadId>,
    create_time: String,
    msg_type: String,
    #[serde(default)]
    deleted: bool,
    sender: ListedSender,
    body: Option<ListedBody>,
    #[serde(default)]
    mentions: Vec<Mention>,
}

#[derive(Deserialize)]
struct ListedSender {
    id: PersonId,
    sender_type: String,
}

#[derive(Deserialize)]
struct ListedBody {
    content: String,
}

pub(super) struct ReadBack {
    /// Absent when the owner did not write it, or took it back.
    pub message: Option<Received>,
    /// The thread that began under it.
    pub began: Option<ListedThread>,
}

/// A thread of the direct chat, as a list of the chat shows it on its top message.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct ListedThread {
    /// What Lark lists the thread by.
    pub id: ThreadId,
    /// The message that it is under.
    pub top: MessageId,
}

/// Reads one message of the owner's direct chat, listed from the chat or from the thread `within`.
/// The top of a thread is a message of the chat, wherever it is listed.
pub(super) fn read_listed(
    item: Value,
    owner: &Owner,
    within: Option<&ListedThread>,
) -> Option<ReadBack> {
    let item: Listed = serde_json::from_value(item).ok()?;
    let thread = item.thread_id.filter(|id| is_id(id.as_ref()));
    let began = thread.filter(|_| within.is_none()).map(|id| ListedThread {
        id,
        top: item.message_id.clone(),
    });
    let within = within.filter(|thread| thread.top != item.message_id);
    let by_owner = item.sender.sender_type == "user" && item.sender.id == owner.person;
    let message = match item.body {
        Some(body) if by_owner && !item.deleted => direct(MessageEvent {
            sender: Sender {
                sender_id: Ids {
                    open_id: item.sender.id,
                },
                sender_type: item.sender.sender_type,
            },
            message: Message {
                id: item.message_id,
                root_id: within.map(|thread| thread.top.clone()),
                parent_id: item.parent_id,
                thread_id: within.map(|thread| thread.id.clone()),
                create_time: item.create_time,
                chat_id: owner.chat.clone(),
                chat_type: "p2p".to_owned(),
                kind: item.msg_type,
                content: body.content,
                mentions: item.mentions,
            },
        }),
        _ => None,
    };
    Some(ReadBack { message, began })
}

/// Six digits and nothing else, also as the dialog shows them, in two groups.
fn typed_code(text: &str) -> Option<PairingCode> {
    let digits: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit()))
        .then_some(PairingCode::Typed(digits))
}

/// Where the pictures and files inside of a formatted message go.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Files {
    /// Beside the words, as [`files`] reads them.
    Apart,
    /// Into the words, by name only. The Bot learns that there was something, and can ask.
    Named,
}

/// The pictures and files of a message, in its order, with those that a Bot does not take.
fn files(message: &MessageId, kind: &str, content: &str) -> Vec<SentFile> {
    // What Lark says of some kinds is no JSON.
    let content: Value = serde_json::from_str(content).unwrap_or_default();
    if kind != "post" {
        return file(message, kind, &content).into_iter().collect();
    }
    let lines = content.get("content").and_then(Value::as_array);
    lines
        .into_iter()
        .flatten()
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(|node| file(message, node["tag"].as_str()?, node))
        .collect()
}

/// `None` when it is no picture and no file.
fn file(message: &MessageId, kind: &str, content: &Value) -> Option<SentFile> {
    let called = |name: &str| Some(content["file_name"].as_str().unwrap_or(name).to_owned());
    let (kind, key, name) = match kind {
        "image" | "img" => {
            let key = content["image_key"].as_str().filter(|key| is_id(key))?;
            (SentFileKind::Image, key, None)
        }
        "file" => {
            let key = content["file_key"].as_str().filter(|key| is_id(key))?;
            (SentFileKind::File, key, called("File"))
        }
        "audio" => (SentFileKind::NotAccepted, "", called("Voice message")),
        "media" => (SentFileKind::NotAccepted, "", called("Video")),
        "sticker" => (SentFileKind::NotAccepted, "", called("Sticker")),
        "merge_forward" => (SentFileKind::NotAccepted, "", called("Forwarded messages")),
        _ => return None,
    };
    Some(SentFile {
        kind,
        key: key.to_owned(),
        message: message.clone(),
        name,
        size: None,
    })
}

/// `None` when nothing in the message can be read.
fn text(kind: &str, content: &str, mentions: &[Mention], files: Files) -> Option<String> {
    let content: Value = serde_json::from_str(content).ok()?;
    let text = match kind {
        "text" => content.get("text")?.as_str()?.to_owned(),
        "post" => post(&content, files)?,
        _ => return None,
    };
    let text = with_names(&text, mentions);
    (!text.trim().is_empty()).then_some(text)
}

/// Puts names in the place of `@_user_1`, in one pass, so that a name is never read as a place.
fn with_names(text: &str, mentions: &[Mention]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('@') {
        let (before, found) = rest.split_at(at);
        out.push_str(before);
        // `@_user_1` is also how `@_user_10` begins.
        let mention = mentions
            .iter()
            .filter(|mention| mention.key.starts_with('@') && found.starts_with(&mention.key))
            .max_by_key(|mention| mention.key.len());
        let taken = mention.map_or(1, |mention| mention.key.len());
        out.push('@');
        if let Some(mention) = mention {
            out.push_str(&mention.name);
        }
        rest = found.get(taken..).unwrap_or_default();
    }
    out + rest
}

/// A message with formatting: a title, and lines of pieces. `None` when it holds pictures only.
fn post(content: &Value, files: Files) -> Option<String> {
    let mut lines = Vec::new();
    let title = content["title"].as_str().unwrap_or_default();
    if !title.is_empty() {
        lines.push(title.to_owned());
    }
    let mut readable = !title.trim().is_empty();
    for line in content["content"].as_array()? {
        let mut held_a_file = false;
        let pieces = line.as_array().into_iter().flatten().map(|node| {
            let text = node["text"].as_str().unwrap_or_default();
            let words = match node["tag"].as_str().unwrap_or_default() {
                "a" => match node["href"].as_str() {
                    Some(href) if href != text => format!("{text} ({href})"),
                    _ => text.to_owned(),
                },
                // The key of a mention, or the name where there is none.
                "at" => match (node["user_id"].as_str(), node["user_name"].as_str()) {
                    (Some(key), _) if key.starts_with('@') => key.to_owned(),
                    (_, name) => format!("@{}", name.unwrap_or_default()),
                },
                "code_block" => {
                    let language = node["language"].as_str().unwrap_or_default();
                    let language = language.to_ascii_lowercase();
                    format!("```{language}\n{}\n```", text.trim_end_matches('\n'))
                }
                "hr" => "---".to_owned(),
                "emotion" => format!(":{}:", node["emoji_type"].as_str().unwrap_or_default()),
                "img" | "media" if files == Files::Apart => {
                    held_a_file = true;
                    return (String::new(), false);
                }
                "img" => return ("[Picture]".to_owned(), false),
                "media" => return ("[Video]".to_owned(), false),
                _ => text.to_owned(),
            };
            let said = !words.trim().is_empty();
            (words, said)
        });
        let mut text = String::new();
        for (words, said) in pieces {
            text.push_str(&words);
            readable |= said;
        }
        if !held_a_file || !text.trim().is_empty() {
            lines.push(text);
        }
    }
    readable.then(|| lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn said(kind: &str, content: &Value, mentions: &Value) -> Option<String> {
        let message = json!({"message_id": "om_1", "create_time": "1", "chat_id": "oc_1",
            "chat_type": "p2p", "message_type": kind, "content": content.to_string(),
            "mentions": mentions});
        let message: Message = serde_json::from_value(message).unwrap();
        text(kind, &message.content, &message.mentions, Files::Named)
    }

    #[test]
    fn a_press_says_who_pressed_which_button_of_which_message() {
        let press = |event: Value| {
            let payload = json!({"header": {"event_type": "card.action.trigger"}, "event": event});
            match read(payload.to_string().as_bytes()) {
                Some(Event::Press(press)) => Some(press),
                _ => None,
            }
        };
        let whole = json!({"operator": {"open_id": "ou_1", "union_id": "on_1"}, "token": "c-1",
            "action": {"tag": "button", "value": {"action": "stop"}},
            "context": {"open_message_id": "om_1", "open_chat_id": "oc_1"}});
        let read = press(whole.clone()).unwrap();
        assert_eq!(read.operator, PersonId::new("ou_1"));
        assert_eq!(read.message, MessageId::new("om_1"));
        assert_eq!(read.value, json!({"action": "stop"}));
        // A button that only opens a link has no value.
        let mut link = whole.clone();
        link["action"] = json!({"tag": "button"});
        assert_eq!(press(link).unwrap().value, Value::Null);
        for (part, name) in [("operator", "open_id"), ("context", "open_message_id")] {
            for wrong in [json!("../om_1"), Value::Null] {
                let mut event = whole.clone();
                event[part][name] = wrong;
                assert!(press(event).is_none());
            }
        }
    }

    #[test]
    fn mentions_become_names_that_are_not_read_again() {
        let mentions = json!([
            {"key": "@_user_1", "name": "@_user_10"},
            {"key": "@_user_10", "name": "Mei"},
        ]);
        let text = json!({"text": "@_user_10 and @_user_1 at a@b.test @"});
        assert_eq!(
            said("text", &text, &mentions).unwrap(),
            "@Mei and @@_user_10 at a@b.test @"
        );
    }

    #[test]
    fn a_formatted_message_is_read_line_by_line() {
        let content = json!({"title": "Plan", "content": [
            [{"tag": "text", "text": "See "}, {"tag": "a", "text": "docs", "href": "https://x.test"},
             {"tag": "at", "user_id": "@_user_1", "user_name": "Mei"}],
            [{"tag": "img", "image_key": "img_1"}],
            [{"tag": "code_block", "language": "RUST", "text": "let a = 1;\n"}],
            [{"tag": "something_new", "text": "kept"}],
        ]});
        assert_eq!(
            said(
                "post",
                &content,
                &json!([{"key": "@_user_1", "name": "Mei"}])
            )
            .unwrap(),
            "Plan\nSee docs (https://x.test)@Mei\n[Picture]\n```rust\nlet a = 1;\n```\nkept"
        );
        let picture = json!({"title": "", "content": [[{"tag": "img", "image_key": "img_1"}]]});
        assert_eq!(said("post", &picture, &json!([])), None);
        assert_eq!(
            said("image", &json!({"image_key": "img_1"}), &json!([])),
            None
        );
    }

    #[test]
    fn the_files_of_a_formatted_message_stand_beside_its_words() {
        let content = json!({"title": "", "content": [
            [{"tag": "img", "image_key": "img_1"}],
            [{"tag": "text", "text": "Before "}, {"tag": "img", "image_key": "img_2"},
             {"tag": "text", "text": "after"}],
            [],
            [{"tag": "media", "file_key": "file_1", "image_key": "img_3"}],
            [{"tag": "img", "image_key": "../secret"}],
            [{"tag": "text", "text": "End"}],
        ]})
        .to_string();
        let text = text("post", &content, &[], Files::Apart);
        assert_eq!(text.unwrap(), "Before after\n\nEnd");
        let files = files(&MessageId::new("om_1"), "post", &content);
        let read = files.iter().map(|file| (file.kind, file.key.as_str()));
        assert_eq!(
            read.collect::<Vec<_>>(),
            [
                (SentFileKind::Image, "img_1"),
                (SentFileKind::Image, "img_2"),
                (SentFileKind::NotAccepted, ""),
            ]
        );
        assert_eq!(files[2].name.as_deref(), Some("Video"));
    }

    #[test]
    fn only_six_digits_alone_are_a_code() {
        for code in ["482719", "482 719", " 482\u{a0}719\n"] {
            assert_eq!(
                typed_code(code),
                Some(PairingCode::Typed("482719".to_owned()))
            );
        }
        for text in [
            "48271",
            "4827190",
            "code 482719",
            "\u{664}\u{668}\u{662}\u{667}\u{661}\u{669}",
        ] {
            assert_eq!(typed_code(text), None, "{text}");
        }
    }
}

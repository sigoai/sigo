//! Reads an event of the long connection. What is not for the Bot ends here.

use serde::Deserialize;
use serde_json::Value;

use crate::{
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::{DirectMessage, Incoming, Quote, Said, Words},
    platform::PairingCode,
    store::Owner,
};

pub(super) enum Event {
    Message(Box<Received>),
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
    pub id: MessageId,
    pub incoming: Incoming,
}

impl Received {
    /// Lark can send one message in several events, and a message that is read back has none.
    pub(super) fn event(&self) -> EventId {
        EventId::new(self.id.as_ref())
    }
}

#[derive(Deserialize)]
struct Envelope {
    header: Header,
    event: Value,
}

#[derive(Deserialize)]
struct Header {
    event_type: String,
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
    parent_id: Option<MessageId>,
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
    name: String,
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
            let message = direct(serde_json::from_value(event).ok()?)?;
            Some(Event::Message(Box::new(message)))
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

/// Groups come with SIGO-1420. Until then the Bot is in none.
fn direct(MessageEvent { sender, message }: MessageEvent) -> Option<Received> {
    let ids = [
        sender.sender_id.open_id.as_ref(),
        message.id.as_ref(),
        message.chat_id.as_ref(),
    ];
    if message.chat_type != "p2p" || sender.sender_type != "user" || !ids.into_iter().all(is_id) {
        return None;
    }
    let sent_at_ms = message.create_time.parse().ok()?;
    let said = match message.kind.as_str() {
        // Lark wrote it, such as that somebody joined.
        "system" => return None,
        kind => text(kind, &message),
    };
    let said = match said {
        Some(text) => Said::Words(Words {
            text,
            sent_at_ms,
            // Lark does not say that a message was forwarded.
            forwarded: false,
            quote: message.parent_id.map(|parent| Quote {
                message: parent,
                by_bot: false,
                text: None,
            }),
        }),
        None => Said::NotText { sent_at_ms },
    };
    let pairing_code = match &said {
        Said::Words(words) => typed_code(&words.text),
        Said::NotText { .. } => None,
    };
    Some(Received {
        id: message.id,
        incoming: Incoming::Direct(DirectMessage {
            sender: sender.sender_id.open_id,
            chat: message.chat_id,
            pairing_code,
            said,
        }),
    })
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
    /// The thread that began with it.
    pub thread: Option<ThreadId>,
}

/// Reads one message of the owner's direct chat.
pub(super) fn read_listed(item: Value, owner: &Owner) -> Option<ReadBack> {
    let item: Listed = serde_json::from_value(item).ok()?;
    let thread = item.thread_id.filter(|id| is_id(id.as_ref()));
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
                parent_id: item.parent_id,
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
    Some(ReadBack { message, thread })
}

/// Six digits and nothing else, also as the dialog shows them, in two groups.
fn typed_code(text: &str) -> Option<PairingCode> {
    let digits: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit()))
        .then_some(PairingCode::Typed(digits))
}

/// `None` when nothing in the message can be read.
fn text(kind: &str, message: &Message) -> Option<String> {
    let content: Value = serde_json::from_str(&message.content).ok()?;
    let text = match kind {
        "text" => content.get("text")?.as_str()?.to_owned(),
        "post" => post(&content)?,
        _ => return None,
    };
    let text = with_names(&text, &message.mentions);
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
fn post(content: &Value) -> Option<String> {
    let mut lines = Vec::new();
    let title = content["title"].as_str().unwrap_or_default();
    if !title.is_empty() {
        lines.push(title.to_owned());
    }
    let mut readable = !title.trim().is_empty();
    for line in content["content"].as_array()? {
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
                // The Bot learns that there was something, and can ask.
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
        lines.push(text);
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
        text(kind, &serde_json::from_value(message).unwrap())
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

//! What Lark says about a group.

use serde_json::{Value, json};

/// Something that a person says in a group.
#[derive(Clone, Copy)]
pub struct InGroup<'a> {
    pub id: &'a str,
    pub chat: &'a str,
    /// The message that its thread is under.
    pub thread: Option<&'a str>,
    /// The message that it quotes. In a thread it is the first one, unless this says another.
    pub quotes: Option<&'a str>,
    pub person: &'a str,
    /// `@Ada` mentions the Bot, `@all` everyone, and any other name the person `ou_<name>`.
    pub text: &'a str,
}

/// An `im.message.receive_v1` event from a group, and the message as Lark gives it by its id.
pub(super) fn group_message(said: InGroup<'_>) -> (Value, Value) {
    let mut mentions = Vec::new();
    let words = said.text.split(' ').map(|word| {
        let Some(name) = word.strip_prefix('@') else {
            return word.to_owned();
        };
        let key = match name {
            "all" => "@_all".to_owned(),
            _ => format!("@_user_{}", mentions.len() + 1),
        };
        let (id, kind) = match name {
            "Ada" => (json!({"open_id": super::BOT, "union_id": "on_bot"}), "bot"),
            "all" => (json!({"open_id": "", "union_id": ""}), "user"),
            name => (
                json!({"open_id": format!("ou_{}", name.to_lowercase())}),
                "user",
            ),
        };
        mentions.push(json!({"key": key, "id": id, "name": name, "mentioned_type": kind}));
        key
    });
    let words = words.collect::<Vec<_>>().join(" ");
    let content = json!({"text": words}).to_string();
    let mut message = json!({"message_id": said.id, "create_time": "1800000000000",
        "update_time": "1800000000000", "chat_id": said.chat, "chat_type": "group",
        "message_type": "text", "content": content, "mentions": mentions});
    if let Some(top) = said.thread.or(said.quotes) {
        message["root_id"] = json!(top);
        message["parent_id"] = json!(said.quotes.unwrap_or(top));
    }
    if let Some(thread) = said.thread {
        message["thread_id"] = json!(thread.replacen("om_", "omt_", 1));
    }
    let listed = json!({"message_id": said.id, "chat_id": said.chat, "msg_type": "text",
        "create_time": "1800000000000", "deleted": false, "body": {"content": content},
        "sender": {"id": said.person, "id_type": "open_id", "sender_type": "user"},
        "mentions": mentions.iter().map(|mention| json!({"key": mention["key"],
            "id": mention["id"]["open_id"], "name": mention["name"]})).collect::<Vec<_>>()});
    let event = json!({
        "sender": {"sender_id": {"open_id": said.person, "union_id": "on_1"}, "sender_type": "user",
            "tenant_key": "tenant"},
        "message": message,
    });
    (event, listed)
}

pub(super) fn membership(chat: &str, name: &str, by: &str) -> Value {
    json!({"chat_id": chat, "operator_id": {"open_id": by, "union_id": "on_1"}, "external": false,
        "operator_tenant_key": "tenant", "name": name})
}

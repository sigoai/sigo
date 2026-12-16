//! Chat bridge agent catalog and Unix socket NDJSON wire protocol
//! (ADR-0012, SIGO-860; mirrors `contexts/conversations/src/server/bridge-protocol.ts`).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sigo_protocol::conversations::v1::{
    AskOption, CommandEntry, CommandOutputEntry, ConfigChoice, ConfigMore, ConfigOption,
    ConversationAsk, ConversationCommand, ConversationEntry, ConversationUsage, MessageEntry,
    MessageKind, NoticeEntry, NoticeTone, PermissionEntry, PermissionOption, PlanEntry, PlanTask,
    PlanTaskStatus, ThinkingEntry, ToolCallEntry, ToolHunk, ToolInputPair, ToolKind,
    ToolResultEntry, ToolResultStatus, UnavailableReason, conversation_entry,
};

use crate::conversations::images::MAX_TERMINAL_IMAGE_BYTES;
use crate::conversations::{AGY_BRIDGE_APP, MAX_CONVERSATION_MESSAGE_CHARS};

/// Longest line either side of the bridge Unix socket reads (16 MiB).
pub const MAX_BRIDGE_LINE_BYTES: usize = 16 * 1024 * 1024;
/// Max commands offered in the `/` menu.
pub const CONVERSATIONS_MAX_COMMANDS: usize = 400;
/// Max config options shown in the composer.
pub const CONVERSATIONS_MAX_CONFIG_OPTIONS: usize = 16;
/// Max choices per config option.
pub const CONVERSATIONS_MAX_CONFIG_CHOICES: usize = 100;
/// Max characters for command description.
pub const CONVERSATION_COMMAND_DESCRIPTION_CHARS: usize = 300;
/// Max characters for command hint.
pub const CONVERSATION_COMMAND_HINT_CHARS: usize = 200;

/// Permission option keys assigned in order (`1`..`9`, matching `PERMISSION_KEYS`).
pub const PERMISSION_KEYS: &[&str] = &["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/// Supported version range `[from, below)` for a bridge agent.
#[derive(Debug, Clone)]
pub struct BridgeVersionRange {
    pub command: Vec<String>,
    pub from: [u32; 3],
    pub below: [u32; 3],
}

/// An ACP agent that the Chat bridge can drive.
#[derive(Debug, Clone)]
pub struct BridgeAgent {
    /// `status.app` reported over OSC 7501.
    pub app: String,
    /// User-facing name shown in the bridge's terminal view.
    pub name: String,
    /// Command to start the agent speaking ACP on stdio.
    pub command: Vec<String>,
    /// Optional semver range checked before serving Chat.
    pub versions: Option<BridgeVersionRange>,
}

/// Looks up a built-in bridge agent by CLI agent name (e.g., `"agy"`).
pub fn lookup_bridge_agent(name: &str) -> Option<BridgeAgent> {
    match name {
        "agy" => Some(BridgeAgent {
            app: AGY_BRIDGE_APP.to_owned(),
            name: "Antigravity".to_owned(),
            command: vec!["agy".to_owned(), "acp".to_owned()],
            versions: Some(BridgeVersionRange {
                command: vec!["agy".to_owned(), "--version".to_owned()],
                from: [1, 5, 0],
                below: [2, 0, 0],
            }),
        }),
        _ => None,
    }
}

/// Returns whether `app` is a known Chat bridge agent's `status.app`.
pub fn bridge_agent_for_app(app: Option<&str>) -> Option<BridgeAgent> {
    let app = app?;
    if app == AGY_BRIDGE_APP {
        return lookup_bridge_agent("agy");
    }
    None
}

/// Rewrites a `BridgeAgent` to launch the explicit `executable` path (ADR-0057).
pub fn bridge_agent_at(mut agent: BridgeAgent, executable: &str) -> BridgeAgent {
    if let Some(first) = agent.command.first_mut() {
        *first = executable.to_owned();
    }
    if let Some(ref mut versions) = agent.versions
        && let Some(first) = versions.command.first_mut()
    {
        *first = executable.to_owned();
    }
    agent
}

/// Why a bridge serves no conversation to Chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeUnavailable {
    UnsupportedAgentVersion,
    AgentSignedOut,
}

impl BridgeUnavailable {
    pub fn to_proto_reason(self) -> UnavailableReason {
        match self {
            Self::UnsupportedAgentVersion => UnavailableReason::UnsupportedAgentVersion,
            Self::AgentSignedOut => UnavailableReason::AgentSignedOut,
        }
    }
}

/// Validated slash command name (`^\w[\w:.-]{0,127}$`).
pub fn is_valid_command_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 128 {
        return false;
    }
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    if !is_word(bytes[0]) {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|&b| is_word(b) || matches!(b, b':' | b'.' | b'-'))
}

/// Host daemon -> Chat bridge request over the Unix socket.
#[derive(Debug, Clone)]
pub enum BridgeRequest {
    Prompt {
        seq: u64,
        text: String,
    },
    Stop {
        seq: u64,
    },
    SetConfig {
        seq: u64,
        config_id: String,
        value: String,
    },
    Attach {
        seq: u64,
        media_type: String,
        data: String,
    },
}

/// Parses one NDJSON request line sent from Host daemon to the Chat bridge.
pub fn parse_bridge_request(line: &str) -> Option<BridgeRequest> {
    if line.len() > MAX_BRIDGE_LINE_BYTES {
        return None;
    }
    let val: Value = serde_json::from_str(line).ok()?;
    let obj = val.as_object()?;
    let op = obj.get("op")?.as_str()?;
    let seq = obj.get("seq")?.as_u64()?;
    match op {
        "prompt" => {
            let text = obj.get("text")?.as_str()?;
            let chars = text.chars().count();
            if chars == 0 || chars > MAX_CONVERSATION_MESSAGE_CHARS {
                return None;
            }
            Some(BridgeRequest::Prompt {
                seq,
                text: text.to_owned(),
            })
        }
        "stop" => Some(BridgeRequest::Stop { seq }),
        "set_config" => {
            let config_id = obj.get("configId")?.as_str()?;
            let value = obj.get("value")?.as_str()?;
            if config_id.is_empty()
                || config_id.len() > 128
                || value.is_empty()
                || value.len() > 256
            {
                return None;
            }
            Some(BridgeRequest::SetConfig {
                seq,
                config_id: config_id.to_owned(),
                value: value.to_owned(),
            })
        }
        "attach" => {
            let media_type = obj.get("type")?.as_str()?;
            if !matches!(
                media_type,
                "image/png" | "image/jpeg" | "image/gif" | "image/webp"
            ) {
                return None;
            }
            let data = obj.get("data")?.as_str()?;
            let max_b64 = 4 * MAX_TERMINAL_IMAGE_BYTES.div_ceil(3);
            if data.len() < 4 || data.len() > max_b64 {
                return None;
            }
            Some(BridgeRequest::Attach {
                seq,
                media_type: media_type.to_owned(),
                data: data.to_owned(),
            })
        }
        _ => None,
    }
}

/// Serializes a Host daemon -> Chat bridge request into a single JSON line (without trailing `\n`).
pub fn serialize_bridge_request(req: &BridgeRequest) -> String {
    let val = match req {
        BridgeRequest::Prompt { seq, text } => json!({
            "op": "prompt",
            "seq": seq,
            "text": text,
        }),
        BridgeRequest::Stop { seq } => json!({
            "op": "stop",
            "seq": seq,
        }),
        BridgeRequest::SetConfig {
            seq,
            config_id,
            value,
        } => json!({
            "op": "set_config",
            "seq": seq,
            "configId": config_id,
            "value": value,
        }),
        BridgeRequest::Attach {
            seq,
            media_type,
            data,
        } => json!({
            "op": "attach",
            "seq": seq,
            "type": media_type,
            "data": data,
        }),
    };
    serde_json::to_string(&val).unwrap_or_default()
}

/// Chat bridge -> Host daemon message over the Unix socket.
#[derive(Debug, Clone)]
pub enum BridgeMessage {
    Hello {
        conversation_id: String,
        entries: Vec<ConversationEntry>,
        images: bool,
    },
    Unavailable {
        reason: BridgeUnavailable,
    },
    Entries {
        entries: Vec<ConversationEntry>,
    },
    Commands {
        commands: Vec<ConversationCommand>,
    },
    Config {
        options: Vec<ConfigOption>,
    },
    ConfigSet {
        seq: u64,
        ok: bool,
    },
    Prompted {
        seq: u64,
    },
    Stopped {
        seq: u64,
        stopped: bool,
    },
    Attached {
        seq: u64,
        name: String,
    },
}

/// Serializes a Chat bridge -> Host daemon message into one JSON line (without trailing `\n`).
pub fn serialize_bridge_message(msg: &BridgeMessage) -> String {
    let val = match msg {
        BridgeMessage::Hello {
            conversation_id,
            entries,
            images,
        } => json!({
            "op": "hello",
            "conversationId": conversation_id,
            "entries": entries.iter().map(entry_to_json).collect::<Vec<_>>(),
            "images": images,
        }),
        BridgeMessage::Unavailable { reason } => json!({
            "op": "unavailable",
            "reason": reason,
        }),
        BridgeMessage::Entries { entries } => json!({
            "op": "entries",
            "entries": entries.iter().map(entry_to_json).collect::<Vec<_>>(),
        }),
        BridgeMessage::Commands { commands } => json!({
            "op": "commands",
            "commands": commands.iter().map(command_to_json).collect::<Vec<_>>(),
        }),
        BridgeMessage::Config { options } => json!({
            "op": "config",
            "options": options.iter().map(config_option_to_json).collect::<Vec<_>>(),
        }),
        BridgeMessage::ConfigSet { seq, ok } => json!({
            "op": "config_set",
            "seq": seq,
            "ok": ok,
        }),
        BridgeMessage::Prompted { seq } => json!({
            "op": "prompted",
            "seq": seq,
        }),
        BridgeMessage::Stopped { seq, stopped } => json!({
            "op": "stopped",
            "seq": seq,
            "outcome": if *stopped { "stopped" } else { "not_stopped" },
        }),
        BridgeMessage::Attached { seq, name } => json!({
            "op": "attached",
            "seq": seq,
            "name": name,
        }),
    };
    serde_json::to_string(&val).unwrap_or_default()
}

/// Parses one NDJSON message line sent from the Chat bridge to Host daemon.
pub fn parse_bridge_message(line: &str) -> Option<BridgeMessage> {
    if line.len() > MAX_BRIDGE_LINE_BYTES {
        return None;
    }
    let val: Value = serde_json::from_str(line).ok()?;
    let obj = val.as_object()?;
    let op = obj.get("op")?.as_str()?;
    match op {
        "hello" => {
            let conversation_id = obj.get("conversationId")?.as_str()?;
            if conversation_id.is_empty() || conversation_id.len() > 256 {
                return None;
            }
            let raw_entries = obj.get("entries")?.as_array()?;
            let mut entries = Vec::with_capacity(raw_entries.len());
            for item in raw_entries {
                entries.push(entry_from_json(item)?);
            }
            let images = obj.get("images")?.as_bool()?;
            Some(BridgeMessage::Hello {
                conversation_id: conversation_id.to_owned(),
                entries,
                images,
            })
        }
        "unavailable" => {
            let reason = match obj.get("reason")?.as_str()? {
                "unsupported_agent_version" => BridgeUnavailable::UnsupportedAgentVersion,
                "agent_signed_out" => BridgeUnavailable::AgentSignedOut,
                _ => return None,
            };
            Some(BridgeMessage::Unavailable { reason })
        }
        "entries" => {
            let raw_entries = obj.get("entries")?.as_array()?;
            let mut entries = Vec::with_capacity(raw_entries.len());
            for item in raw_entries {
                entries.push(entry_from_json(item)?);
            }
            Some(BridgeMessage::Entries { entries })
        }
        "commands" => {
            let raw_cmds = obj.get("commands")?.as_array()?;
            if raw_cmds.len() > CONVERSATIONS_MAX_COMMANDS {
                return None;
            }
            let mut commands = Vec::with_capacity(raw_cmds.len());
            for item in raw_cmds {
                commands.push(command_from_json(item)?);
            }
            Some(BridgeMessage::Commands { commands })
        }
        "config" => {
            let raw_opts = obj.get("options")?.as_array()?;
            if raw_opts.len() > CONVERSATIONS_MAX_CONFIG_OPTIONS {
                return None;
            }
            let mut options = Vec::with_capacity(raw_opts.len());
            for item in raw_opts {
                options.push(config_option_from_json(item)?);
            }
            Some(BridgeMessage::Config { options })
        }
        "config_set" => Some(BridgeMessage::ConfigSet {
            seq: obj.get("seq")?.as_u64()?,
            ok: obj.get("ok")?.as_bool()?,
        }),
        "prompted" => Some(BridgeMessage::Prompted {
            seq: obj.get("seq")?.as_u64()?,
        }),
        "stopped" => {
            let seq = obj.get("seq")?.as_u64()?;
            let stopped = match obj.get("outcome")?.as_str()? {
                "stopped" => true,
                "not_stopped" => false,
                _ => return None,
            };
            Some(BridgeMessage::Stopped { seq, stopped })
        }
        "attached" => {
            let seq = obj.get("seq")?.as_u64()?;
            let name = obj.get("name")?.as_str()?;
            if name.is_empty() || name.len() > 64 {
                return None;
            }
            Some(BridgeMessage::Attached {
                seq,
                name: name.to_owned(),
            })
        }
        _ => None,
    }
}

pub fn command_to_json(cmd: &ConversationCommand) -> Value {
    let mut map = Map::new();
    map.insert("name".to_owned(), Value::String(cmd.name.clone()));
    map.insert(
        "description".to_owned(),
        Value::String(cmd.description.clone()),
    );
    if cmd.terminal {
        map.insert("terminal".to_owned(), Value::Bool(true));
    }
    if let Some(ref hint) = cmd.hint {
        map.insert("hint".to_owned(), Value::String(hint.clone()));
    }
    Value::Object(map)
}

pub fn command_from_json(val: &Value) -> Option<ConversationCommand> {
    let obj = val.as_object()?;
    let name = obj.get("name")?.as_str()?;
    if !is_valid_command_name(name) {
        return None;
    }
    let description = obj.get("description")?.as_str()?;
    if description.chars().count() > CONVERSATION_COMMAND_DESCRIPTION_CHARS {
        return None;
    }
    let terminal = match obj.get("terminal") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(true)) => true,
        _ => return None,
    };
    let hint = match obj.get("hint") {
        None | Some(Value::Null) => None,
        Some(Value::String(s))
            if !s.is_empty() && s.chars().count() <= CONVERSATION_COMMAND_HINT_CHARS =>
        {
            Some(s.clone())
        }
        _ => return None,
    };
    Some(ConversationCommand {
        name: name.to_owned(),
        description: description.to_owned(),
        terminal,
        hint,
    })
}

pub fn config_option_to_json(opt: &ConfigOption) -> Value {
    let mut map = Map::new();
    map.insert("id".to_owned(), Value::String(opt.id.clone()));
    map.insert("name".to_owned(), Value::String(opt.name.clone()));
    if let Some(ref cat) = opt.category {
        map.insert("category".to_owned(), Value::String(cat.clone()));
    }
    map.insert("value".to_owned(), Value::String(opt.value.clone()));
    if let Some(ref label) = opt.label {
        map.insert("label".to_owned(), Value::String(label.clone()));
    }
    if let Some(ref note) = opt.note {
        map.insert("note".to_owned(), Value::String(note.clone()));
    }
    if let Some(ref more) = opt.more {
        map.insert(
            "more".to_owned(),
            json!({ "name": more.name, "command": more.command }),
        );
    }
    let choices: Vec<Value> = opt
        .choices
        .iter()
        .map(|c| {
            let mut cm = Map::new();
            cm.insert("value".to_owned(), Value::String(c.value.clone()));
            cm.insert("name".to_owned(), Value::String(c.name.clone()));
            if let Some(ref desc) = c.description {
                cm.insert("description".to_owned(), Value::String(desc.clone()));
            }
            if c.danger {
                cm.insert("danger".to_owned(), Value::Bool(true));
            }
            Value::Object(cm)
        })
        .collect();
    map.insert("choices".to_owned(), Value::Array(choices));
    Value::Object(map)
}

pub fn config_option_from_json(val: &Value) -> Option<ConfigOption> {
    let obj = val.as_object()?;
    let id = obj.get("id")?.as_str()?;
    let name = obj.get("name")?.as_str()?;
    let value = obj.get("value")?.as_str()?;
    if id.is_empty()
        || id.len() > 128
        || name.is_empty()
        || name.len() > 128
        || value.is_empty()
        || value.len() > 256
    {
        return None;
    }
    let category = obj
        .get("category")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map(ToOwned::to_owned);
    let label = obj
        .get("label")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(ToOwned::to_owned);
    let note = obj
        .get("note")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .map(ToOwned::to_owned);
    let more = obj.get("more").and_then(Value::as_object).and_then(|m| {
        let mn = m.get("name")?.as_str()?;
        let mc = m.get("command")?.as_str()?;
        if mn.is_empty() || mn.len() > 128 || !is_valid_command_name(mc) {
            return None;
        }
        Some(ConfigMore {
            name: mn.to_owned(),
            command: mc.to_owned(),
        })
    });
    let raw_choices = obj.get("choices")?.as_array()?;
    if raw_choices.is_empty() || raw_choices.len() > CONVERSATIONS_MAX_CONFIG_CHOICES {
        return None;
    }
    let mut choices = Vec::with_capacity(raw_choices.len());
    for c in raw_choices {
        let co = c.as_object()?;
        let cv = co.get("value")?.as_str()?;
        let cn = co.get("name")?.as_str()?;
        if cv.is_empty() || cv.len() > 256 || cn.is_empty() || cn.len() > 256 {
            return None;
        }
        let description = co
            .get("description")
            .and_then(Value::as_str)
            .filter(|s| s.chars().count() <= 300)
            .map(ToOwned::to_owned);
        let danger = co.get("danger").and_then(Value::as_bool) == Some(true);
        choices.push(ConfigChoice {
            value: cv.to_owned(),
            name: cn.to_owned(),
            description,
            danger,
        });
    }
    Some(ConfigOption {
        id: id.to_owned(),
        name: name.to_owned(),
        category,
        value: value.to_owned(),
        label,
        note,
        more,
        choices,
    })
}

fn hunks_to_json(hunks: &[ToolHunk]) -> Value {
    Value::Array(
        hunks
            .iter()
            .map(|h| {
                json!({
                    "oldStart": h.old_start,
                    "newStart": h.new_start,
                    "lines": h.lines,
                })
            })
            .collect(),
    )
}

fn hunks_from_json(val: &Value) -> Option<Vec<ToolHunk>> {
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        let old_start = obj.get("oldStart")?.as_u64()? as u32;
        let new_start = obj.get("newStart")?.as_u64()? as u32;
        let lines: Vec<String> = obj
            .get("lines")?
            .as_array()?
            .iter()
            .filter_map(|v| v.as_str().map(ToOwned::to_owned))
            .collect();
        out.push(ToolHunk {
            old_start,
            new_start,
            lines,
        });
    }
    Some(out)
}

fn usage_to_json(usage: &ConversationUsage) -> Value {
    json!({ "message": usage.message, "output": usage.output })
}

fn usage_from_json(val: &Value) -> Option<ConversationUsage> {
    let obj = val.as_object()?;
    Some(ConversationUsage {
        message: obj.get("message")?.as_str()?.to_owned(),
        output: obj.get("output")?.as_u64()? as u32,
    })
}

/// Converts a protobuf `ConversationEntry` to the canonical contract JSON shape.
pub fn entry_to_json(entry: &ConversationEntry) -> Value {
    let mut map = Map::new();
    match entry.kind.as_ref() {
        Some(conversation_entry::Kind::Message(m)) => {
            let kind = match MessageKind::try_from(m.kind).unwrap_or(MessageKind::Assistant) {
                MessageKind::User => "user",
                MessageKind::Assistant => "assistant",
                MessageKind::Compaction => "compaction",
                MessageKind::NewConversation => "new_conversation",
                MessageKind::Unspecified => "assistant",
            };
            map.insert("id".to_owned(), Value::String(m.id.clone()));
            map.insert("kind".to_owned(), Value::String(kind.to_owned()));
            map.insert("text".to_owned(), Value::String(m.text.clone()));
            if let Some(ref at) = m.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
            if let Some(ref u) = m.usage {
                map.insert("usage".to_owned(), usage_to_json(u));
            }
            if m.continues {
                map.insert("continues".to_owned(), Value::Bool(true));
            }
        }
        Some(conversation_entry::Kind::Thinking(t)) => {
            map.insert("id".to_owned(), Value::String(t.id.clone()));
            map.insert("kind".to_owned(), Value::String("thinking".to_owned()));
            map.insert("text".to_owned(), Value::String(t.text.clone()));
            if let Some(ref at) = t.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
            if let Some(ref u) = t.usage {
                map.insert("usage".to_owned(), usage_to_json(u));
            }
            if t.continues {
                map.insert("continues".to_owned(), Value::Bool(true));
            }
        }
        Some(conversation_entry::Kind::ToolCall(c)) => {
            let tool = match ToolKind::try_from(c.tool).unwrap_or(ToolKind::Other) {
                ToolKind::Command => "command",
                ToolKind::File => "file",
                ToolKind::Edit => "edit",
                ToolKind::Search => "search",
                ToolKind::Agent => "agent",
                ToolKind::Other | ToolKind::Unspecified => "other",
            };
            map.insert("id".to_owned(), Value::String(c.id.clone()));
            map.insert("kind".to_owned(), Value::String("tool_call".to_owned()));
            map.insert("toolUseId".to_owned(), Value::String(c.tool_use_id.clone()));
            map.insert("tool".to_owned(), Value::String(tool.to_owned()));
            map.insert("name".to_owned(), Value::String(c.name.clone()));
            map.insert("text".to_owned(), Value::String(c.text.clone()));
            if let Some(ref s) = c.scope {
                map.insert("scope".to_owned(), Value::String(s.clone()));
            }
            if let Some(ref f) = c.file {
                map.insert("file".to_owned(), Value::String(f.clone()));
            }
            if c.has_input {
                let pairs: Vec<Value> = c
                    .input
                    .iter()
                    .map(|p| json!({ "key": p.key, "value": p.value }))
                    .collect();
                map.insert("input".to_owned(), Value::Array(pairs));
            }
            if let Some(ref d) = c.description {
                map.insert("description".to_owned(), Value::String(d.clone()));
            }
            if let Some(ref a) = c.agent_type {
                map.insert("agentType".to_owned(), Value::String(a.clone()));
            }
            if let Some(ref ask) = c.ask {
                let mut am = Map::new();
                if let Some(ref h) = ask.header {
                    am.insert("header".to_owned(), Value::String(h.clone()));
                }
                am.insert("question".to_owned(), Value::String(ask.question.clone()));
                am.insert(
                    "options".to_owned(),
                    Value::Array(
                        ask.options
                            .iter()
                            .map(|o| {
                                let mut om = Map::new();
                                om.insert("label".to_owned(), Value::String(o.label.clone()));
                                if let Some(ref desc) = o.description {
                                    om.insert(
                                        "description".to_owned(),
                                        Value::String(desc.clone()),
                                    );
                                }
                                Value::Object(om)
                            })
                            .collect(),
                    ),
                );
                if ask.several {
                    am.insert("several".to_owned(), Value::Bool(true));
                }
                map.insert("ask".to_owned(), Value::Object(am));
            }
            if let Some(ref p) = c.parent {
                map.insert("parent".to_owned(), Value::String(p.clone()));
            }
            if let Some(ref at) = c.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
            if let Some(ref u) = c.usage {
                map.insert("usage".to_owned(), usage_to_json(u));
            }
        }
        Some(conversation_entry::Kind::ToolResult(r)) => {
            let status =
                match ToolResultStatus::try_from(r.status).unwrap_or(ToolResultStatus::Done) {
                    ToolResultStatus::Failed => "failed",
                    ToolResultStatus::Interrupted => "interrupted",
                    ToolResultStatus::Done | ToolResultStatus::Unspecified => "done",
                };
            map.insert("id".to_owned(), Value::String(r.id.clone()));
            map.insert("kind".to_owned(), Value::String("tool_result".to_owned()));
            map.insert("toolUseId".to_owned(), Value::String(r.tool_use_id.clone()));
            map.insert("status".to_owned(), Value::String(status.to_owned()));
            map.insert("text".to_owned(), Value::String(r.text.clone()));
            map.insert("lineCount".to_owned(), json!(r.line_count));
            if let Some(ec) = r.exit_code {
                map.insert("exitCode".to_owned(), json!(ec));
            }
            if let Some(fl) = r.first_line {
                map.insert("firstLine".to_owned(), json!(fl));
            }
            if let Some(tl) = r.total_lines {
                map.insert("totalLines".to_owned(), json!(tl));
            }
            if r.has_hunks {
                map.insert("hunks".to_owned(), hunks_to_json(&r.hunks));
            }
            if let Some(added) = r.added {
                map.insert("added".to_owned(), json!(added));
            }
            if let Some(removed) = r.removed {
                map.insert("removed".to_owned(), json!(removed));
            }
            if let Some(bg) = r.background {
                map.insert("background".to_owned(), json!(bg));
            }
            if let Some(ref tid) = r.task_id {
                map.insert("taskId".to_owned(), Value::String(tid.clone()));
            }
            if let Some(tc) = r.tool_count {
                map.insert("toolCount".to_owned(), json!(tc));
            }
            if r.has_duration_ms {
                map.insert("durationMs".to_owned(), json!(r.duration_ms));
            }
            if let Some(ref p) = r.parent {
                map.insert("parent".to_owned(), Value::String(p.clone()));
            }
            if let Some(ref at) = r.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        Some(conversation_entry::Kind::Notice(n)) => {
            let tone = match NoticeTone::try_from(n.tone).unwrap_or(NoticeTone::Stopped) {
                NoticeTone::Done => "done",
                NoticeTone::Failed => "failed",
                NoticeTone::Stopped | NoticeTone::Unspecified => "stopped",
            };
            map.insert("id".to_owned(), Value::String(n.id.clone()));
            map.insert("kind".to_owned(), Value::String("notice".to_owned()));
            map.insert("text".to_owned(), Value::String(n.text.clone()));
            map.insert("tone".to_owned(), Value::String(tone.to_owned()));
            if let Some(mt) = n.mid_turn {
                map.insert("midTurn".to_owned(), json!(mt));
            }
            if let Some(ref tuid) = n.tool_use_id {
                map.insert("toolUseId".to_owned(), Value::String(tuid.clone()));
            }
            if let Some(ref res) = n.result {
                map.insert("result".to_owned(), Value::String(res.clone()));
            }
            if let Some(tc) = n.tool_count {
                map.insert("toolCount".to_owned(), json!(tc));
            }
            if n.has_duration_ms {
                map.insert("durationMs".to_owned(), json!(n.duration_ms));
            }
            if let Some(ref at) = n.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        Some(conversation_entry::Kind::Command(c)) => {
            map.insert("id".to_owned(), Value::String(c.id.clone()));
            map.insert("kind".to_owned(), Value::String("command".to_owned()));
            map.insert("text".to_owned(), Value::String(c.text.clone()));
            if let Some(ref at) = c.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        Some(conversation_entry::Kind::CommandOutput(o)) => {
            map.insert("id".to_owned(), Value::String(o.id.clone()));
            map.insert(
                "kind".to_owned(),
                Value::String("command_output".to_owned()),
            );
            map.insert("text".to_owned(), Value::String(o.text.clone()));
            if let Some(ref at) = o.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        Some(conversation_entry::Kind::Permission(p)) => {
            map.insert("id".to_owned(), Value::String(p.id.clone()));
            map.insert("kind".to_owned(), Value::String("permission".to_owned()));
            map.insert("toolUseId".to_owned(), Value::String(p.tool_use_id.clone()));
            map.insert("question".to_owned(), Value::String(p.question.clone()));
            map.insert(
                "options".to_owned(),
                Value::Array(
                    p.options
                        .iter()
                        .map(|o| json!({ "key": o.key, "text": o.text }))
                        .collect(),
                ),
            );
            if let Some(ref esc) = p.escape {
                map.insert("escape".to_owned(), Value::String(esc.clone()));
            }
            if let Some(ref cmd) = p.command {
                map.insert("command".to_owned(), Value::String(cmd.clone()));
            }
            if p.has_hunks {
                map.insert("hunks".to_owned(), hunks_to_json(&p.hunks));
            }
            if let Some(added) = p.added {
                map.insert("added".to_owned(), json!(added));
            }
            if let Some(removed) = p.removed {
                map.insert("removed".to_owned(), json!(removed));
            }
            if let Some(ref at) = p.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        Some(conversation_entry::Kind::Plan(p)) => {
            map.insert("id".to_owned(), Value::String(p.id.clone()));
            map.insert("kind".to_owned(), Value::String("plan".to_owned()));
            map.insert("replace".to_owned(), Value::Bool(p.replace));
            let tasks: Vec<Value> = p
                .tasks
                .iter()
                .map(|t| {
                    let status = match PlanTaskStatus::try_from(t.status)
                        .unwrap_or(PlanTaskStatus::Pending)
                    {
                        PlanTaskStatus::InProgress => "in_progress",
                        PlanTaskStatus::Completed => "completed",
                        PlanTaskStatus::Pending | PlanTaskStatus::Unspecified => "pending",
                    };
                    let mut tm = Map::new();
                    tm.insert("key".to_owned(), Value::String(t.key.clone()));
                    if let Some(ref text) = t.text {
                        tm.insert("text".to_owned(), Value::String(text.clone()));
                    }
                    if let Some(ref active) = t.active {
                        tm.insert("active".to_owned(), Value::String(active.clone()));
                    }
                    tm.insert("status".to_owned(), Value::String(status.to_owned()));
                    Value::Object(tm)
                })
                .collect();
            map.insert("tasks".to_owned(), Value::Array(tasks));
            if let Some(ref at) = p.at {
                map.insert("at".to_owned(), Value::String(at.clone()));
            }
        }
        None => {}
    }
    Value::Object(map)
}

/// Parses a contract JSON `ConversationEntry` into its protobuf representation.
pub fn entry_from_json(val: &Value) -> Option<ConversationEntry> {
    let obj = val.as_object()?;
    let id = obj.get("id")?.as_str()?.to_owned();
    let kind_str = obj.get("kind")?.as_str()?;
    let at = obj.get("at").and_then(Value::as_str).map(ToOwned::to_owned);
    let usage = obj.get("usage").and_then(usage_from_json);

    let kind = match kind_str {
        "user" | "assistant" | "compaction" | "new_conversation" => {
            let mk = match kind_str {
                "user" => MessageKind::User,
                "assistant" => MessageKind::Assistant,
                "compaction" => MessageKind::Compaction,
                _ => MessageKind::NewConversation,
            };
            conversation_entry::Kind::Message(MessageEntry {
                id,
                kind: mk as i32,
                text: obj.get("text")?.as_str()?.to_owned(),
                at,
                usage,
                continues: obj.get("continues").and_then(Value::as_bool) == Some(true),
                ask: None,
            })
        }
        "thinking" => conversation_entry::Kind::Thinking(ThinkingEntry {
            id,
            text: obj.get("text")?.as_str()?.to_owned(),
            at,
            usage,
            continues: obj.get("continues").and_then(Value::as_bool) == Some(true),
        }),
        "tool_call" => {
            let tool = match obj.get("tool")?.as_str()? {
                "command" => ToolKind::Command,
                "file" => ToolKind::File,
                "edit" => ToolKind::Edit,
                "search" => ToolKind::Search,
                "agent" => ToolKind::Agent,
                _ => ToolKind::Other,
            };
            let (input, has_input) = match obj.get("input").and_then(Value::as_array) {
                Some(arr) => (
                    arr.iter()
                        .filter_map(|p| {
                            let po = p.as_object()?;
                            Some(ToolInputPair {
                                key: po.get("key")?.as_str()?.to_owned(),
                                value: po.get("value")?.as_str()?.to_owned(),
                            })
                        })
                        .collect(),
                    true,
                ),
                None => (Vec::new(), false),
            };
            let ask = obj.get("ask").and_then(Value::as_object).and_then(|a| {
                let options = a
                    .get("options")?
                    .as_array()?
                    .iter()
                    .filter_map(|o| {
                        let oo = o.as_object()?;
                        Some(AskOption {
                            label: oo.get("label")?.as_str()?.to_owned(),
                            description: oo
                                .get("description")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            keys: Vec::new(),
                        })
                    })
                    .collect();
                Some(ConversationAsk {
                    header: a
                        .get("header")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    question: a.get("question")?.as_str()?.to_owned(),
                    options,
                    several: a.get("several").and_then(Value::as_bool) == Some(true),
                    questions: Vec::new(),
                    start: Vec::new(),
                    next: Vec::new(),
                    submit: Vec::new(),
                })
            });
            conversation_entry::Kind::ToolCall(ToolCallEntry {
                id,
                tool_use_id: obj.get("toolUseId")?.as_str()?.to_owned(),
                tool: tool as i32,
                name: obj.get("name")?.as_str()?.to_owned(),
                text: obj.get("text")?.as_str()?.to_owned(),
                scope: obj
                    .get("scope")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                file: obj
                    .get("file")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                input,
                has_input,
                description: obj
                    .get("description")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                agent_type: obj
                    .get("agentType")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                ask,
                parent: obj
                    .get("parent")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                at,
                usage,
            })
        }
        "tool_result" => {
            let status = match obj.get("status")?.as_str()? {
                "done" => ToolResultStatus::Done,
                "failed" => ToolResultStatus::Failed,
                "interrupted" => ToolResultStatus::Interrupted,
                _ => return None,
            };
            let (hunks, has_hunks) = match obj.get("hunks") {
                Some(v) => (hunks_from_json(v)?, true),
                None => (Vec::new(), false),
            };
            let duration_ms_opt = obj.get("durationMs").and_then(Value::as_u64);
            conversation_entry::Kind::ToolResult(ToolResultEntry {
                id,
                tool_use_id: obj.get("toolUseId")?.as_str()?.to_owned(),
                status: status as i32,
                text: obj.get("text")?.as_str()?.to_owned(),
                line_count: obj.get("lineCount")?.as_u64()? as u32,
                exit_code: obj
                    .get("exitCode")
                    .and_then(Value::as_i64)
                    .map(|v| v as i32),
                first_line: obj
                    .get("firstLine")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                total_lines: obj
                    .get("totalLines")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                hunks,
                has_hunks,
                added: obj.get("added").and_then(Value::as_u64).map(|v| v as u32),
                removed: obj.get("removed").and_then(Value::as_u64).map(|v| v as u32),
                background: obj.get("background").and_then(Value::as_bool),
                task_id: obj
                    .get("taskId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                tool_count: obj
                    .get("toolCount")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                has_duration_ms: duration_ms_opt.is_some(),
                duration_ms: duration_ms_opt.unwrap_or(0),
                parent: obj
                    .get("parent")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                at,
            })
        }
        "notice" => {
            let tone = match obj.get("tone")?.as_str()? {
                "done" => NoticeTone::Done,
                "failed" => NoticeTone::Failed,
                "stopped" => NoticeTone::Stopped,
                _ => return None,
            };
            let duration_ms_opt = obj.get("durationMs").and_then(Value::as_u64);
            conversation_entry::Kind::Notice(NoticeEntry {
                id,
                text: obj.get("text")?.as_str()?.to_owned(),
                tone: tone as i32,
                mid_turn: obj.get("midTurn").and_then(Value::as_bool),
                tool_use_id: obj
                    .get("toolUseId")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                result: obj
                    .get("result")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                tool_count: obj
                    .get("toolCount")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                has_duration_ms: duration_ms_opt.is_some(),
                duration_ms: duration_ms_opt.unwrap_or(0),
                at,
            })
        }
        "command" => conversation_entry::Kind::Command(CommandEntry {
            id,
            text: obj.get("text")?.as_str()?.to_owned(),
            at,
        }),
        "command_output" => conversation_entry::Kind::CommandOutput(CommandOutputEntry {
            id,
            text: obj.get("text")?.as_str()?.to_owned(),
            at,
        }),
        "permission" => {
            let options: Vec<PermissionOption> = obj
                .get("options")?
                .as_array()?
                .iter()
                .filter_map(|o| {
                    let oo = o.as_object()?;
                    let key = oo.get("key")?.as_str()?;
                    if !PERMISSION_KEYS.contains(&key) {
                        return None;
                    }
                    Some(PermissionOption {
                        key: key.to_owned(),
                        text: oo.get("text")?.as_str()?.to_owned(),
                    })
                })
                .collect();
            if options.is_empty() {
                return None;
            }
            let (hunks, has_hunks) = match obj.get("hunks") {
                Some(v) => (hunks_from_json(v)?, true),
                None => (Vec::new(), false),
            };
            conversation_entry::Kind::Permission(PermissionEntry {
                id,
                tool_use_id: obj.get("toolUseId")?.as_str()?.to_owned(),
                question: obj.get("question")?.as_str()?.to_owned(),
                options,
                escape: obj
                    .get("escape")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                command: obj
                    .get("command")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                hunks,
                has_hunks,
                added: obj.get("added").and_then(Value::as_u64).map(|v| v as u32),
                removed: obj.get("removed").and_then(Value::as_u64).map(|v| v as u32),
                at,
                files: Vec::new(),
                has_files: false,
            })
        }
        "plan" => {
            let tasks: Vec<PlanTask> = obj
                .get("tasks")?
                .as_array()?
                .iter()
                .filter_map(|t| {
                    let to = t.as_object()?;
                    let status = match to.get("status")?.as_str()? {
                        "pending" => PlanTaskStatus::Pending,
                        "in_progress" => PlanTaskStatus::InProgress,
                        "completed" => PlanTaskStatus::Completed,
                        _ => return None,
                    };
                    Some(PlanTask {
                        key: to.get("key")?.as_str()?.to_owned(),
                        text: to
                            .get("text")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                        active: to
                            .get("active")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                        status: status as i32,
                    })
                })
                .collect();
            conversation_entry::Kind::Plan(PlanEntry {
                id,
                replace: obj.get("replace")?.as_bool()?,
                tasks,
                at,
            })
        }
        _ => return None,
    };

    Some(ConversationEntry { kind: Some(kind) })
}

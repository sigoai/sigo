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

use crate::images::MAX_TERMINAL_IMAGE_BYTES;
use crate::{AGY_BRIDGE_APP, MAX_CONVERSATION_MESSAGE_CHARS};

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

mod codec;
pub use codec::*;

//! Claude Code (`claude-agent-sdk`) coding-plan CLI adapter: argument builder and stateful
//! `stream-json` decoder matching `packages/pi-brain-adapter/src/claude-stream.ts`.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;

use super::{DISABLED_NATIVE_TOOLS, is_default_model_placeholder};
use crate::turns::provider::ProviderStreamEvent;

pub const MAX_CLAUDE_EVENT_BYTES: usize = 4 * 1024 * 1024;

pub fn build_claude_args(
    model_id: &str,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&str>,
    mcp_config_path: Option<&Path>,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("claude-agent-sdk", model_id);
    let mut args = vec![
        "--print".to_owned(),
        "--output-format".to_owned(),
        "stream-json".to_owned(),
        "--verbose".to_owned(),
        "--include-partial-messages".to_owned(),
        "--tools".to_owned(),
        String::new(),
        "--disallowedTools".to_owned(),
        DISABLED_NATIVE_TOOLS.to_owned(),
    ];
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_owned());
    }
    if let Some(level) = effort.filter(|s| !s.is_empty()) {
        args.push("--effort".to_owned());
        args.push(level.to_owned());
    }
    if let Some(cfg) = mcp_config_path {
        args.push("--strict-mcp-config".to_owned());
        args.push("--mcp-config".to_owned());
        args.push(cfg.to_string_lossy().into_owned());
    }
    if mode_delta && let Some(sid) = cli_session_id {
        args.push("--resume".to_owned());
        args.push(sid.to_owned());
    }
    args
}

/// Stateful decoder for Claude Code `--output-format stream-json --include-partial-messages`.
#[derive(Default)]
pub struct ClaudeStreamDecoder {
    active_message_id: Option<String>,
    streamed_text: HashMap<(String, usize), String>,
    complete_block_count: HashMap<String, usize>,
    open_tools: HashMap<String, String>,
}

impl ClaudeStreamDecoder {
    pub fn take_partial(&mut self, envelope: &Value) -> Option<ProviderStreamEvent> {
        let wire = envelope.get("event")?;
        let ev_type = wire.get("type").and_then(Value::as_str)?;
        if ev_type == "message_start" {
            if let Some(id) = wire
                .get("message")
                .and_then(|m| m.get("id"))
                .and_then(Value::as_str)
            {
                self.active_message_id = Some(id.to_owned());
            }
            return None;
        }
        let msg_id = envelope
            .get("api_message_id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| self.active_message_id.clone());

        if ev_type == "content_block_start" {
            let index = wire.get("index").and_then(Value::as_u64)? as usize;
            let block = wire.get("content_block")?;
            let block_type = block.get("type").and_then(Value::as_str)?;
            if block_type == "tool_use" {
                let id = block.get("id").and_then(Value::as_str)?.to_owned();
                let name = block.get("name").and_then(Value::as_str)?.to_owned();
                if self.open_tools.contains_key(&id) {
                    return None;
                }
                self.open_tools.insert(id.clone(), name.clone());
                return Some(ProviderStreamEvent::ToolStarted { id, name });
            }
            if block_type == "thinking" {
                return Some(ProviderStreamEvent::Thinking);
            }
            if block_type == "text" {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_deref(), index, text);
            }
        }
        if ev_type == "content_block_delta" {
            let index = wire.get("index").and_then(Value::as_u64)? as usize;
            let delta = wire.get("delta")?;
            if delta.get("type").and_then(Value::as_str) == Some("text_delta") {
                let text = delta.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_deref(), index, text);
            }
        }
        None
    }

    fn append_text(
        &mut self,
        msg_id: Option<&str>,
        index: usize,
        delta: &str,
    ) -> Option<ProviderStreamEvent> {
        let id = msg_id?;
        if delta.is_empty() {
            return None;
        }
        let completed = self.complete_block_count.get(id).copied().unwrap_or(0);
        if index < completed {
            return None;
        }
        let entry = self
            .streamed_text
            .entry((id.to_owned(), index))
            .or_default();
        entry.push_str(delta);
        Some(ProviderStreamEvent::TextDelta(delta.to_owned()))
    }

    pub fn take_assistant(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
        let mut out = Vec::new();
        if let Some(text) = envelope.get("text").and_then(Value::as_str) {
            if !text.is_empty() {
                out.push(ProviderStreamEvent::TextDelta(text.to_owned()));
            }
            return out;
        }
        let Some(message) = envelope.get("message") else {
            return out;
        };
        let Some(content) = message.get("content").and_then(Value::as_array) else {
            return out;
        };
        let msg_id = message
            .get("id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| self.active_message_id.clone());
        let start_index = msg_id
            .as_deref()
            .and_then(|id| self.complete_block_count.get(id).copied())
            .unwrap_or(0);
        if let Some(ref id) = msg_id {
            *self.complete_block_count.entry(id.clone()).or_insert(0) += content.len();
        }
        for (offset, block) in content.iter().enumerate() {
            if block.get("type").and_then(Value::as_str) != Some("text") {
                continue;
            }
            let Some(text) = block.get("text").and_then(Value::as_str) else {
                continue;
            };
            let index = start_index + offset;
            let prefix = msg_id
                .as_ref()
                .and_then(|id| self.streamed_text.remove(&(id.clone(), index)))
                .unwrap_or_default();
            if let Some(suffix) = text.strip_prefix(&prefix) {
                if !suffix.is_empty() {
                    out.push(ProviderStreamEvent::TextDelta(suffix.to_owned()));
                }
            } else if !text.is_empty() {
                out.push(ProviderStreamEvent::TextDelta(text.to_owned()));
            }
        }
        out
    }

    pub fn take_user(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
        let mut out = Vec::new();
        let Some(content) = envelope
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            return out;
        };
        for block in content {
            if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let Some(id) = block.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            if let Some(name) = self.open_tools.remove(id) {
                out.push(ProviderStreamEvent::ToolFinished {
                    id: id.to_owned(),
                    name,
                });
            }
        }
        out
    }

    pub fn finish_tools(&mut self) -> Vec<ProviderStreamEvent> {
        self.open_tools
            .drain()
            .map(|(id, name)| ProviderStreamEvent::ToolFinished { id, name })
            .collect()
    }
}

pub fn extract_claude_assistant_text(obj: &Value) -> Option<String> {
    if let Some(t) = obj.get("text").and_then(Value::as_str) {
        return Some(t.to_owned());
    }
    let content = obj
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)?;
    let mut parts = String::new();
    for block in content {
        if block.get("type").and_then(Value::as_str) == Some("text")
            && let Some(t) = block.get("text").and_then(Value::as_str)
        {
            parts.push_str(t);
        }
    }
    (!parts.is_empty()).then_some(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_stream_decoder_does_not_duplicate_streamed_text() {
        let mut decoder = ClaudeStreamDecoder::default();
        assert!(
            decoder
                .take_partial(&serde_json::json!({
                    "type": "stream_event",
                    "event": { "type": "message_start", "message": { "id": "msg_1" } }
                }))
                .is_none()
        );
        let ev1 = decoder.take_partial(&serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Hello " } }
        }));
        assert!(matches!(ev1, Some(ProviderStreamEvent::TextDelta(ref s)) if s == "Hello "));
        let ev2 = decoder.take_partial(&serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "world" } }
        }));
        assert!(matches!(ev2, Some(ProviderStreamEvent::TextDelta(ref s)) if s == "world"));

        let assistant = decoder.take_assistant(&serde_json::json!({
            "type": "assistant",
            "message": { "id": "msg_1", "content": [{ "type": "text", "text": "Hello world" }] }
        }));
        assert!(assistant.is_empty());
    }

    #[test]
    fn claude_args_include_resume_only_in_delta_mode() {
        let seed = build_claude_args("claude-sonnet-4-5", None, false, Some("sess_1"), None);
        assert!(!seed.contains(&"--resume".to_owned()));
        assert!(seed.contains(&"--model".to_owned()));

        let delta = build_claude_args("claude-sonnet-4-5", None, true, Some("sess_1"), None);
        let pos = delta.iter().position(|a| a == "--resume").unwrap();
        assert_eq!(delta[pos + 1], "sess_1");
    }

    #[test]
    fn claude_args_pass_effort_and_omit_model_at_default() {
        let args = build_claude_args("default", Some("xhigh"), false, None, None);
        assert!(!args.contains(&"--model".to_owned()));
        assert_eq!(
            &args[args.len() - 2..],
            &["--effort".to_owned(), "xhigh".to_owned()]
        );

        let no_effort = build_claude_args("default", None, false, None, None);
        assert!(!no_effort.contains(&"--effort".to_owned()));
    }
}

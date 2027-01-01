//! Claude Code (`claude-agent-sdk`) coding-plan CLI adapter: argument builder, the user message
//! for its stdin and stateful `stream-json` decoder.
use sigo_types::id::{CliSessionId, ModelId, ProviderMessageId, ToolCallId};

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::Value;
use tokio::process::Command;

use super::mcp_bridge::MCP_SERVER_NAME;
use super::prompt::{Prompt, PromptPart};
use super::{DISABLED_NATIVE_TOOLS, is_default_model_placeholder};
use crate::turns::http_tools::HttpApi;
use crate::turns::provider::ProviderStreamEvent;

pub(crate) const MAX_CLAUDE_EVENT_BYTES: usize = 4 * 1024 * 1024;

pub(super) const MINIMUM_ISOLATED_VERSION: Option<[u32; 3]> = None;
/// Older ones do not know every argument of [`build_claude_args`].
pub(super) const MINIMUM_SEEING_VERSION: Option<[u32; 3]> = Some([2, 1, 0]);

/// Claude Code says itself whether a call of a tool that Sigo did not give was refused, so the text
/// before such a call can be shown (ADR-0032).
pub(super) const SHOWS_TEXT_AS_WRITTEN: bool = true;

/// What an event says about the tools that Sigo did not give to a turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ForeignTool {
    Nothing,
    /// The model wants one. Nothing ran yet, and Claude Code has to refuse it.
    Wanted,
    /// One ran, or nobody can tell.
    Ran,
}

/// Follows the calls of tools that Sigo did not give, through one turn. A call is harmless only when
/// Claude Code did not offer the tool, and then marked the result of this call as one without a target.
/// Everything else counts as a call that ran: another mark, no mark, no result before the model goes on.
#[derive(Default)]
pub(super) struct ForeignCalls {
    /// The tools that the program offers, once `init` said so.
    offered: Option<HashSet<String>>,
    /// Calls whose result is still to come.
    open: HashSet<ToolCallId>,
    settled: HashSet<ToolCallId>,
}

impl ForeignCalls {
    /// Whether a call is left of which nobody knows what came of it.
    pub(super) fn any_open(&self) -> bool {
        !self.open.is_empty()
    }

    pub(super) fn observe(&mut self, event: &Value, allowed: &HashSet<&str>) -> ForeignTool {
        let blocks: &[Value] = match event["type"].as_str() {
            Some("system") if event["subtype"] == "init" => {
                let tools = event["tools"].as_array();
                let name = |tool: &Value| tool.as_str().map(ToOwned::to_owned);
                self.offered = tools.map(|tools| tools.iter().filter_map(name).collect());
                return ForeignTool::Nothing;
            }
            Some("user") => return self.take_results(event),
            Some("result") if self.any_open() => return ForeignTool::Ran,
            Some("stream_event") => {
                if event.pointer("/event/type").and_then(Value::as_str) == Some("message_start")
                    && self.any_open()
                {
                    return ForeignTool::Ran;
                }
                event
                    .pointer("/event/content_block")
                    .map_or(&[], std::slice::from_ref)
            }
            Some("assistant") => event
                .pointer("/message/content")
                .and_then(Value::as_array)
                .map_or(&[], Vec::as_slice),
            _ => &[],
        };
        let mut wanted = ForeignTool::Nothing;
        for block in blocks {
            let name = match block["type"].as_str() {
                Some("tool_use") => block["name"].as_str(),
                // These run at the provider.
                Some("server_tool_use" | "mcp_tool_use") => return ForeignTool::Ran,
                _ => continue,
            };
            if name.is_some_and(|name| allowed.iter().any(|tool| full_tool_name(tool) == name)) {
                continue;
            }
            let id = block["id"].as_str().and_then(|id| id.parse().ok());
            let (Some(name), Some(id), Some(offered)) = (name, id, &self.offered) else {
                return ForeignTool::Ran;
            };
            if offered.contains(name) || event["parent_tool_use_id"].is_string() {
                return ForeignTool::Ran;
            }
            // The stream and the whole message both tell of the call, and the result can come between.
            if !self.settled.contains(&id) {
                self.open.insert(id);
            }
            wanted = ForeignTool::Wanted;
        }
        wanted
    }

    fn take_results(&mut self, event: &Value) -> ForeignTool {
        let content = event.pointer("/message/content").and_then(Value::as_array);
        for result in content.into_iter().flatten() {
            let Some(id) = result["tool_use_id"].as_str() else {
                continue;
            };
            let Some(call) = self.open.take(id) else {
                continue;
            };
            // Claude Code writes the mark beside the message. What a tool gives back is inside of it.
            let marks = event["tool_result_meta"].as_array();
            let refused = result["is_error"] == true
                && marks.into_iter().flatten().any(|mark| {
                    mark["id"] == id
                        && mark["call_ended"] == "target_unavailable"
                        && mark["permission_decision"].is_null()
                });
            if !refused {
                return ForeignTool::Ran;
            }
            self.settled.insert(call);
        }
        ForeignTool::Nothing
    }
}

pub(crate) fn build_claude_args(
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    mcp_config_path: Option<&Path>,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("claude-agent-sdk", model_id);
    let mut args = vec![
        "--print".to_owned(),
        "--input-format".to_owned(),
        "stream-json".to_owned(),
        "--output-format".to_owned(),
        "stream-json".to_owned(),
        "--verbose".to_owned(),
        "--include-partial-messages".to_owned(),
        // The only sign of when it takes up a message that came during a turn.
        "--replay-user-messages".to_owned(),
        "--setting-sources".to_owned(),
        String::new(),
        "--disable-slash-commands".to_owned(),
        "--no-chrome".to_owned(),
        "--strict-mcp-config".to_owned(),
        "--tools".to_owned(),
        String::new(),
        "--disallowedTools".to_owned(),
        DISABLED_NATIVE_TOOLS.to_owned(),
    ];
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_string());
    }
    if let Some(level) = effort.filter(|s| !s.is_empty()) {
        args.push("--effort".to_owned());
        args.push(level.to_owned());
    }
    if let Some(cfg) = mcp_config_path {
        args.push("--mcp-config".to_owned());
        args.push(cfg.to_string_lossy().into_owned());
        // Nobody can answer a permission prompt here. The bridge runs a tool only for its turn.
        args.push("--allowedTools".to_owned());
        args.push(format!("mcp__{MCP_SERVER_NAME}"));
    }
    if mode_delta && let Some(sid) = cli_session_id {
        args.push("--resume".to_owned());
        args.push(sid.to_string());
    }
    args
}

/// The line that Claude Code reads from stdin for a turn: a `stream-json` user message that holds the
/// whole prompt, each picture where it came. Claude Code repeats it with `id` when it takes it up.
pub(super) fn user_message(prompt: &Prompt, id: uuid::Uuid) -> String {
    let blocks = prompt.parts().iter().map(|part| match part {
        PromptPart::Text(text) => serde_json::json!({ "type": "text", "text": text }),
        PromptPart::Picture(picture) => HttpApi::AnthropicMessages.picture(picture),
    });
    let content: Vec<Value> = blocks.collect();
    let message = serde_json::json!({
        "type": "user",
        "uuid": id.to_string(),
        "message": { "role": "user", "content": content },
    });
    format!("{message}\n")
}

/// The ID of the user message that Claude Code takes up with this event.
pub(super) fn taken_up(event: &Value) -> Option<uuid::Uuid> {
    let is_replay = event["type"] == "user" && event["isReplay"] == true;
    let id = event["uuid"].as_str().filter(|_| is_replay)?;
    uuid::Uuid::try_parse(id).ok()
}

/// The line that makes Claude Code end the turn it works on and wait for the next one. It answers with
/// a `control_response` for `id`.
pub(super) fn interrupt(id: &str) -> String {
    let request = serde_json::json!({
        "type": "control_request",
        "request_id": id,
        "request": { "subtype": "interrupt" },
    });
    format!("{request}\n")
}

/// The environment of a process, over what the owner's login shell sets.
pub(super) fn set_environment(command: &mut Command, directory: &Path) {
    // Claude Code writes each picture of a prompt to its folder for temporary files and leaves it
    // there. Sigo clears this one after each turn.
    command.env("CLAUDE_CODE_TMPDIR", directory);
    // Claude Code replaces `@path` in a prompt with that file, also without any tool. A prompt holds
    // the words of other people, so they could read files of this computer.
    command.env("CLAUDE_CODE_DISABLE_ATTACHMENTS", "1");
    if let Some(dir) = chosen_config_dir() {
        command.env("CLAUDE_CONFIG_DIR", dir);
    }
}

/// The folder that the owner chose with `CLAUDE_CONFIG_DIR`. Claude Code keeps another sign-in for
/// each value, also for the default folder, so the CLI gets the variable only when the owner set it.
fn chosen_config_dir() -> Option<PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
}

pub(crate) fn config_dir() -> Option<PathBuf> {
    chosen_config_dir()
        .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".claude")))
}

/// Read only the owner's explicit Sigo denials. Passing the settings file to Claude
/// would also load hooks, plugins and instructions into the Bot's turn.
pub(super) async fn owner_denials(declared: &HashSet<&str>) -> std::io::Result<Vec<String>> {
    let Some(path) = config_dir() else {
        return Ok(Vec::new());
    };
    let path = path.join("settings.json");
    let settings = match tokio::fs::read(path).await {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .map_err(|_| std::io::Error::other("Check Claude Code's settings and try again."))?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let rules = settings
        .pointer("/permissions/deny")
        .and_then(Value::as_array);
    let denied: HashSet<&str> = rules
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|rule| rule.split('(').next().unwrap_or(rule).trim())
        .collect();
    let mut names: Vec<String> = declared
        .iter()
        .filter(|name| {
            denied.contains("mcp__sigo")
                || denied.contains("mcp__sigo__*")
                || denied.contains(full_tool_name(name).as_str())
        })
        .map(|&name| name.to_owned())
        .collect();
    names.sort_unstable();
    Ok(names)
}

/// The tools of this turn that Claude Code took away when it started, as a deny rule in the owner's
/// settings does. `init` is its first event. Tells nothing while the bridge is not connected.
pub(crate) fn denied_at_start(init: &Value, declared: &HashSet<&str>) -> Vec<String> {
    let is_connected = |server: &Value| {
        server.get("name").and_then(Value::as_str) == Some(MCP_SERVER_NAME)
            && server.get("status").and_then(Value::as_str) == Some("connected")
    };
    let servers = init.get("mcp_servers").and_then(Value::as_array);
    let (Some(tools), true) = (
        init.get("tools").and_then(Value::as_array),
        servers.is_some_and(|servers| servers.iter().any(is_connected)),
    ) else {
        return Vec::new();
    };
    let offered: HashSet<&str> = tools.iter().filter_map(Value::as_str).collect();
    let mut denied: Vec<String> = declared
        .iter()
        .filter(|name| !offered.contains(full_tool_name(name).as_str()))
        .map(|&name| name.to_owned())
        .collect();
    denied.sort_unstable();
    denied
}

/// The tools of Sigo that Claude Code refused to run in a turn. `result` is its last event.
pub(crate) fn denied_calls(result: &Value) -> Vec<String> {
    let prefix = full_tool_name("");
    let denials = result.get("permission_denials").and_then(Value::as_array);
    let mut denied: Vec<String> = denials
        .into_iter()
        .flatten()
        .filter_map(|denial| denial.get("tool_name")?.as_str()?.strip_prefix(&prefix))
        .map(ToOwned::to_owned)
        .collect();
    denied.sort_unstable();
    denied.dedup();
    denied
}

/// A tool of the bridge as Claude Code names it. It writes every other character as `_`.
fn full_tool_name(tool: &str) -> String {
    let tool = tool.replace(
        |c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-',
        "_",
    );
    format!("mcp__{MCP_SERVER_NAME}__{tool}")
}

/// Stateful decoder for Claude Code `--output-format stream-json --include-partial-messages`.
#[derive(Default)]
pub(crate) struct ClaudeStreamDecoder {
    active_message_id: Option<ProviderMessageId>,
    /// The message that said something last.
    said_by: Option<ProviderMessageId>,
    streamed_text: HashMap<(ProviderMessageId, usize), String>,
    complete_block_count: HashMap<ProviderMessageId, usize>,
    open_tools: HashSet<ToolCallId>,
}

impl ClaudeStreamDecoder {
    pub(crate) fn take_partial(&mut self, envelope: &Value) -> Option<ProviderStreamEvent> {
        let wire = envelope.get("event")?;
        let ev_type = wire.get("type").and_then(Value::as_str)?;
        if ev_type == "message_start" {
            if let Some(id) = wire
                .get("message")
                .and_then(|m| m.get("id"))
                .and_then(Value::as_str)
            {
                self.active_message_id = id.parse().ok();
            }
            return None;
        }
        let msg_id = envelope
            .get("api_message_id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok())
            .or_else(|| self.active_message_id.clone());

        if ev_type == "content_block_start" {
            let index = usize::try_from(wire.get("index").and_then(Value::as_u64)?).ok()?;
            let block = wire.get("content_block")?;
            let block_type = block.get("type").and_then(Value::as_str)?;
            if block_type == "tool_use" {
                let id = block.get("id").and_then(Value::as_str)?.parse().ok()?;
                let name = block.get("name").and_then(Value::as_str)?.to_owned();
                if !self.open_tools.insert(id) {
                    return None;
                }
                return Some(ProviderStreamEvent::ToolStarted { name });
            }
            if block_type == "thinking" {
                return Some(ProviderStreamEvent::Thinking);
            }
            if block_type == "text" {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_ref(), index, text);
            }
        }
        if ev_type == "content_block_delta" {
            let index = usize::try_from(wire.get("index").and_then(Value::as_u64)?).ok()?;
            let delta = wire.get("delta")?;
            if delta.get("type").and_then(Value::as_str) == Some("text_delta") {
                let text = delta.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_ref(), index, text);
            }
        }
        None
    }

    fn append_text(
        &mut self,
        msg_id: Option<&ProviderMessageId>,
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
        Some(self.say(msg_id, delta))
    }

    /// The model goes on in another message after it used a tool. The reader sees another paragraph.
    fn say(&mut self, msg_id: Option<&ProviderMessageId>, text: &str) -> ProviderStreamEvent {
        let goes_on = self.said_by.is_none() || self.said_by.as_ref() == msg_id;
        self.said_by = msg_id.cloned().or_else(|| self.said_by.take());
        let gap = if goes_on { "" } else { "\n\n" };
        ProviderStreamEvent::TextDelta(format!("{gap}{text}"))
    }

    pub(crate) fn take_assistant(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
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
            .and_then(|id| id.parse().ok())
            .or_else(|| self.active_message_id.clone());
        let start_index = msg_id
            .as_ref()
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
            // What was streamed is on a screen already, so another version of it is not said again.
            if let Some(suffix) = text.strip_prefix(&prefix).filter(|rest| !rest.is_empty()) {
                out.push(self.say(msg_id.as_ref(), suffix));
            }
        }
        out
    }

    pub(crate) fn take_user(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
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
            if self.open_tools.remove(id) {
                out.push(ProviderStreamEvent::ToolFinished);
            }
        }
        out
    }

    pub(crate) fn has_open_tool(&self) -> bool {
        !self.open_tools.is_empty()
    }

    pub(crate) fn finish_tools(&mut self) -> Vec<ProviderStreamEvent> {
        self.open_tools
            .drain()
            .map(|_| ProviderStreamEvent::ToolFinished)
            .collect()
    }
}

pub(crate) fn extract_claude_assistant_text(obj: &Value) -> Option<String> {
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
    fn the_prompt_is_one_line_with_one_user_message() {
        let prompt = "<system>\nBe \"brief\".\n</system>\n\n[User]: \u{4f60}\u{597d}\n";
        let id = uuid::Uuid::from_u128(7);
        let line = user_message(&Prompt::from(prompt), id);
        assert_eq!(line.find('\n'), Some(line.len() - 1));
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap(),
            serde_json::json!({
                "type": "user",
                "uuid": id.to_string(),
                "message": { "role": "user", "content": [{ "type": "text", "text": prompt }] },
            })
        );
        for resumes in [false, true] {
            let session = "sess_1".parse().unwrap();
            let args = build_claude_args(
                &"default".parse().unwrap(),
                None,
                resumes,
                Some(&session),
                None,
            );
            assert_eq!(args[..3], ["--print", "--input-format", "stream-json"]);
        }
    }

    #[test]
    fn a_path_in_the_prompt_is_never_read_and_no_picture_stays_behind() {
        let mut command = Command::new("claude");
        command.env("CLAUDE_CODE_DISABLE_ATTACHMENTS", "0");
        set_environment(&mut command, Path::new("/turn"));
        let set: HashMap<_, _> = command.as_std().get_envs().collect();
        let value = |name: &str| set[std::ffi::OsStr::new(name)].unwrap();
        assert_eq!(value("CLAUDE_CODE_DISABLE_ATTACHMENTS"), "1");
        assert_eq!(value("CLAUDE_CODE_TMPDIR"), "/turn");
    }

    #[test]
    fn claude_args_include_resume_only_in_delta_mode() {
        let seed = build_claude_args(
            &"claude-sonnet-4-5".parse().unwrap(),
            None,
            false,
            Some(&"sess_1".parse().unwrap()),
            None,
        );
        assert!(!seed.contains(&"--resume".to_owned()));
        assert!(seed.contains(&"--model".to_owned()));

        let delta = build_claude_args(
            &"claude-sonnet-4-5".parse().unwrap(),
            None,
            true,
            Some(&"sess_1".parse().unwrap()),
            None,
        );
        let pos = delta.iter().position(|a| a == "--resume").unwrap();
        assert_eq!(delta[pos + 1], "sess_1");
    }

    #[test]
    fn claude_args_allow_the_tools_of_the_bridge_and_nothing_else() {
        let model = "claude-sonnet-4-5".parse().unwrap();
        let without = build_claude_args(&model, None, false, None, None);
        assert!(!without.contains(&"--allowedTools".to_owned()));

        let config = Path::new("/tmp/sigo-mcp.json");
        let args = build_claude_args(&model, None, false, None, Some(config));
        let after = |flag: &str| {
            let at = args.iter().position(|arg| arg == flag).unwrap();
            args[at + 1].as_str()
        };
        assert_eq!(after("--allowedTools"), "mcp__sigo");
        assert_eq!(after("--mcp-config"), "/tmp/sigo-mcp.json");
        assert_eq!(after("--tools"), "");
        assert_eq!(after("--disallowedTools"), DISABLED_NATIVE_TOOLS);
        assert!(args.contains(&"--strict-mcp-config".to_owned()));
        assert!(!args.iter().any(|arg| arg.contains("permission")));
    }

    #[test]
    fn tools_that_claude_code_took_away_are_found_only_once_the_bridge_is_connected() {
        let declared = HashSet::from(["bot_create_task", "github.search"]);
        let init = |status: &str, tools: &[&str]| {
            serde_json::json!({
                "type": "system", "subtype": "init", "tools": tools,
                "mcp_servers": [{ "name": "sigo", "status": status }],
            })
        };
        let all = ["mcp__sigo__bot_create_task", "mcp__sigo__github_search"];
        assert_eq!(
            denied_at_start(&init("connected", &all), &declared),
            [""; 0]
        );
        assert_eq!(
            denied_at_start(&init("connected", &all[1..]), &declared),
            ["bot_create_task"]
        );
        assert_eq!(denied_at_start(&init("pending", &[]), &declared), [""; 0]);
        assert_eq!(
            denied_at_start(&serde_json::json!({ "type": "system" }), &declared),
            [""; 0]
        );
    }

    #[test]
    fn refused_calls_are_those_of_sigos_tools() {
        let result = serde_json::json!({
            "type": "result",
            "permission_denials": [
                { "tool_name": "mcp__sigo__bot_create_task", "tool_use_id": "toolu_1", "tool_input": {} },
                { "tool_name": "mcp__sigo__bot_create_task", "tool_use_id": "toolu_2", "tool_input": {} },
                { "tool_name": "Bash", "tool_use_id": "toolu_3", "tool_input": {} },
            ],
        });
        assert_eq!(denied_calls(&result), ["bot_create_task"]);
        assert_eq!(
            denied_calls(&serde_json::json!({ "type": "result" })),
            [""; 0]
        );
    }

    #[test]
    fn claude_args_pass_effort_and_omit_model_at_default() {
        let args = build_claude_args(
            &"default".parse().unwrap(),
            Some("xhigh"),
            false,
            None,
            None,
        );
        assert!(!args.contains(&"--model".to_owned()));
        assert_eq!(
            &args[args.len() - 2..],
            &["--effort".to_owned(), "xhigh".to_owned()]
        );

        let no_effort = build_claude_args(&"default".parse().unwrap(), None, false, None, None);
        assert!(!no_effort.contains(&"--effort".to_owned()));
    }
}

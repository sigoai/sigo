//! Antigravity (`agy`) `transcript_full.jsonl` parser and incremental reader
//! (ADR-0086, SIGO-1033).
//!
//! Supported step records:
//! - `USER_INPUT`: unwraps `<USER_REQUEST>...</USER_REQUEST>` and strips `<ADDITIONAL_METADATA>`
//!   and `<USER_SETTINGS_CHANGE>` tags.
//! - `PLANNER_RESPONSE`: emits assistant text (`MessageKind::Assistant`) and/or `ToolCallEntry`
//!   entries. Never emits `ThinkingEntry` because `agy` does not record thinking.
//! - `GENERIC`: pairs sequentially with pending `tool_calls` to emit `ToolResultEntry` with exit
//!   code, status, and cleaned output.
//! - `ERROR_MESSAGE`: emits a failed `NoticeEntry` when error text is present.
//! - `SYSTEM_MESSAGE`: ignored.

use std::collections::VecDeque;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex};

use serde_json::{Map, Value};
use sigo_protocol::conversations::v1::{
    ConversationEntry, ConversationUsage, MessageEntry, MessageKind, NoticeEntry, NoticeTone,
    ToolCallEntry, ToolKind, ToolResultEntry, ToolResultStatus, conversation_entry,
};

use crate::conversations::agy::settings::TranscriptSettingsState;
use crate::conversations::budget::truncate_chars;
use crate::conversations::claude::{cut_output, first_string_value, input_lines};
use crate::conversations::tail::{TranscriptLineResult, TranscriptReader};

const SUMMARY_MAX_CHARS: usize = 512;

/// Stateful line parser for a single Antigravity `transcript_full.jsonl` file.
#[derive(Default)]
pub struct AgyLineParser {
    pending_tool_use_ids: VecDeque<String>,
    fallback_step: u64,
    settings_observer: Option<Arc<StdMutex<TranscriptSettingsState>>>,
}

impl AgyLineParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_settings_observer(observer: Arc<StdMutex<TranscriptSettingsState>>) -> Self {
        Self {
            settings_observer: Some(observer),
            ..Self::default()
        }
    }

    pub fn parse(&mut self, line: &str) -> TranscriptLineResult {
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(record_type) = obj.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };

        let step_index = obj
            .get("step_index")
            .and_then(Value::as_u64)
            .unwrap_or_else(|| {
                let next = self.fallback_step;
                self.fallback_step = self.fallback_step.saturating_add(1);
                next
            });
        let at = obj
            .get("created_at")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        match record_type {
            "SYSTEM_MESSAGE" => TranscriptLineResult::Ignored,
            "USER_INPUT" => self.parse_user_input(&obj, step_index, at),
            "PLANNER_RESPONSE" => self.parse_planner_response(&obj, step_index, at),
            "GENERIC" => self.parse_generic_result(&obj, step_index, at),
            "ERROR_MESSAGE" => parse_error_message(&obj, step_index, at),
            _ => TranscriptLineResult::Unknown,
        }
    }

    fn parse_user_input(
        &mut self,
        obj: &Map<String, Value>,
        step_index: u64,
        at: Option<String>,
    ) -> TranscriptLineResult {
        self.pending_tool_use_ids.clear();
        let raw = obj.get("content").and_then(Value::as_str).unwrap_or("");
        if let Some(observer) = &self.settings_observer
            && raw.contains("<USER_SETTINGS_CHANGE>")
            && let Ok(mut guard) = observer.lock()
        {
            guard.record_user_settings_change(raw);
        }
        let text = unwrap_user_request(raw);
        if text.is_empty() {
            return TranscriptLineResult::Ignored;
        }
        TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::Message(MessageEntry {
                    id: format!("agy-{step_index}-user"),
                    kind: MessageKind::User as i32,
                    text,
                    at,
                    usage: None,
                    continues: false,
                    ask: None,
                })),
            }],
            branch: None,
        }
    }

    fn parse_planner_response(
        &mut self,
        obj: &Map<String, Value>,
        step_index: u64,
        at: Option<String>,
    ) -> TranscriptLineResult {
        if let Some(observer) = &self.settings_observer
            && let Some(model) = obj.get("model").and_then(Value::as_str)
            && let Ok(mut guard) = observer.lock()
        {
            guard.record_model(model);
        }
        let mut entries = Vec::new();
        let usage = obj
            .get("output_tokens")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v > 0)
            .map(|output| ConversationUsage {
                message: format!("agy-{step_index}"),
                output,
            });

        let mut remaining_usage = usage;

        if let Some(content) = obj.get("content").and_then(Value::as_str) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id: format!("agy-{step_index}-assistant"),
                        kind: MessageKind::Assistant as i32,
                        text: trimmed.to_owned(),
                        at: at.clone(),
                        usage: remaining_usage.take(),
                        continues: false,
                        ask: None,
                    })),
                });
            }
        }

        if let Some(calls) = obj.get("tool_calls").and_then(Value::as_array) {
            for (idx, call) in calls.iter().enumerate() {
                let Some(call_obj) = call.as_object() else {
                    continue;
                };
                let Some(name) = call_obj
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let tool_use_id = call_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("agy-{step_index}-tool-{idx}"));
                self.pending_tool_use_ids.push_back(tool_use_id.clone());

                let args_map = call_obj.get("args").and_then(Value::as_object);
                let kind = agy_tool_kind(name);
                let (text, scope, file, description, agent_type) =
                    extract_tool_call_fields(name, kind, args_map);
                let input = args_map.map(input_lines).unwrap_or_default();
                let has_input = !input.is_empty();

                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: format!("agy-{step_index}-call-{idx}"),
                        tool_use_id,
                        tool: kind as i32,
                        name: name.to_owned(),
                        text,
                        scope,
                        file,
                        input,
                        has_input,
                        description,
                        agent_type,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: remaining_usage.take(),
                    })),
                });
            }
        }

        if entries.is_empty() {
            TranscriptLineResult::Ignored
        } else {
            TranscriptLineResult::Entries {
                entries,
                branch: None,
            }
        }
    }

    fn parse_generic_result(
        &mut self,
        obj: &Map<String, Value>,
        step_index: u64,
        at: Option<String>,
    ) -> TranscriptLineResult {
        let tool_use_id = self
            .pending_tool_use_ids
            .pop_front()
            .unwrap_or_else(|| format!("agy-{step_index}"));
        let exit_code = obj
            .get("exit_code")
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok());
        let error_text = obj
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let status_raw = obj.get("status").and_then(Value::as_str).unwrap_or("DONE");
        let status = match status_raw {
            "CANCELED" => ToolResultStatus::Interrupted,
            "ERROR" | "INVALID" => ToolResultStatus::Failed,
            _ if error_text.is_some() || exit_code.is_some_and(|code| code != 0) => {
                ToolResultStatus::Failed
            }
            _ => ToolResultStatus::Done,
        };

        let raw_content = obj
            .get("content")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or(error_text)
            .unwrap_or("");
        let cleaned = clean_generic_output(raw_content);
        let (text, line_count) = cut_output(&cleaned);

        TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                    id: format!("agy-{step_index}-result"),
                    tool_use_id,
                    status: status as i32,
                    text,
                    line_count,
                    exit_code,
                    first_line: None,
                    total_lines: None,
                    hunks: Vec::new(),
                    has_hunks: false,
                    added: None,
                    removed: None,
                    background: None,
                    task_id: None,
                    tool_count: None,
                    has_duration_ms: false,
                    duration_ms: 0,
                    parent: None,
                    at,
                })),
            }],
            branch: None,
        }
    }
}

fn parse_error_message(
    obj: &Map<String, Value>,
    step_index: u64,
    at: Option<String>,
) -> TranscriptLineResult {
    let text = obj
        .get("error")
        .and_then(Value::as_str)
        .or_else(|| obj.get("content").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(text) = text else {
        return TranscriptLineResult::Ignored;
    };
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(NoticeEntry {
                id: format!("agy-{step_index}-error"),
                text: truncate_chars(text, SUMMARY_MAX_CHARS),
                tone: NoticeTone::Failed as i32,
                mid_turn: None,
                tool_use_id: None,
                result: None,
                tool_count: None,
                has_duration_ms: false,
                duration_ms: 0,
                at,
            })),
        }],
        branch: None,
    }
}

/// Unwraps `<USER_REQUEST>...</USER_REQUEST>` and strips `<ADDITIONAL_METADATA>` and
/// `<USER_SETTINGS_CHANGE>` sections injected by `agy`.
pub fn unwrap_user_request(raw: &str) -> String {
    const OPEN: &str = "<USER_REQUEST>";
    const CLOSE: &str = "</USER_REQUEST>";
    if let Some(start) = raw.find(OPEN) {
        let after_open = &raw[start + OPEN.len()..];
        if let Some(end) = after_open.find(CLOSE) {
            return trim_boundary_newlines(&after_open[..end]).to_owned();
        }
    }

    let mut cleaned = strip_tag_blocks(raw, "<ADDITIONAL_METADATA>", "</ADDITIONAL_METADATA>");
    cleaned = strip_tag_blocks(
        &cleaned,
        "<USER_SETTINGS_CHANGE>",
        "</USER_SETTINGS_CHANGE>",
    );
    cleaned.trim().to_owned()
}

fn trim_boundary_newlines(text: &str) -> &str {
    text.trim_matches(|c| c == '\n' || c == '\r')
}

fn strip_tag_blocks(input: &str, open: &str, close: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find(open) {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + open.len()..];
        if let Some(end) = after_open.find(close) {
            rest = &after_open[end + close.len()..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

/// Maps Antigravity tool names onto canonical Sigo [`ToolKind`] categories.
pub fn agy_tool_kind(name: &str) -> ToolKind {
    match name {
        "run_command" | "send_command_input" | "command_status" | "bash" | "shell" | "exec" => {
            ToolKind::Command
        }
        "read_file" | "view_file" | "view_file_outline" | "view_code_item" | "list_dir" => {
            ToolKind::File
        }
        "edit_file"
        | "write_file"
        | "write_to_file"
        | "replace_file_content"
        | "multi_replace_file_content" => ToolKind::Edit,
        "grep_search" | "find_by_name" | "search_web" | "read_url_content" | "glob" | "grep" => {
            ToolKind::Search
        }
        "invoke_subagent" | "define_subagent" | "manage_subagents" | "send_message" | "swarm"
        | "run_workflow" => ToolKind::Agent,
        _ => ToolKind::Other,
    }
}

fn string_arg<'a>(args: Option<&'a Map<String, Value>>, keys: &[&str]) -> Option<&'a str> {
    let args = args?;
    for key in keys {
        if let Some(val) = args.get(*key).and_then(Value::as_str)
            && !val.is_empty()
        {
            return Some(val);
        }
    }
    None
}

fn extract_tool_call_fields(
    name: &str,
    kind: ToolKind,
    args: Option<&Map<String, Value>>,
) -> (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    match kind {
        ToolKind::Command => {
            let cmd = string_arg(args, &["CommandLine", "command", "Input"]).unwrap_or(name);
            let desc = string_arg(args, &["toolSummary", "Description", "description"])
                .map(|s| truncate_chars(s, SUMMARY_MAX_CHARS));
            (
                truncate_chars(cmd, SUMMARY_MAX_CHARS),
                None,
                None,
                desc,
                None,
            )
        }
        ToolKind::File | ToolKind::Edit => {
            let path = string_arg(
                args,
                &[
                    "Path",
                    "TargetFile",
                    "AbsolutePath",
                    "DirectoryPath",
                    "path",
                ],
            );
            let text = path.unwrap_or(name);
            (
                truncate_chars(text, SUMMARY_MAX_CHARS),
                None,
                path.map(ToOwned::to_owned),
                None,
                None,
            )
        }
        ToolKind::Search => {
            let query =
                string_arg(args, &["Query", "query", "Pattern", "pattern", "Url"]).unwrap_or(name);
            let scope = string_arg(args, &["SearchPath", "SearchDirectory", "domain"])
                .map(|s| truncate_chars(s, SUMMARY_MAX_CHARS));
            (
                truncate_chars(query, SUMMARY_MAX_CHARS),
                scope,
                None,
                None,
                None,
            )
        }
        ToolKind::Agent => {
            let agent_type = string_arg(args, &["TypeName", "Role", "action"])
                .map(|s| truncate_chars(s, SUMMARY_MAX_CHARS));
            let text =
                string_arg(args, &["Role", "Description", "Prompt", "Message"]).unwrap_or(name);
            (
                truncate_chars(text, SUMMARY_MAX_CHARS),
                None,
                None,
                None,
                agent_type,
            )
        }
        ToolKind::Other | ToolKind::Unspecified => {
            let text = args
                .and_then(first_string_value)
                .filter(|s| !s.is_empty())
                .unwrap_or(name);
            (
                truncate_chars(text, SUMMARY_MAX_CHARS),
                None,
                None,
                None,
                None,
            )
        }
    }
}

/// Strips `agy` timestamp boilerplate (`Created At:` / `Completed At:`) and redundant
/// `Command exited with code N.\n\nCommand output:\n` headers from `GENERIC` step content.
pub fn clean_generic_output(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    let mut rest = normalized.as_str();
    loop {
        if let Some(after) = rest.strip_prefix("Created At:")
            && let Some(nl) = after.find('\n')
        {
            rest = &after[nl + 1..];
            continue;
        }
        if let Some(after) = rest.strip_prefix("Completed At:")
            && let Some(nl) = after.find('\n')
        {
            rest = &after[nl + 1..];
            continue;
        }
        break;
    }
    if let Some(after) = rest.strip_prefix("Command exited with code ")
        && let Some(idx) = after.find("Command output:\n")
    {
        rest = &after[idx + "Command output:\n".len()..];
    } else if let Some(after) = rest.strip_prefix("Command output:\n") {
        rest = after;
    }
    rest.to_owned()
}

/// Initialized Antigravity transcript reader paired with its settings observer.
pub struct OpenedAgyTranscript {
    pub reader: TranscriptReader,
    pub entries: Vec<ConversationEntry>,
    pub unreadable: bool,
    pub settings: Arc<StdMutex<TranscriptSettingsState>>,
}

/// Creates a fresh [`TranscriptReader`] for `path` and reads its initial entries.
///
/// If `path` does not exist yet (for example immediately after `/clear` before the first prompt),
/// returns an empty initial entry list with `unreadable = false` so the watcher can tail it once
/// created.
pub fn open_agy_transcript_reader(
    path: &Path,
) -> io::Result<(TranscriptReader, Vec<ConversationEntry>, bool)> {
    let opened = open_agy_transcript_reader_with_settings(path)?;
    Ok((opened.reader, opened.entries, opened.unreadable))
}

/// Creates a fresh [`TranscriptReader`] paired with a shared [`TranscriptSettingsState`] observer
/// that tracks model and mode metadata from `PLANNER_RESPONSE` and `<USER_SETTINGS_CHANGE>` entries.
pub fn open_agy_transcript_reader_with_settings(path: &Path) -> io::Result<OpenedAgyTranscript> {
    let settings = Arc::new(StdMutex::new(TranscriptSettingsState::default()));
    let mut parser = AgyLineParser::with_settings_observer(Arc::clone(&settings));
    let mut reader =
        TranscriptReader::new(path.to_path_buf(), Box::new(move |line| parser.parse(line)));
    match reader.read_delta() {
        Ok(delta) => {
            let unreadable = reader.is_unreadable();
            Ok(OpenedAgyTranscript {
                reader,
                entries: delta.entries,
                unreadable,
                settings,
            })
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(OpenedAgyTranscript {
            reader,
            entries: Vec::new(),
            unreadable: false,
            settings,
        }),
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/conversations/agy/1.5.32/transcript_full.jsonl")
    }

    #[test]
    fn unwraps_user_request_and_strips_metadata_blocks() {
        let wrapped = "<USER_REQUEST>\nFix bug\nwith two lines\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nmode\n</USER_SETTINGS_CHANGE>";
        assert_eq!(unwrap_user_request(wrapped), "Fix bug\nwith two lines");

        let plain = "Just a prompt\n<ADDITIONAL_METADATA>\nextra\n</ADDITIONAL_METADATA>";
        assert_eq!(unwrap_user_request(plain), "Just a prompt");
    }

    #[test]
    fn parses_recorded_1_5_32_fixture_with_zero_thinking_entries() {
        let (_reader, entries, unreadable) = open_agy_transcript_reader(&fixture_path()).unwrap();
        assert!(!unreadable);

        // Zero ThinkingEntry emitted for agy.
        assert!(
            entries
                .iter()
                .all(|e| !matches!(e.kind, Some(conversation_entry::Kind::Thinking(_))))
        );

        // Expected sequence:
        // 0: User ("List files in this directory and check README.md")
        // 1: Assistant ("I will inspect the directory and read README.md.")
        // 2: ToolCall run_command (Command)
        // 3: ToolCall read_file (File)
        // 4: ToolResult for run_command (Done, exit_code = 0, cleaned output)
        // 5: ToolResult for read_file (Done)
        // 6: ToolCall edit_file (Edit)
        // 7: ToolCall grep_search (Search)
        // 8: ToolCall invoke_subagent (Agent)
        // 9: ToolResult for edit_file (Failed, exit_code = 1)
        // 10: ToolResult for grep_search (Done)
        // 11: ToolResult for invoke_subagent (Interrupted)
        // 12: Assistant ("The directory contains `README.md` and `src/`.")
        assert_eq!(entries.len(), 13);

        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) => {
                assert_eq!(m.kind, MessageKind::User as i32);
                assert_eq!(m.text, "List files in this directory and check README.md");
            }
            other => panic!("expected user message, got {other:?}"),
        }

        let cmd_tool_id = match entries[2].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool, ToolKind::Command as i32);
                assert_eq!(tc.name, "run_command");
                assert_eq!(tc.text, "ls -la");
                assert_eq!(tc.description.as_deref(), Some("List directory contents"));
                tc.tool_use_id.clone()
            }
            other => panic!("expected command tool call, got {other:?}"),
        };

        let read_tool_id = match entries[3].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool, ToolKind::File as i32);
                assert_eq!(tc.file.as_deref(), Some("/work/demo/README.md"));
                tc.tool_use_id.clone()
            }
            other => panic!("expected file tool call, got {other:?}"),
        };

        match entries[4].kind.as_ref() {
            Some(conversation_entry::Kind::ToolResult(tr)) => {
                assert_eq!(tr.tool_use_id, cmd_tool_id);
                assert_eq!(tr.status, ToolResultStatus::Done as i32);
                assert_eq!(tr.exit_code, Some(0));
                assert_eq!(tr.text, "README.md\nsrc");
            }
            other => panic!("expected command tool result, got {other:?}"),
        }

        match entries[5].kind.as_ref() {
            Some(conversation_entry::Kind::ToolResult(tr)) => {
                assert_eq!(tr.tool_use_id, read_tool_id);
                assert_eq!(tr.status, ToolResultStatus::Done as i32);
                assert!(tr.text.contains("Showing lines 1-2 of 2"));
                assert!(!tr.text.contains("Created At:"));
            }
            other => panic!("expected read_file tool result, got {other:?}"),
        }

        match entries[6].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool, ToolKind::Edit as i32);
            }
            other => panic!("expected edit tool call, got {other:?}"),
        }
        match entries[7].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool, ToolKind::Search as i32);
                assert_eq!(tc.scope.as_deref(), Some("/work/demo"));
            }
            other => panic!("expected search tool call, got {other:?}"),
        }
        match entries[8].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool, ToolKind::Agent as i32);
            }
            other => panic!("expected agent tool call, got {other:?}"),
        }
        match entries[9].kind.as_ref() {
            Some(conversation_entry::Kind::ToolResult(tr)) => {
                assert_eq!(tr.status, ToolResultStatus::Failed as i32);
                assert_eq!(tr.exit_code, Some(1));
            }
            other => panic!("expected failed tool result, got {other:?}"),
        }
        match entries[11].kind.as_ref() {
            Some(conversation_entry::Kind::ToolResult(tr)) => {
                assert_eq!(tr.status, ToolResultStatus::Interrupted as i32);
            }
            other => panic!("expected interrupted tool result, got {other:?}"),
        }
        match entries[12].kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) => {
                assert_eq!(m.kind, MessageKind::Assistant as i32);
                assert_eq!(m.text, "The directory contains `README.md` and `src/`.");
            }
            other => panic!("expected final assistant message, got {other:?}"),
        }
    }
}

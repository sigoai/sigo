//! Antigravity's transcript lines, as entries (ADR-0102).
//!
//! - `USER_INPUT`: the person's words stand in `<USER_REQUEST>`.
//! - `PLANNER_RESPONSE`: text, calls, or both. Antigravity records no thinking.
//! - `GENERIC`: the result of the oldest call that has none yet.
//! - `ERROR_MESSAGE`: a failed notice.
//! - `SYSTEM_MESSAGE`: ignored.

use sigo_types::id::ProviderToolId;
use std::collections::VecDeque;

use serde_json::{Map, Value};

use crate::claude::transcript::{
    cut_output, first_string_value, input_lines, parse_ask_input, parse_todo_plan,
};
use crate::constants::truncate_chars;
use crate::log::Line;
use crate::model::{
    Entry, MessageEntry, MessageKind, NoticeEntry, NoticeTone, ToolCallEntry, ToolKind,
    ToolResultEntry, ToolResultStatus,
};

const SUMMARY_MAX_CHARS: usize = 512;

enum PendingTool {
    Call(ProviderToolId),
    /// A plan update call (`update_steps`) whose `GENERIC` result is ignored without
    /// breaking FIFO pairing for sibling tool calls in the same turn.
    Plan,
}

/// Stateful line parser for a single Antigravity `transcript_full.jsonl` file.
#[derive(Default)]
pub(crate) struct AgyLineParser {
    pending_tools: VecDeque<PendingTool>,
    fallback_step: u64,
}

impl AgyLineParser {
    pub(crate) fn parse(&mut self, line: &str) -> Line {
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else {
            return Line::Malformed;
        };
        let Some(record_type) = obj.get("type").and_then(Value::as_str) else {
            return Line::Malformed;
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
            "SYSTEM_MESSAGE" => Line::Ignored,
            "USER_INPUT" => self.parse_user_input(&obj, step_index, at),
            "PLANNER_RESPONSE" => self.parse_planner_response(&obj, step_index, at.as_deref()),
            "GENERIC" => self.parse_generic_result(&obj, step_index, at),
            "ERROR_MESSAGE" => parse_error_message(&obj, step_index, at),
            _ => Line::Unknown,
        }
    }

    fn parse_user_input(
        &mut self,
        obj: &Map<String, Value>,
        step_index: u64,
        at: Option<String>,
    ) -> Line {
        self.pending_tools.clear();
        let raw = obj.get("content").and_then(Value::as_str).unwrap_or("");
        let text = unwrap_user_request(raw);
        if text.is_empty() {
            return Line::Ignored;
        }
        Line::Entries {
            entries: vec![Entry::Message(MessageEntry {
                id: format!("agy-{step_index}-user"),
                kind: MessageKind::User,
                text,
                at,
                ..Default::default()
            })],
            branch: None,
        }
    }

    fn parse_planner_response(
        &mut self,
        obj: &Map<String, Value>,
        step_index: u64,
        at: Option<&str>,
    ) -> Line {
        let mut entries = Vec::new();
        if let Some(content) = obj.get("content").and_then(Value::as_str) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                entries.push(Entry::Message(MessageEntry {
                    id: format!("agy-{step_index}-assistant"),
                    kind: MessageKind::Assistant,
                    text: trimmed.to_owned(),
                    at: at.map(ToOwned::to_owned),
                    ..Default::default()
                }));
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
                let args_map = call_obj.get("args").and_then(Value::as_object);
                if name == "update_steps"
                    && let Some(plan) =
                        args_map
                            .and_then(|args| args.get("steps"))
                            .and_then(|steps| {
                                parse_todo_plan(
                                    format!("agy-{step_index}-plan-{idx}"),
                                    steps,
                                    at.map(ToOwned::to_owned),
                                )
                            })
                {
                    self.pending_tools.push_back(PendingTool::Plan);
                    entries.push(Entry::Plan(plan));
                    continue;
                }

                let tool_use_id = call_obj
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| format!("agy-{step_index}-tool-{idx}"), ToOwned::to_owned);
                let Ok(tool_use_id) = tool_use_id.parse::<ProviderToolId>() else {
                    continue;
                };
                self.pending_tools
                    .push_back(PendingTool::Call(tool_use_id.clone()));

                let kind = agy_tool_kind(name);
                let (text, scope, file, description, agent_type) =
                    extract_tool_call_fields(name, kind, args_map);
                let input = args_map.map(input_lines).unwrap_or_default();
                let ask = args_map
                    .filter(|_| name == "ask_question")
                    .and_then(parse_ask_input)
                    .unwrap_or_default();

                entries.push(Entry::ToolCall(ToolCallEntry {
                    id: format!("agy-{step_index}-call-{idx}"),

                    tool: kind,
                    name: name.to_owned(),
                    text,
                    scope,
                    file,
                    input,
                    description,
                    agent_type,
                    ask,
                    at: at.map(ToOwned::to_owned),
                    ..ToolCallEntry::new(tool_use_id)
                }));
            }
        }

        if entries.is_empty() {
            Line::Ignored
        } else {
            Line::Entries {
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
    ) -> Line {
        let tool_use_id = match self.pending_tools.pop_front() {
            Some(PendingTool::Plan) => return Line::Ignored,
            Some(PendingTool::Call(id)) => Some(id),
            None => format!("agy-{step_index}").parse().ok(),
        };
        let Some(tool_use_id) = tool_use_id else {
            return Line::Ignored;
        };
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

        Line::Entries {
            entries: vec![Entry::ToolResult(ToolResultEntry {
                id: format!("agy-{step_index}-result"),

                status,
                text,
                line_count,
                exit_code,
                at,
                ..ToolResultEntry::new(tool_use_id)
            })],
            branch: None,
        }
    }
}

fn parse_error_message(obj: &Map<String, Value>, step_index: u64, at: Option<String>) -> Line {
    let text = obj
        .get("error")
        .and_then(Value::as_str)
        .or_else(|| obj.get("content").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(text) = text else {
        return Line::Ignored;
    };
    Line::Entries {
        entries: vec![Entry::Notice(NoticeEntry {
            id: format!("agy-{step_index}-error"),
            text: truncate_chars(text, SUMMARY_MAX_CHARS),
            tone: NoticeTone::Failed,
            at,
            ..Default::default()
        })],
        branch: None,
    }
}

/// Unwraps `<USER_REQUEST>...</USER_REQUEST>` and strips `<ADDITIONAL_METADATA>` and
/// `<USER_SETTINGS_CHANGE>` sections injected by `agy`.
pub(crate) fn unwrap_user_request(raw: &str) -> String {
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
pub(crate) fn agy_tool_kind(name: &str) -> ToolKind {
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
        ToolKind::Other => {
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
pub(crate) fn clean_generic_output(raw: &str) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_user_request_and_strips_metadata_blocks() {
        let wrapped = "<USER_REQUEST>\nFix bug\nwith two lines\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nmode\n</USER_SETTINGS_CHANGE>";
        assert_eq!(unwrap_user_request(wrapped), "Fix bug\nwith two lines");

        let plain = "Just a prompt\n<ADDITIONAL_METADATA>\nextra\n</ADDITIONAL_METADATA>";
        assert_eq!(unwrap_user_request(plain), "Just a prompt");
    }

    #[test]
    fn parses_recorded_1_5_32_fixture_with_zero_thinking_entries() {
        let mut parser = AgyLineParser::default();
        let entries: Vec<Entry> =
            include_str!("../../tests/fixtures/conversations/agy/1.5.32/transcript_full.jsonl")
                .lines()
                .flat_map(|line| match parser.parse(line) {
                    Line::Entries { entries, .. } => entries,
                    Line::Malformed => panic!("cannot read {line}"),
                    Line::Ignored | Line::Unknown => Vec::new(),
                })
                .collect();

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

        match &entries[0] {
            Entry::Message(m) => {
                assert_eq!(m.kind, MessageKind::User);
                assert_eq!(m.text, "List files in this directory and check README.md");
            }
            other => panic!("expected user message, got {other:?}"),
        }

        let cmd_tool_id = match &entries[2] {
            Entry::ToolCall(tc) => {
                assert_eq!(tc.tool, ToolKind::Command);
                assert_eq!(tc.name, "run_command");
                assert_eq!(tc.text, "ls -la");
                assert_eq!(tc.description.as_deref(), Some("List directory contents"));
                tc.tool_use_id.clone()
            }
            other => panic!("expected command tool call, got {other:?}"),
        };

        let read_tool_id = match &entries[3] {
            Entry::ToolCall(tc) => {
                assert_eq!(tc.tool, ToolKind::File);
                assert_eq!(tc.file.as_deref(), Some("/work/demo/README.md"));
                tc.tool_use_id.clone()
            }
            other => panic!("expected file tool call, got {other:?}"),
        };

        match &entries[4] {
            Entry::ToolResult(tr) => {
                assert_eq!(tr.tool_use_id, cmd_tool_id);
                assert_eq!(tr.status, ToolResultStatus::Done);
                assert_eq!(tr.exit_code, Some(0));
                assert_eq!(tr.text, "README.md\nsrc");
            }
            other => panic!("expected command tool result, got {other:?}"),
        }

        match &entries[5] {
            Entry::ToolResult(tr) => {
                assert_eq!(tr.tool_use_id, read_tool_id);
                assert_eq!(tr.status, ToolResultStatus::Done);
                assert!(tr.text.contains("Showing lines 1-2 of 2"));
                assert!(!tr.text.contains("Created At:"));
            }
            other => panic!("expected read_file tool result, got {other:?}"),
        }

        match &entries[6] {
            Entry::ToolCall(tc) => {
                assert_eq!(tc.tool, ToolKind::Edit);
            }
            other => panic!("expected edit tool call, got {other:?}"),
        }
        match &entries[7] {
            Entry::ToolCall(tc) => {
                assert_eq!(tc.tool, ToolKind::Search);
                assert_eq!(tc.scope.as_deref(), Some("/work/demo"));
            }
            other => panic!("expected search tool call, got {other:?}"),
        }
        match &entries[8] {
            Entry::ToolCall(tc) => {
                assert_eq!(tc.tool, ToolKind::Agent);
            }
            other => panic!("expected agent tool call, got {other:?}"),
        }
        match &entries[9] {
            Entry::ToolResult(tr) => {
                assert_eq!(tr.status, ToolResultStatus::Failed);
                assert_eq!(tr.exit_code, Some(1));
            }
            other => panic!("expected failed tool result, got {other:?}"),
        }
        match &entries[11] {
            Entry::ToolResult(tr) => {
                assert_eq!(tr.status, ToolResultStatus::Interrupted);
            }
            other => panic!("expected interrupted tool result, got {other:?}"),
        }
        match &entries[12] {
            Entry::Message(m) => {
                assert_eq!(m.kind, MessageKind::Assistant);
                assert_eq!(m.text, "The directory contains `README.md` and `src/`.");
            }
            other => panic!("expected final assistant message, got {other:?}"),
        }
    }

    #[test]
    fn a_question_carries_its_choices() {
        let line = r#"{"type":"PLANNER_RESPONSE","step_index":3,"tool_calls":[{"name":"ask_question","args":{"questions":[{"question":"Which fruits?","is_multi_select":true,"options":["Apple","Mango"]}]}}]}"#;
        let Line::Entries { entries, .. } = AgyLineParser::default().parse(line) else {
            panic!("expected a call");
        };
        let Entry::ToolCall(call) = &entries[0] else {
            panic!("expected a call");
        };
        assert_eq!(call.ask[0].question, "Which fruits?");
        assert!(call.ask[0].multiple);
        assert_eq!(call.ask[0].options[1].label, "Mango");
    }

    #[test]
    fn update_steps_is_a_plan_and_keeps_parallel_tool_results_aligned() {
        use crate::model::PlanTaskStatus;

        let mut parser = AgyLineParser::default();
        let planner = r#"{"type":"PLANNER_RESPONSE","step_index":10,"created_at":"2026-12-30T10:00:00Z","tool_calls":[{"name":"update_steps","args":{"steps":[{"title":"Read code","status":"done"},{"title":"Edit files","status":"in_progress"},{"title":"Unused step","status":"skipped"},{"title":"Verify","status":"pending"},{"title":"Retry check","status":"failed"}]}},{"name":"run_command","args":{"CommandLine":"ls"}}]}"#;
        let Line::Entries { entries, .. } = parser.parse(planner) else {
            panic!("expected entries");
        };
        assert_eq!(entries.len(), 2);
        let Entry::Plan(plan) = &entries[0] else {
            panic!("expected a plan");
        };
        assert!(plan.replace);
        let tasks: Vec<_> = plan
            .tasks
            .iter()
            .map(|task| (task.text.as_deref().unwrap(), task.status))
            .collect();
        assert_eq!(
            tasks,
            [
                ("Read code", PlanTaskStatus::Completed),
                ("Edit files", PlanTaskStatus::InProgress),
                ("Verify", PlanTaskStatus::Pending),
                ("Retry check", PlanTaskStatus::Pending),
            ]
        );
        let Entry::ToolCall(cmd_call) = &entries[1] else {
            panic!("expected command call");
        };

        // First GENERIC belongs to update_steps and must be ignored.
        let plan_result = r#"{"type":"GENERIC","step_index":11,"status":"DONE","content":"OK"}"#;
        assert!(matches!(parser.parse(plan_result), Line::Ignored));

        // Second GENERIC must still pair with the sibling run_command call.
        let cmd_result = r#"{"type":"GENERIC","step_index":12,"status":"DONE","exit_code":0,"content":"README.md"}"#;
        let Line::Entries { entries, .. } = parser.parse(cmd_result) else {
            panic!("expected command result");
        };
        let Entry::ToolResult(result) = &entries[0] else {
            panic!("expected tool result");
        };
        assert_eq!(result.tool_use_id, cmd_call.tool_use_id);
        assert_eq!(result.text, "README.md");
    }
}

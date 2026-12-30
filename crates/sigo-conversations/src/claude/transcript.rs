//! Claude Code's transcript lines and permission reports, as entries (ADR-0102).

mod permission;
mod tools;

pub(crate) use permission::{EVERY_MATCH, change_file, claude_permission_entry, text_change_hunks};
use tools::{build_tool_call_entry, build_tool_result_entry, parse_claude_plan_result};
pub(crate) use tools::{
    cut_output, first_string_value, input_lines, kept_hunks, parse_ask_input, parse_ask_question,
    parse_todo_plan,
};

use sigo_types::id::{CliSessionId, ProviderToolId};

use serde_json::{Map, Value};

use crate::constants::truncate_chars;
use crate::lending::PermissionMode;
use crate::log::Line;
use crate::model::{
    AskOption, AskQuestion, CommandEntry, CommandOutputEntry, Entry, MessageEntry, MessageKind,
    NoticeEntry, NoticeTone, PermissionEntry, PermissionFile, PermissionFileChange, PlanEntry,
    PlanTask, PlanTaskStatus, QueueEntry, ThinkingEntry, ToolCallEntry, ToolHunk, ToolInputPair,
    ToolKind, ToolResultEntry, ToolResultStatus,
};

/// How much of a tool's output an entry keeps.
pub(crate) const TOOL_OUTPUT_MAX_LINES: usize = 200;
pub(crate) const TOOL_OUTPUT_MAX_CHARS: usize = 32 * 1024;
const NOTICE_RESULT_MAX_CHARS: usize = 2000;
const PLAN_MAX_TASKS: usize = 50;
const PLAN_TASK_MAX_CHARS: usize = 256;
const INPUT_VALUE_MAX_CHARS: usize = 500;
const INPUT_MAX_KEYS: usize = 12;
const NESTED_LINE_MAX_CHARS: usize = 500;
pub(crate) const ASK_MAX_QUESTIONS: usize = 8;
pub(crate) const PERMISSION_MAX_FILES: usize = 50;

const IGNORED_CLAUDE_TYPES: &[&str] = &[
    "mode",
    "permission-mode",
    "last-prompt",
    "session-owner",
    "atis-latch",
    "api-request",
    "api-request-route",
    "api-request-blob",
    "api-request-shape",
    "ai-title",
    "system",
    "file-history-snapshot",
    "file-history-delta",
    "tools-used",
    "summary",
];

/// How much Claude Code does without asking, from a prompt or from the line it writes when that is
/// changed.
pub(crate) fn claude_permission_mode(line: &str) -> Option<PermissionMode> {
    if !line.contains("\"permissionMode\"") {
        return None;
    }
    let line: Value = serde_json::from_str(line).ok()?;
    if !matches!(line.get("type")?.as_str()?, "user" | "permission-mode") {
        return None;
    }
    Some(match line.get("permissionMode")?.as_str()? {
        "bypassPermissions" => PermissionMode::DoesNotAsk,
        "acceptEdits" | "auto" | "dontAsk" => PermissionMode::MayActWithoutAsking,
        "default" | "manual" | "plan" => PermissionMode::Asks,
        _ => PermissionMode::Unknown,
    })
}

const CLAUDE_PLAN_TOOLS: &[&str] = &[
    "TodoWrite",
    "TaskCreate",
    "TaskUpdate",
    "TaskList",
    "TaskGet",
];

const REFUSED: &str = "The user doesn't want to proceed with this tool use";
const INTERRUPTED_PREFIXES: &[&str] = &["[Request interrupted by user", REFUSED];

/// What the person said with a refusal. The rest is Claude Code talking to its model.
fn refusal_reason(result: &str) -> &str {
    let said = result
        .split_once("the user said:")
        .map_or("", |(_, said)| said);
    said.split_once("\n\nNote: The user's next message")
        .map_or(said, |(said, _)| said)
        .trim()
}

pub(crate) fn text_of_content(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|block| {
                let obj = block.as_object()?;
                if obj.get("type")?.as_str()? != "text" {
                    return None;
                }
                let text = obj.get("text")?.as_str()?;
                (!text.is_empty()).then_some(text)
            })
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}

fn tag_text(text: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = text.find(&open)? + open.len();
    let end = text[start..].find(&close)? + start;
    Some(text[start..end].trim().to_owned())
}

fn parse_task_notice(text: &str) -> Option<NoticeEntry> {
    if !text.trim_start().starts_with("<task-notification>") {
        return None;
    }
    let status = tag_text(text, "status");
    let event = if status.is_none() {
        tag_text(text, "event")
    } else {
        None
    };
    let tool_use_id = if event.is_none() {
        tag_text(text, "tool-use-id")
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .and_then(|id| id.parse().ok())
    } else {
        None
    };
    let result = tag_text(text, "result")
        .or(event)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(&s, NOTICE_RESULT_MAX_CHARS));
    let parse_count = |name: &str| -> Option<u64> {
        let raw = tag_text(text, name)?;
        if (1..=12).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_digit()) {
            raw.parse::<u64>().ok()
        } else {
            None
        }
    };
    let tool_count = parse_count("tool_uses").and_then(|v| u32::try_from(v).ok());
    let duration_ms = parse_count("duration_ms");
    let tone = match status.as_deref() {
        Some("completed") => NoticeTone::Done,
        Some("failed") => NoticeTone::Failed,
        _ => NoticeTone::Stopped,
    };
    let summary = tag_text(text, "summary")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Background task finished".to_owned());
    Some(NoticeEntry {
        id: String::new(),
        text: summary,
        tone,
        tool_use_id,
        result,
        tool_count,
        duration_ms,
        at: None,
        ..Default::default()
    })
}

fn parse_injected_user_text(id: String, text: &str, at: Option<String>) -> Option<Entry> {
    if let Some(mut notice) = parse_task_notice(text) {
        notice.id = id;
        notice.at = at;
        return Some(Entry::Notice(notice));
    }
    let trimmed = text.trim();
    if trimmed.starts_with("[Request interrupted by user")
        && trimmed.ends_with(']')
        && !trimmed[1..trimmed.len() - 1].contains(']')
    {
        return Some(Entry::Notice(NoticeEntry {
            id,
            text: "Stopped".to_owned(),
            tone: NoticeTone::Stopped,
            at,
            ..Default::default()
        }));
    }
    if trimmed.starts_with("<command-name>")
        || trimmed.starts_with("<command-message>")
        || trimmed.starts_with("<command-args>")
    {
        let name = tag_text(trimmed, "command-name").unwrap_or_default();
        let slash_name = if name.starts_with('/') {
            name
        } else {
            format!("/{name}")
        };
        let args = tag_text(trimmed, "command-args").filter(|s| !s.is_empty());
        let cmd_text = match args {
            Some(a) => format!("{slash_name} {a}"),
            None => slash_name,
        };
        return Some(Entry::Command(CommandEntry {
            id,
            text: cmd_text,
            at,
        }));
    }
    if trimmed.starts_with("<bash-input>") {
        let input = tag_text(trimmed, "bash-input").unwrap_or_default();
        return Some(Entry::Command(CommandEntry {
            id,
            text: format!("!{input}"),
            at,
        }));
    }
    if trimmed.starts_with("<local-command-stdout>")
        || trimmed.starts_with("<bash-stdout>")
        || trimmed.starts_with("<bash-stderr>")
    {
        let output = tag_text(trimmed, "local-command-stdout")
            .filter(|s| !s.is_empty())
            .or_else(|| tag_text(trimmed, "bash-stdout").filter(|s| !s.is_empty()))
            .or_else(|| tag_text(trimmed, "bash-stderr").filter(|s| !s.is_empty()))
            .unwrap_or_default();
        return Some(Entry::CommandOutput(CommandOutputEntry {
            id,
            text: output,
            at,
        }));
    }
    None
}

/// A message that waits for the turn to end, or stopped waiting.
fn parse_queue(record: &Map<String, Value>, at: Option<String>) -> Line {
    let text = record
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let waits = match record.get("operation").and_then(Value::as_str) {
        Some("enqueue") => true,
        Some("dequeue" | "remove" | "popAll") => false,
        _ => return Line::Ignored,
    };
    Line::Entries {
        entries: vec![Entry::Queue(QueueEntry {
            id: format!(
                "queue-{waits}-{}-{}",
                at.as_deref().unwrap_or_default(),
                text.len()
            ),
            waits,
            text,
            at,
        })],
        branch: None,
    }
}

fn parse_queued_attachment(
    attachment: Option<&Value>,
    uuid: Option<&str>,
    is_sidechain: bool,
    at: Option<String>,
) -> Line {
    let Some(uuid) = uuid.filter(|s| !s.is_empty()) else {
        return Line::Ignored;
    };
    if is_sidechain {
        return Line::Ignored;
    }
    let Some(obj) = attachment.and_then(Value::as_object) else {
        return Line::Ignored;
    };
    if obj.get("type").and_then(Value::as_str) != Some("queued_command") {
        return Line::Ignored;
    }
    let Some(prompt_val) = obj.get("prompt") else {
        return Line::Ignored;
    };
    if !matches!(prompt_val, Value::String(_) | Value::Array(_)) {
        return Line::Ignored;
    }
    let text = text_of_content(Some(prompt_val));
    if let Some(mut notice) = parse_task_notice(&text) {
        uuid.clone_into(&mut notice.id);
        notice.mid_turn = true;
        notice.at = at;
        return Line::Entries {
            entries: vec![Entry::Notice(notice)],
            branch: None,
        };
    }
    let origin_kind = obj
        .get("origin")
        .and_then(Value::as_object)
        .and_then(|o| o.get("kind"))
        .and_then(Value::as_str);
    if origin_kind != Some("human") || text.is_empty() {
        return Line::Ignored;
    }
    Line::Entries {
        entries: vec![Entry::Message(MessageEntry {
            id: uuid.to_owned(),
            kind: MessageKind::User,
            text,
            at,
            ..Default::default()
        })],
        branch: None,
    }
}

fn to_nested_entry(entry: Entry, parent: &str) -> Option<Entry> {
    match entry {
        Entry::ToolCall(mut call) => {
            call.parent = Some(parent.to_owned());
            Some(Entry::ToolCall(call))
        }
        Entry::ToolResult(mut res) => {
            res.hunks.clear();
            let non_empty: Vec<&str> = res
                .text
                .split('\n')
                .filter(|l| !l.trim().is_empty())
                .collect();
            let chosen = if res.status == ToolResultStatus::Failed {
                non_empty.first().copied().unwrap_or("")
            } else {
                non_empty.last().copied().unwrap_or("")
            };
            res.text = truncate_chars(chosen.trim(), NESTED_LINE_MAX_CHARS);
            res.parent = Some(parent.to_owned());
            Some(Entry::ToolResult(res))
        }
        _ => None,
    }
}

/// Parses one Claude Code JSONL transcript line.
/// When `parent` is `Some(tool_use_id)`, parses a subagent sidechain transcript line.
pub(crate) fn parse_claude_line(line: &str, parent: Option<&str>) -> Line {
    let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
        return Line::Malformed;
    };
    let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
        return Line::Malformed;
    };
    let uuid = record
        .get("uuid")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let parent_uuid = record
        .get("parentUuid")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let is_sidechain = record
        .get("isSidechain")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_meta = record
        .get("isMeta")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_compact_summary = record
        .get("isCompactSummary")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let at = record
        .get("timestamp")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    let cwd = record.get("cwd").and_then(Value::as_str);

    if rec_type == "attachment" {
        return if parent.is_some() {
            Line::Ignored
        } else {
            parse_queued_attachment(record.get("attachment"), uuid, is_sidechain, at)
        };
    }
    if rec_type == "queue-operation" && parent.is_none() {
        return parse_queue(&record, at);
    }
    if IGNORED_CLAUDE_TYPES.contains(&rec_type) {
        return Line::Ignored;
    }
    if rec_type != "user" && rec_type != "assistant" {
        return Line::Unknown;
    }
    if (is_sidechain && parent.is_none()) || is_meta {
        return Line::Ignored;
    }
    let Some(uuid) = uuid else {
        return Line::Ignored;
    };

    let message = record.get("message").and_then(Value::as_object);
    let content = message.and_then(|m| m.get("content"));
    let tool_use_result = record.get("toolUseResult");

    let synthetic_text_block: Vec<Value>;
    let blocks: &[Value] = match content {
        Some(Value::String(s)) => {
            synthetic_text_block = vec![serde_json::json!({ "type": "text", "text": s })];
            &synthetic_text_block
        }
        Some(Value::Array(arr)) => arr.as_slice(),
        _ => &[],
    };

    let text_kind = if is_compact_summary {
        MessageKind::Compaction
    } else if rec_type == "user" {
        MessageKind::User
    } else {
        MessageKind::Assistant
    };

    let mut entries: Vec<Entry> = Vec::new();
    let mut text_parts: Vec<&str> = Vec::new();
    let mut text_index = 0usize;

    let flush_text = |entries: &mut Vec<Entry>, text_parts: &mut Vec<&str>, text_index: usize| {
        if text_parts.is_empty() {
            return;
        }
        let joined = text_parts.join("\n\n");
        text_parts.clear();
        let id = if entries.is_empty() {
            uuid.to_owned()
        } else {
            format!("{uuid}:{text_index}")
        };
        if text_kind == MessageKind::User
            && let Some(injected) = parse_injected_user_text(id.clone(), &joined, at.clone())
        {
            entries.push(injected);
            return;
        }
        if !joined.is_empty() {
            entries.push(Entry::Message(MessageEntry {
                id,
                kind: text_kind,
                text: joined,
                at: at.clone(),
                ..Default::default()
            }));
        }
    };

    for (index, raw_block) in blocks.iter().enumerate() {
        let Some(block) = raw_block.as_object() else {
            continue;
        };
        let Some(block_type) = block.get("type").and_then(Value::as_str) else {
            continue;
        };
        if block_type == "text" {
            if text_parts.is_empty() {
                text_index = index;
            }
            if let Some(t) = block
                .get("text")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                text_parts.push(t);
            }
            continue;
        }
        flush_text(&mut entries, &mut text_parts, text_index);
        let id = if entries.is_empty() {
            uuid.to_owned()
        } else {
            format!("{uuid}:{index}")
        };
        if rec_type == "assistant" && block_type == "thinking" {
            let thinking = block
                .get("thinking")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            entries.push(Entry::Thinking(ThinkingEntry {
                id,
                text: thinking,
                at: at.clone(),
            }));
        } else if rec_type == "assistant"
            && block_type == "tool_use"
            && let (Some(tu_id), Some(name)) = (
                block
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                    .and_then(|id| id.parse().ok()),
                block.get("name").and_then(Value::as_str),
            )
        {
            let empty_map = Map::new();
            let input_map = block
                .get("input")
                .and_then(Value::as_object)
                .unwrap_or(&empty_map);
            if name == "TodoWrite" {
                if let Some(plan) = input_map
                    .get("todos")
                    .and_then(|todos| parse_todo_plan(id, todos, at.clone()))
                {
                    entries.push(Entry::Plan(plan));
                }
            } else if !CLAUDE_PLAN_TOOLS.contains(&name) {
                entries.push(build_tool_call_entry(
                    id,
                    tu_id,
                    name,
                    input_map,
                    at.clone(),
                    cwd,
                ));
            }
        } else if rec_type == "user"
            && block_type == "tool_result"
            && let Some(tu_id) = block
                .get("tool_use_id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .and_then(|id| id.parse().ok())
        {
            let content_str = text_of_content(block.get("content"));
            let is_error = block
                .get("is_error")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if let Some(plan) =
                parse_claude_plan_result(id.clone(), &content_str, tool_use_result, at.clone())
            {
                entries.push(plan);
            } else {
                entries.push(build_tool_result_entry(
                    &id,
                    tu_id,
                    &content_str,
                    is_error,
                    tool_use_result,
                    at.as_deref(),
                ));
            }
        }
    }
    flush_text(&mut entries, &mut text_parts, text_index);

    let shown: Vec<Entry> = if let Some(parent_id) = parent {
        entries
            .into_iter()
            .filter_map(|e| to_nested_entry(e, parent_id))
            .collect()
    } else {
        entries
    };

    if shown.is_empty() {
        return Line::Ignored;
    }

    let branch = if parent.is_none()
        && let Some(p_uuid) = parent_uuid
        && matches!(
            shown.first(),
            Some(Entry::Message(m)) if m.kind == MessageKind::User
        ) {
        Some(p_uuid.to_owned())
    } else {
        None
    };

    Line::Entries {
        entries: shown,
        branch,
    }
}

pub(crate) fn cut_ellipsis(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut s: String = text.chars().take(max.saturating_sub(1)).collect();
        s.push('\u{2026}');
        s
    }
}

pub(crate) fn parse_mcp_tool_name(tool: &str) -> Option<(&str, &str)> {
    let rest = tool.strip_prefix("mcp__")?;
    let sep = rest.find("__")?;
    let server = &rest[..sep];
    let name = &rest[sep + 2..];
    (!server.is_empty() && !name.is_empty()).then_some((server, name))
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::codex::transcript::CodexLineParser;
    use proptest::prelude::*;

    proptest! {
        #[test]
        fn arbitrary_records_parse_deterministically(text in any::<String>(), kind in any::<String>()) {
            let record = serde_json::json!({"type": kind, "message": text, "payload": text}).to_string();
            for line in [&text, &record] {
                prop_assert_eq!(parse_claude_line(line, None), parse_claude_line(line, None));
                prop_assert_eq!(CodexLineParser::new().parse(line), CodexLineParser::new().parse(line));
            }
        }

        #[test]
        fn nested_results_keep_parent_and_bound_unicode(
            parent in "[a-z0-9]{1,32}",
            text in "[a-z中😀]{1,900}",
        ) {
            let record = serde_json::json!({
                "type":"user", "uuid":"result", "isSidechain":true,
                "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tool_1","content":text}]}
            });
            let Line::Entries { entries, .. } = parse_claude_line(&record.to_string(), Some(&parent)) else {
                return Err(TestCaseError::fail("missing nested result"));
            };
            let [Entry::ToolResult(result)] = entries.as_slice() else {
                return Err(TestCaseError::fail("unexpected nested entries"));
            };
            prop_assert_eq!(result.parent.as_deref(), Some(parent.as_str()));
            prop_assert_eq!(&result.text, &truncate_chars(&text, NESTED_LINE_MAX_CHARS));
        }

        #[test]
        fn output_limits_count_scalars_and_original_lines(
            character in prop_oneof![Just('中'), Just('😀'), Just('a')],
            size in 32000..34000usize,
            lines in 1..300usize,
        ) {
            let text = character.to_string().repeat(size);
            let (clipped, count) = cut_output(&text);
            prop_assert_eq!(count, 1);
            prop_assert_eq!(clipped, truncate_chars(&text, TOOL_OUTPUT_MAX_CHARS));
            let (clipped, count) = cut_output(&format!("{character}\n").repeat(lines));
            prop_assert_eq!(count as usize, lines);
            prop_assert_eq!(clipped.lines().count(), lines.min(TOOL_OUTPUT_MAX_LINES));
        }
    }

    fn entries(line: &str) -> Vec<Entry> {
        match parse_claude_line(line, None) {
            Line::Entries { entries, .. } => entries,
            other => panic!("no entries: {other:?}"),
        }
    }

    #[test]
    fn a_stop_is_a_notice_of_its_own() {
        let stopped = r#"{"type":"user","uuid":"stop1","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#;
        assert!(matches!(
            entries(stopped).as_slice(),
            [Entry::Notice(notice)] if notice.tone == NoticeTone::Stopped
        ));
    }

    #[test]
    fn a_refusal_keeps_only_what_the_person_said() {
        let refused = |rest: &str| {
            let text =
                format!("{REFUSED}. The tool use was rejected (eg. if it was a file edit). {rest}");
            match build_tool_result_entry("r", "t".parse().unwrap(), &text, true, None, None) {
                Entry::ToolResult(result) => (result.status, result.text),
                other => panic!("not a result: {other:?}"),
            }
        };
        let note = "\n\nNote: The user's next message may contain a correction.";
        assert_eq!(
            refused(&format!("STOP what you are doing.{note}")),
            (ToolResultStatus::Interrupted, String::new())
        );
        assert_eq!(
            refused(&format!(
                "To tell you how to proceed, the user said:\nUse pnpm{note}"
            )),
            (ToolResultStatus::Interrupted, "Use pnpm".to_owned())
        );
    }

    #[test]
    fn a_message_waits_until_it_is_taken_or_taken_back() {
        let queue = |line: &str| match entries(line).as_slice() {
            [Entry::Queue(entry)] => (entry.waits, entry.text.clone()),
            other => panic!("not a queue entry: {other:?}"),
        };
        let at = r#""timestamp":"2026-12-25T10:00:00.000Z","sessionId":"s1""#;
        let waits = format!(
            r#"{{"type":"queue-operation","operation":"enqueue","content":"and the tests",{at}}}"#
        );
        assert_eq!(queue(&waits), (true, "and the tests".to_owned()));
        let taken = format!(r#"{{"type":"queue-operation","operation":"dequeue",{at}}}"#);
        assert_eq!(queue(&taken), (false, String::new()));
    }

    #[test]
    fn reads_the_questions_of_a_call() {
        let input = serde_json::json!({
            "questions": [
                {
                    "header": "Database",
                    "question": "Which DB?",
                    "multiSelect": true,
                    "options": [{ "label": "SQLite", "description": "Embedded" }, { "label": "Postgres" }]
                },
                { "question": "Where?", "options": ["us-east"] }
            ]
        });
        let ask = parse_ask_input(input.as_object().unwrap()).unwrap();
        let [first, second] = ask.as_slice() else {
            panic!("two questions, not {}", ask.len());
        };
        assert!(first.multiple && !second.multiple);
        assert_eq!(first.question, "Which DB?");
        assert_eq!(first.options[0].description.as_deref(), Some("Embedded"));
        assert_eq!(first.options[1].label, "Postgres");
        assert_eq!(second.options[0].label, "us-east");
    }

    #[test]
    fn a_permission_report_says_what_is_asked() {
        let report = |tool: &str, input: Value| {
            let report = serde_json::json!({
                "hook_event_name": "PermissionRequest",
                "session_id": "s1",
                "cwd": "/repo",
                "tool_name": tool,
                "tool_input": input,
            });
            claude_permission_entry(&report, &"s1".parse().unwrap(), 1_700_000_000_000)
        };

        let bash = report(
            "Bash",
            serde_json::json!({ "command": "rm -rf /tmp/x", "description": "Remove temp" }),
        )
        .unwrap();
        assert_eq!(bash.question, "Remove temp");
        assert_eq!(bash.command.as_deref(), Some("rm -rf /tmp/x"));
        assert_eq!(bash.files, []);

        let edit = report(
            "Edit",
            serde_json::json!({
                "file_path": "/repo/src/app.rs",
                "old_string": "let a = 1;",
                "new_string": "let a = 2;\nlet b = 3;"
            }),
        )
        .unwrap();
        assert_eq!(edit.question, "Make this edit to src/app.rs?");
        assert_eq!(edit.files[0].path, "src/app.rs");
        assert_eq!(edit.files[0].change, PermissionFileChange::Update);
        assert!(edit.files[0].lines.contains(&"-let a = 1;".to_owned()));
        assert!(edit.files[0].lines.contains(&"+let a = 2;".to_owned()));

        let mcp = report(
            "mcp__linear__create_issue",
            serde_json::json!({ "title": "Fix bug" }),
        );
        assert_eq!(mcp.unwrap().question, "Allow linear to run create_issue?");

        assert!(report("ExitPlanMode", serde_json::json!({})).is_none());
    }

    #[test]
    fn computes_text_change_hunks_for_new_and_edited_files() {
        let new_hunks = text_change_hunks(None, "hello\n");
        assert_eq!(new_hunks.len(), 1);
        assert_eq!(new_hunks[0].old_start, 0);
        assert_eq!(new_hunks[0].new_start, 1);
        assert_eq!(new_hunks[0].lines, vec!["+hello"]);

        let edit_hunks = text_change_hunks(Some("a\nb\nc\n"), "a\nB\nc\n");
        assert_eq!(edit_hunks.len(), 1);
        assert_eq!(edit_hunks[0].old_start, 1);
        assert_eq!(edit_hunks[0].lines, vec![" a", "-b", "+B", " c"]);
    }
}

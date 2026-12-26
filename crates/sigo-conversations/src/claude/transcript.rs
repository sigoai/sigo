//! Claude Code's transcript lines and permission reports, as entries (ADR-0102).

use std::fs;
use std::path::Path;

use serde_json::{Map, Value};
use sigo_protocol::bots::v1::AgentPermissionMode;

use crate::constants::truncate_chars;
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
pub(crate) fn claude_permission_mode(line: &str) -> Option<AgentPermissionMode> {
    if !line.contains("\"permissionMode\"") {
        return None;
    }
    let line: Value = serde_json::from_str(line).ok()?;
    if !matches!(line.get("type")?.as_str()?, "user" | "permission-mode") {
        return None;
    }
    Some(match line.get("permissionMode")?.as_str()? {
        "bypassPermissions" => AgentPermissionMode::DoesNotAsk,
        "acceptEdits" | "auto" | "dontAsk" => AgentPermissionMode::MayActWithoutAsking,
        "default" | "manual" | "plan" => AgentPermissionMode::Asks,
        _ => AgentPermissionMode::Unknown,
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

fn text_of_content(value: Option<&Value>) -> String {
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
        tag_text(text, "tool-use-id").filter(|s| !s.is_empty() && s.len() <= 256)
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

pub(crate) fn cut_output(text: &str) -> (String, u32) {
    if text.is_empty() {
        return (String::new(), 0);
    }
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let lines: Vec<&str> = trimmed.split('\n').collect();
    let line_count = u32::try_from(lines.len()).unwrap_or(u32::MAX);
    let joined = lines
        .iter()
        .take(TOOL_OUTPUT_MAX_LINES)
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    (truncate_chars(&joined, TOOL_OUTPUT_MAX_CHARS), line_count)
}

pub(crate) fn kept_hunks(all: Vec<ToolHunk>) -> (Vec<ToolHunk>, u32, u32) {
    let mut added = 0u32;
    let mut removed = 0u32;
    let mut budget = TOOL_OUTPUT_MAX_LINES;
    let mut hunks = Vec::new();
    for hunk in all {
        for line in &hunk.lines {
            if line.starts_with('+') {
                added = added.saturating_add(1);
            } else if line.starts_with('-') {
                removed = removed.saturating_add(1);
            }
        }
        if budget > 0 {
            let lines: Vec<String> = hunk
                .lines
                .into_iter()
                .take(budget)
                .map(|l| truncate_chars(&l, TOOL_OUTPUT_MAX_CHARS))
                .collect();
            budget = budget.saturating_sub(lines.len());
            hunks.push(ToolHunk {
                old_start: hunk.old_start,
                new_start: hunk.new_start,
                lines,
            });
        }
    }
    (hunks, added, removed)
}

pub(crate) fn first_string_value(input: &Map<String, Value>) -> Option<&str> {
    input.values().find_map(Value::as_str)
}

pub(crate) fn input_lines(input: &Map<String, Value>) -> Vec<ToolInputPair> {
    input
        .iter()
        .take(INPUT_MAX_KEYS)
        .map(|(k, v)| {
            let raw = match v {
                Value::String(s) => s.clone(),
                other => serde_json::to_string(other).unwrap_or_default(),
            };
            ToolInputPair {
                key: truncate_chars(k, 256),
                value: truncate_chars(&raw, INPUT_VALUE_MAX_CHARS),
            }
        })
        .collect()
}

fn tool_kind_for_name(name: &str) -> ToolKind {
    match name {
        "Bash" => ToolKind::Command,
        "Read" | "NotebookRead" => ToolKind::File,
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => ToolKind::Edit,
        "Grep" | "Glob" | "WebSearch" => ToolKind::Search,
        "Agent" | "Task" => ToolKind::Agent,
        _ => ToolKind::Other,
    }
}

fn subject_key_for_name(name: &str) -> Option<&'static str> {
    match name {
        "Bash" => Some("command"),
        "Read" | "Edit" | "MultiEdit" | "Write" => Some("file_path"),
        "NotebookRead" | "NotebookEdit" => Some("notebook_path"),
        "Grep" | "Glob" => Some("pattern"),
        "WebSearch" => Some("query"),
        "Agent" | "Task" | "Monitor" => Some("description"),
        _ => None,
    }
}

/// Parses one question item shared by Claude `AskUserQuestion` and Codex `request_user_input`.
pub(crate) fn parse_ask_question(obj: &Map<String, Value>) -> Option<AskQuestion> {
    let question = obj.get("question")?.as_str()?;
    let mut options = Vec::new();
    if let Some(options_arr) = obj.get("options").and_then(Value::as_array) {
        for opt in options_arr.iter().take(16) {
            // Some agents give an option only its words.
            let label = opt.as_str().or_else(|| opt.get("label")?.as_str())?;
            let description = opt
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, 4096));
            options.push(AskOption {
                label: truncate_chars(label, 512),
                description,
            });
        }
    }
    let multiple = ["multiSelect", "is_multi_select"]
        .iter()
        .any(|key| obj.get(*key).and_then(Value::as_bool) == Some(true));
    Some(AskQuestion {
        question: truncate_chars(question, 4096),
        options,
        multiple,
    })
}

pub(crate) fn parse_ask_input(input: &Map<String, Value>) -> Option<Vec<AskQuestion>> {
    let questions = input.get("questions")?.as_array()?;
    questions
        .iter()
        .take(ASK_MAX_QUESTIONS)
        .map(|raw| {
            let question = raw.as_object()?;
            // Claude's AskUserQuestion requires an options array on each question.
            question.get("options").and_then(Value::as_array)?;
            parse_ask_question(question)
        })
        .collect()
}

fn parse_plan_status(s: &str) -> Option<PlanTaskStatus> {
    match s {
        "pending" => Some(PlanTaskStatus::Pending),
        "in_progress" => Some(PlanTaskStatus::InProgress),
        "completed" => Some(PlanTaskStatus::Completed),
        _ => None,
    }
}

fn parse_claude_todo_plan(
    id: String,
    input: &Map<String, Value>,
    at: Option<String>,
) -> Option<Entry> {
    let todos = input.get("todos")?.as_array()?;
    let mut tasks = Vec::new();
    for (index, item) in todos.iter().take(PLAN_MAX_TASKS).enumerate() {
        let obj = item.as_object()?;
        let content = obj.get("content")?.as_str()?;
        let status = parse_plan_status(obj.get("status")?.as_str()?)?;
        let active = obj
            .get("activeForm")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, PLAN_TASK_MAX_CHARS));
        tasks.push(PlanTask {
            key: (index + 1).to_string(),
            text: Some(truncate_chars(content, PLAN_TASK_MAX_CHARS)),
            active,
            status,
        });
    }
    Some(Entry::Plan(PlanEntry {
        id,
        replace: true,
        tasks,
        at,
    }))
}

fn parse_claude_plan_result(
    id: String,
    content: &str,
    tool_use_result: Option<&Value>,
    at: Option<String>,
) -> Option<Entry> {
    let obj = tool_use_result?.as_object()?;
    if let Some(task) = obj.get("task").and_then(Value::as_object)
        && let (Some(key), Some(subject)) = (
            task.get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 64),
            task.get("subject").and_then(Value::as_str),
        )
        && content.starts_with(&format!("Task #{key} created"))
    {
        return Some(Entry::Plan(PlanEntry {
            id,
            replace: false,
            tasks: vec![PlanTask {
                key: key.to_owned(),
                text: Some(truncate_chars(subject, PLAN_TASK_MAX_CHARS)),
                status: PlanTaskStatus::Pending,
                ..Default::default()
            }],
            at,
        }));
    }
    if obj.get("success").and_then(Value::as_bool) == Some(true)
        && let Some(key) = obj
            .get("taskId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 64)
        && let Some(to) = obj
            .get("statusChange")
            .and_then(Value::as_object)
            .and_then(|s| s.get("to"))
            .and_then(Value::as_str)
            .and_then(parse_plan_status)
        && content.starts_with(&format!("Updated task #{key}"))
    {
        return Some(Entry::Plan(PlanEntry {
            id,
            replace: false,
            tasks: vec![PlanTask {
                key: key.to_owned(),
                status: to,
                ..Default::default()
            }],
            at,
        }));
    }
    None
}

fn build_tool_call_entry(
    id: String,
    tool_use_id: String,
    name: &str,
    input: &Map<String, Value>,
    at: Option<String>,
    cwd: Option<&str>,
) -> Entry {
    let tool = tool_kind_for_name(name);
    let subject = subject_key_for_name(name)
        .and_then(|k| input.get(k))
        .and_then(Value::as_str)
        .or_else(|| {
            if subject_key_for_name(name).is_none() {
                first_string_value(input)
            } else {
                None
            }
        });
    let rel = |value: &str| -> String {
        if let Some(c) = cwd
            && let Some(rest) = value.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            return rest.to_owned();
        }
        value.to_owned()
    };
    let use_relative = matches!(tool, ToolKind::File | ToolKind::Edit) || name == "Glob";
    let text = subject
        .map(|s| {
            let shown = if use_relative { rel(s) } else { s.to_owned() };
            truncate_chars(&shown, TOOL_OUTPUT_MAX_CHARS)
        })
        .unwrap_or_default();
    let scope = if tool == ToolKind::Search {
        input
            .get("path")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(&rel(s), 4096))
    } else {
        None
    };
    let file = if matches!(tool, ToolKind::File | ToolKind::Edit) {
        subject
            .filter(|s| s.starts_with('/') && s.len() <= 4096)
            .map(ToOwned::to_owned)
    } else {
        None
    };
    let input_pairs = if tool == ToolKind::Other {
        input_lines(input)
    } else {
        Vec::new()
    };
    let description = if tool == ToolKind::Command {
        input
            .get("description")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 256))
    } else {
        None
    };
    let agent_type = if tool == ToolKind::Agent {
        input
            .get("subagent_type")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, 256))
    } else {
        None
    };
    let ask = if name == "AskUserQuestion" {
        parse_ask_input(input).unwrap_or_default()
    } else {
        Vec::new()
    };

    Entry::ToolCall(ToolCallEntry {
        id,
        tool_use_id,
        tool,
        name: truncate_chars(name, 256),
        text,
        scope,
        file,
        input: input_pairs,
        description,
        agent_type,
        ask,
        at,
        ..Default::default()
    })
}

fn build_tool_result_entry(
    id: &str,
    tool_use_id: &str,
    content: &str,
    is_error: bool,
    tool_use_result: Option<&Value>,
    at: Option<&str>,
) -> Entry {
    let result_obj = tool_use_result.and_then(Value::as_object);
    let interrupted = result_obj
        .and_then(|o| o.get("interrupted"))
        .and_then(Value::as_bool)
        == Some(true)
        || INTERRUPTED_PREFIXES.iter().any(|p| content.starts_with(p));
    let status = if interrupted {
        ToolResultStatus::Interrupted
    } else if is_error {
        ToolResultStatus::Failed
    } else {
        ToolResultStatus::Done
    };
    let content = if content.starts_with(REFUSED) {
        refusal_reason(content)
    } else {
        content
    };

    let make = |text: String, line_count: u32| ToolResultEntry {
        id: id.to_owned(),
        tool_use_id: tool_use_id.to_owned(),
        status,
        text,
        line_count,
        at: at.map(ToOwned::to_owned),
        ..Default::default()
    };

    // 1. Structured file read result.
    if !is_error
        && let Some(file) = result_obj
            .and_then(|o| o.get("file"))
            .and_then(Value::as_object)
        && let (Some(file_content), Some(start_line), Some(total_lines)) = (
            file.get("content").and_then(Value::as_str),
            file.get("startLine")
                .and_then(Value::as_u64)
                .filter(|&v| v >= 1)
                .and_then(|v| u32::try_from(v).ok()),
            file.get("totalLines")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok()),
        )
    {
        let (cut_text, line_count) = cut_output(file_content);
        let mut entry = make(cut_text, line_count);
        entry.first_line = Some(start_line);
        entry.total_lines = Some(total_lines);
        return Entry::ToolResult(entry);
    }

    // 2. Structured edit / create patch result.
    if !is_error
        && let Some(obj) = result_obj
        && let Some(patch_arr) = obj.get("structuredPatch").and_then(Value::as_array)
    {
        let mut parsed_hunks = Vec::new();
        let mut valid_patch = true;
        for h in patch_arr {
            let Some(hobj) = h.as_object() else {
                valid_patch = false;
                break;
            };
            let (Some(old_start), Some(new_start), Some(lines_arr)) = (
                hobj.get("oldStart")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok()),
                hobj.get("newStart")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok()),
                hobj.get("lines").and_then(Value::as_array),
            ) else {
                valid_patch = false;
                break;
            };
            let mut lines = Vec::with_capacity(lines_arr.len());
            for l in lines_arr {
                let Some(ls) = l.as_str() else {
                    valid_patch = false;
                    break;
                };
                lines.push(ls.to_owned());
            }
            if !valid_patch {
                break;
            }
            parsed_hunks.push(ToolHunk {
                old_start,
                new_start,
                lines,
            });
        }
        if valid_patch {
            if parsed_hunks.is_empty()
                && obj.get("type").and_then(Value::as_str) == Some("create")
                && let Some(created_content) = obj
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                let (cut_text, _) = cut_output(created_content);
                parsed_hunks.push(ToolHunk {
                    old_start: 0,
                    new_start: 1,
                    lines: cut_text.split('\n').map(|l| format!("+{l}")).collect(),
                });
            }
            let (hunks, added, removed) = kept_hunks(parsed_hunks);
            let mut entry = make(String::new(), 0);
            entry.hunks = hunks;
            entry.added = added;
            entry.removed = removed;
            return Entry::ToolResult(entry);
        }
    }

    // 3. Agent result (`async_launched` or `completed`).
    if !is_error
        && let Some(obj) = result_obj
        && let (Some(agent_id), Some(agent_status)) = (
            obj.get("agentId").and_then(Value::as_str),
            obj.get("status").and_then(Value::as_str),
        )
    {
        if agent_status == "async_launched" {
            let mut entry = make(String::new(), 0);
            entry.background = true;
            entry.task_id = Some(truncate_chars(agent_id, 256));
            return Entry::ToolResult(entry);
        }
        if agent_status == "completed" {
            let report = obj
                .get("content")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            let po = p.as_object()?;
                            if po.get("type")?.as_str()? != "text" {
                                return None;
                            }
                            let t = po.get("text")?.as_str()?;
                            (!t.is_empty()).then_some(t)
                        })
                        .collect::<Vec<_>>()
                        .join("\n\n")
                })
                .filter(|s| !s.is_empty());
            let (cut_text, line_count) = cut_output(report.as_deref().unwrap_or(content));
            let mut entry = make(cut_text, line_count);
            entry.tool_count = obj
                .get("totalToolUseCount")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            entry.duration_ms = obj.get("totalDurationMs").and_then(Value::as_u64);
            return Entry::ToolResult(entry);
        }
    }

    // 4. Background command or monitor task launch.
    if !is_error
        && !interrupted
        && let Some(obj) = result_obj
    {
        let bg_task_id = obj
            .get("backgroundTaskId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .or_else(|| {
                if obj.get("timeoutMs").and_then(Value::as_f64).is_some() {
                    obj.get("taskId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty() && s.len() <= 256)
                } else {
                    None
                }
            });
        if let Some(task_id) = bg_task_id {
            let mut entry = make(String::new(), 0);
            entry.background = true;
            entry.task_id = Some(task_id.to_owned());
            return Entry::ToolResult(entry);
        }
    }

    // 5. Generic output / error with optional `Exit code N` prefix and `<tool_use_error>` wrapper.
    let (exit_code, rest) = if let Some(after) = content.strip_prefix("Exit code ") {
        let digits_len = after.bytes().take_while(u8::is_ascii_digit).count();
        if digits_len > 0 {
            let parsed = after[..digits_len].parse::<i32>().ok();
            let after_digits = &after[digits_len..];
            let stripped = after_digits.strip_prefix('\n').unwrap_or(after_digits);
            (parsed, stripped)
        } else {
            (None, content)
        }
    } else {
        (None, content)
    };
    let cleaned = rest
        .strip_prefix("<tool_use_error>")
        .unwrap_or(rest)
        .strip_suffix("</tool_use_error>")
        .unwrap_or(rest.strip_prefix("<tool_use_error>").unwrap_or(rest));
    let (cut_text, line_count) = cut_output(cleaned);
    let mut entry = make(cut_text, line_count);
    entry.exit_code = exit_code;
    Entry::ToolResult(entry)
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
                    .filter(|s| !s.is_empty() && s.len() <= 256),
                block.get("name").and_then(Value::as_str),
            )
        {
            let empty_map = Map::new();
            let input_map = block
                .get("input")
                .and_then(Value::as_object)
                .unwrap_or(&empty_map);
            if name == "TodoWrite" {
                if let Some(plan) = parse_claude_todo_plan(id, input_map, at.clone()) {
                    entries.push(plan);
                }
            } else if !CLAUDE_PLAN_TOOLS.contains(&name) {
                entries.push(build_tool_call_entry(
                    id,
                    tu_id.to_owned(),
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

fn lines_of(text: &str) -> Vec<&str> {
    if text.is_empty() {
        Vec::new()
    } else {
        text.strip_suffix('\n')
            .unwrap_or(text)
            .split('\n')
            .collect()
    }
}

/// Computes diff hunks turning `old_text` into `new_text`.
pub(crate) fn text_change_hunks(old_text: Option<&str>, new_text: &str) -> Vec<ToolHunk> {
    let before = lines_of(old_text.unwrap_or(""));
    let after = lines_of(new_text);
    if old_text.is_none_or(str::is_empty) {
        return if after.is_empty() {
            Vec::new()
        } else {
            vec![ToolHunk {
                old_start: 0,
                new_start: 1,
                lines: after.into_iter().map(|l| format!("+{l}")).collect(),
            }]
        };
    }
    let start = before
        .iter()
        .zip(&after)
        .take_while(|(old, new)| old == new)
        .count();
    let before_rest = before.get(start..).unwrap_or_default();
    let after_rest = after.get(start..).unwrap_or_default();
    let end = before_rest
        .iter()
        .rev()
        .zip(after_rest.iter().rev())
        .take_while(|(old, new)| old == new)
        .count();
    if start == before.len() && start == after.len() {
        return Vec::new();
    }
    let from = start.saturating_sub(3);
    let before_changed_end = before.len() - end;
    let mut lines = Vec::new();
    for line in before.get(from..start).unwrap_or_default() {
        lines.push(format!(" {line}"));
    }
    for line in before.get(start..before_changed_end).unwrap_or_default() {
        lines.push(format!("-{line}"));
    }
    for line in after.get(start..after.len() - end).unwrap_or_default() {
        lines.push(format!("+{line}"));
    }
    let after_end = (before_changed_end + 3).min(before.len());
    for line in before
        .get(before_changed_end..after_end)
        .unwrap_or_default()
    {
        lines.push(format!(" {line}"));
    }
    vec![ToolHunk {
        old_start: u32::try_from(from + 1).unwrap_or(u32::MAX),
        new_start: u32::try_from(from + 1).unwrap_or(u32::MAX),
        lines,
    }]
}

fn claude_change_file(path: String, before: Option<&str>, after: &str) -> PermissionFile {
    let lines: Vec<String> = text_change_hunks(before, after)
        .into_iter()
        .flat_map(|h| h.lines)
        .take(TOOL_OUTPUT_MAX_LINES)
        .map(|line| truncate_chars(&line, TOOL_OUTPUT_MAX_CHARS))
        .collect();
    PermissionFile {
        path,
        change: if before.is_none() {
            PermissionFileChange::Add
        } else {
            PermissionFileChange::Update
        },
        lines,
        ..Default::default()
    }
}

/// Converts a Claude Code `PermissionRequest` hook report into a `PermissionEntry` (decision 0141).
pub(crate) fn claude_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<PermissionEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    let rep_session = obj.get("session_id").and_then(Value::as_str)?;
    if rep_session.is_empty() || rep_session.len() > 256 || rep_session != session_id {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    if tool.len() > 256 || tool == "AskUserQuestion" || tool == "ExitPlanMode" {
        return None;
    }
    let empty_map = Map::new();
    let input = match obj.get("tool_input") {
        None => &empty_map,
        Some(Value::Object(map)) => map,
        Some(_) => return None,
    };
    let cwd = match obj.get("cwd") {
        None => None,
        Some(Value::String(s)) if s.len() <= 4096 => Some(s.as_str()),
        Some(_) => return None,
    };
    let shown = |path: &str| -> String {
        let rel = if let Some(c) = cwd
            && let Some(rest) = path.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            rest
        } else {
            path
        };
        cut_ellipsis(rel, 4096)
    };
    let id = format!("claude-permission-{at_ms}");
    let file_path = input
        .get("file_path")
        .and_then(Value::as_str)
        .or_else(|| input.get("notebook_path").and_then(Value::as_str));

    if tool == "Bash" {
        let command = input
            .get("command")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?;
        let question = input
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?");
        return Some(PermissionEntry {
            id,
            question: cut_ellipsis(question, 1024),
            command: Some(command.to_owned()),
            at: at_ms,
            ..Default::default()
        });
    }

    if matches!(tool, "Edit" | "MultiEdit" | "Write")
        && let Some(path) = file_path
    {
        let display_path = shown(path);
        let files = if tool == "Write" {
            let content = input.get("content").and_then(Value::as_str).unwrap_or("");
            vec![claude_change_file(display_path.clone(), None, content)]
        } else {
            let mut edits: Vec<(Option<&str>, &str)> = Vec::new();
            if tool == "MultiEdit"
                && let Some(arr) = input.get("edits").and_then(Value::as_array)
            {
                for item in arr.iter().take(PERMISSION_MAX_FILES) {
                    if let Some(edit_obj) = item.as_object() {
                        let old_s = edit_obj
                            .get("old_string")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let new_s = edit_obj
                            .get("new_string")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        edits.push((Some(old_s), new_s));
                    }
                }
            }
            if edits.is_empty() {
                let old_s = input
                    .get("old_string")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let new_s = input
                    .get("new_string")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                edits.push((Some(old_s), new_s));
            }
            edits
                .into_iter()
                .take(PERMISSION_MAX_FILES)
                .map(|(before, after)| claude_change_file(display_path.clone(), before, after))
                .collect()
        };
        let verb = if tool == "Write" {
            "Write to"
        } else {
            "Make this edit to"
        };
        return Some(PermissionEntry {
            id,
            question: cut_ellipsis(&format!("{verb} {display_path}?"), 1024),
            at: at_ms,
            files,
            ..Default::default()
        });
    }

    let question = if let Some((server, mcp_tool)) = parse_mcp_tool_name(tool) {
        format!("Allow {server} to run {mcp_tool}?")
    } else if tool == "WebFetch"
        && let Some(url) = input.get("url").and_then(Value::as_str)
    {
        format!("Fetch {url}?")
    } else if let Some(path) = file_path {
        format!("Allow {tool} on {}?", shown(path))
    } else {
        format!("Allow {tool}?")
    };

    Some(PermissionEntry {
        id,
        question: cut_ellipsis(&question, 1024),
        at: at_ms,
        ..Default::default()
    })
}

/// Reads the permission request a hook left in the file at `path`, dated by its mtime.
pub(crate) fn read_permission_report(
    path: &Path,
    entry: impl FnOnce(&Value, i64) -> Option<PermissionEntry>,
) -> Option<PermissionEntry> {
    let raw = fs::read_to_string(path).ok()?;
    let meta = fs::metadata(path).ok()?;
    let mtime_ms = crate::words::system_ms(meta.modified().ok()?);
    let json: Value = serde_json::from_str(&raw).ok()?;
    entry(&json, mtime_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(line: &str) -> Vec<Entry> {
        match parse_claude_line(line, None) {
            Line::Entries { entries, .. } => entries,
            other => panic!("no entries: {other:?}"),
        }
    }

    #[test]
    fn reads_every_line_of_a_real_transcript() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contexts/conversations/test/fixtures/claude-real-shape.jsonl");
        let log = crate::log::Log::open(crate::log::Source {
            path,
            parser: Box::new(|| {
                Box::new(|line| {
                    let parsed = parse_claude_line(line, None);
                    assert!(!matches!(parsed, Line::Malformed), "cannot read {line}");
                    parsed
                })
            }),
            first_line_counts: false,
            before: None,
        })
        .unwrap();
        let mut counts = [0; 5];
        for entry in log.entries() {
            let kind = match entry {
                Entry::Message(message) if message.kind == MessageKind::User => 0,
                Entry::Message(message) if message.kind == MessageKind::Assistant => 1,
                Entry::Thinking(_) => 2,
                Entry::ToolCall(_) => 3,
                Entry::ToolResult(_) => 4,
                _ => continue,
            };
            counts[kind] += 1;
        }
        let all = log.entries().len();
        assert_eq!((all, counts), (81, [1, 4, 20, 28, 28]));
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
            match build_tool_result_entry("r", "t", &text, true, None, None) {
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
            claude_permission_entry(&report, "s1", 1_700_000_000_000)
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

//! Codex's rollout lines and permission reports, as entries (ADR-0102).

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use sigo_protocol::bots::v1::AgentPermissionMode;

use crate::claude::transcript::{
    ASK_MAX_QUESTIONS, PERMISSION_MAX_FILES, TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES,
    cut_ellipsis, cut_output, first_string_value, input_lines, kept_hunks, parse_ask_question,
    parse_mcp_tool_name,
};
use crate::constants::truncate_chars;
use crate::log::Line;
use crate::model::{
    AskOption, AskQuestion, Entry, MessageEntry, MessageKind, NoticeEntry, NoticeTone,
    PermissionEntry, PermissionFile, PermissionFileChange, ThinkingEntry, ToolCallEntry, ToolHunk,
    ToolKind, ToolResultEntry, ToolResultStatus,
};

const MAX_BASE_DEPTH: usize = 8;
const NETWORK_PREFIX: &str = "network-access ";

const IGNORED_CODEX_RECORDS: &[&str] = &[
    "session_meta",
    "turn_context",
    "compacted",
    "token_usage_record",
    "world_state",
    "inter_agent_communication_metadata",
];

const IGNORED_CODEX_ITEMS: &[&str] = &["ImageView", "SubAgentActivity", "CollabAgentToolCall"];

#[derive(Debug, Clone)]
pub(crate) struct CodexBaseRef {
    pub thread_id: String,
    pub end_byte_offset: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct CodexSessionMeta {
    pub id: String,
    pub cwd: Option<String>,
    pub version: Option<String>,
    pub base: Option<CodexBaseRef>,
}

pub(crate) fn codex_session_meta(line: &str) -> Option<CodexSessionMeta> {
    let Value::Object(record) = serde_json::from_str::<Value>(line).ok()? else {
        return None;
    };
    if record.get("type").and_then(Value::as_str) != Some("session_meta") {
        return None;
    }
    let payload = record.get("payload")?.as_object()?;
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)?;
    let cwd = payload
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 4096)
        .map(ToOwned::to_owned);
    let version = payload
        .get("cli_version")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    let base = payload
        .get("history_base")
        .and_then(Value::as_object)
        .and_then(|hb| {
            let thread_id = hb
                .get("thread_id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256)?;
            let end_byte_offset =
                usize::try_from(hb.get("end_byte_offset").and_then(Value::as_u64)?).ok()?;
            Some(CodexBaseRef {
                thread_id: thread_id.to_owned(),
                end_byte_offset,
            })
        });
    Some(CodexSessionMeta {
        id: id.to_owned(),
        cwd,
        version,
        base,
    })
}

/// How much Codex does without asking, from what it writes at the start of a turn.
pub(crate) fn codex_permission_mode(line: &str) -> Option<AgentPermissionMode> {
    if !line.contains("\"turn_context\"") {
        return None;
    }
    let line: Value = serde_json::from_str(line).ok()?;
    if line.get("type")?.as_str()? != "turn_context" {
        return None;
    }
    let context = line.get("payload")?;
    let text = |name: &str| context.get(name).and_then(Value::as_str);
    Some(
        match (text("approval_policy"), text("approvals_reviewer")) {
            (Some("never"), _) => AgentPermissionMode::DoesNotAsk,
            (Some("on-request" | "untrusted"), None | Some("user")) => AgentPermissionMode::Asks,
            // Something other than the person decides about what it asks.
            (Some("on-request" | "untrusted"), Some(_)) => AgentPermissionMode::MayActWithoutAsking,
            _ => AgentPermissionMode::Unknown,
        },
    )
}

pub(crate) fn read_first_line(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let _ = reader.read_line(&mut line).ok()?;
    Some(line.trim_end_matches(['\r', '\n']).to_owned())
}

fn find_file_with_suffix_recursive(dir: &Path, suffix: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file_with_suffix_recursive(&path, suffix) {
                return Some(found);
            }
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(suffix))
        {
            return Some(path);
        }
    }
    None
}

/// Reads the paginated fork's parent base history recursively up to `MAX_BASE_DEPTH`.
pub(crate) fn codex_base_history(transcript_path: &Path, depth: usize) -> Vec<Entry> {
    if depth >= MAX_BASE_DEPTH {
        return Vec::new();
    }
    let Some(head) = read_first_line(transcript_path) else {
        return Vec::new();
    };
    let Some(base) = codex_session_meta(&head).and_then(|m| m.base) else {
        return Vec::new();
    };
    // Rollouts live at `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`.
    let Some(sessions_dir) = transcript_path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .and_then(Path::parent)
    else {
        return Vec::new();
    };
    let suffix = format!("-{}.jsonl", base.thread_id);
    let Some(parent_path) = find_file_with_suffix_recursive(sessions_dir, &suffix) else {
        return Vec::new();
    };
    let mut entries = codex_base_history(&parent_path, depth + 1);
    let Ok(mut file) = File::open(&parent_path) else {
        return entries;
    };
    let mut buf = vec![0u8; base.end_byte_offset];
    let mut read_total = 0usize;
    while let Some(unread) = buf.get_mut(read_total..).filter(|rest| !rest.is_empty()) {
        match file.read(unread) {
            Ok(0) | Err(_) => break,
            Ok(n) => read_total += n,
        }
    }
    buf.truncate(read_total);
    let prefix = String::from_utf8_lossy(&buf);
    let mut parser = CodexLineParser::new();
    for line in prefix.split('\n') {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Line::Entries {
            entries: line_entries,
            ..
        } = parser.parse(trimmed)
        {
            entries.extend(line_entries);
        }
    }
    entries
}

/// Stateful per-rollout Codex JSONL line parser (tracks `cwd` from `session_meta`
/// and pending Plan-mode `request_user_input` call IDs).
pub(crate) struct CodexLineParser {
    cwd: Option<String>,
    asking: HashSet<String>,
}

impl Default for CodexLineParser {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexLineParser {
    pub(crate) fn new() -> Self {
        Self {
            cwd: None,
            asking: HashSet::new(),
        }
    }

    pub(crate) fn parse(&mut self, line: &str) -> Line {
        let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
            return Line::Malformed;
        };
        let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
            return Line::Malformed;
        };
        let at = record
            .get("timestamp")
            .and_then(Value::as_str)
            .filter(|s| s.len() <= 64)
            .map(ToOwned::to_owned);
        if rec_type == "session_meta"
            && let Some(meta_cwd) = codex_session_meta(line).and_then(|m| m.cwd)
        {
            self.cwd = Some(meta_cwd);
        }
        if rec_type == "response_item" {
            return codex_question_record(record.get("payload"), at, &mut self.asking);
        }
        if IGNORED_CODEX_RECORDS.contains(&rec_type) {
            return Line::Ignored;
        }
        if rec_type != "event_msg" {
            return Line::Unknown;
        }
        let Some(payload) = record.get("payload").and_then(Value::as_object) else {
            return Line::Malformed;
        };
        let Some(event_type) = payload.get("type").and_then(Value::as_str) else {
            return Line::Malformed;
        };
        if event_type == "turn_aborted" {
            return parse_turn_aborted(payload, at);
        }
        if event_type != "item_completed" {
            return Line::Ignored;
        }
        let Some(item) = payload.get("item").and_then(Value::as_object) else {
            return Line::Malformed;
        };
        let Some(item_type) = item.get("type").and_then(Value::as_str) else {
            return Line::Malformed;
        };
        if IGNORED_CODEX_ITEMS.contains(&item_type) {
            return Line::Ignored;
        }
        match parse_codex_item(item_type, item, at, self.cwd.as_deref()) {
            CodexItemParse::Entries(entries) if !entries.is_empty() => Line::Entries {
                entries,
                branch: None,
            },
            CodexItemParse::Entries(_) => Line::Ignored,
            CodexItemParse::Unknown => Line::Unknown,
            CodexItemParse::Malformed => Line::Malformed,
        }
    }
}

enum CodexItemParse {
    Entries(Vec<Entry>),
    Unknown,
    Malformed,
}

fn parse_turn_aborted(payload: &Map<String, Value>, at: Option<String>) -> Line {
    let Some(turn_id) = payload
        .get("turn_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return Line::Malformed;
    };
    let Some(reason) = payload
        .get("reason")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
    else {
        return Line::Malformed;
    };
    if reason != "interrupted" {
        return Line::Ignored;
    }
    Line::Entries {
        entries: vec![Entry::Notice(NoticeEntry {
            id: format!("{turn_id}:stopped"),
            text: "Stopped".to_owned(),
            tone: NoticeTone::Stopped,
            at,
            ..Default::default()
        })],
        branch: None,
    }
}

fn join_typed_text(parts: &[Value], expected_type: &str) -> String {
    parts
        .iter()
        .filter_map(|p| {
            let obj = p.as_object()?;
            if obj.get("type")?.as_str()? != expected_type {
                return None;
            }
            let text = obj.get("text")?.as_str()?;
            (!text.is_empty()).then_some(text)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn codex_tool_status(status: &str) -> ToolResultStatus {
    match status {
        "completed" => ToolResultStatus::Done,
        "failed" | "declined" => ToolResultStatus::Failed,
        _ => ToolResultStatus::Interrupted,
    }
}

fn change_hunks(change: &Map<String, Value>) -> Vec<ToolHunk> {
    if let Some(diff) = change.get("unified_diff").and_then(Value::as_str) {
        let mut hunks: Vec<ToolHunk> = Vec::new();
        for line in diff.strip_suffix('\n').unwrap_or(diff).split('\n') {
            if let Some((old_start, new_start)) = parse_unified_hunk_header(line) {
                hunks.push(ToolHunk {
                    old_start,
                    new_start,
                    lines: Vec::new(),
                });
            } else if line.starts_with([' ', '+', '-'])
                && let Some(last) = hunks.last_mut()
            {
                last.lines.push(line.to_owned());
            }
        }
        return hunks;
    }
    let Some(content) = change
        .get("content")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let lines: Vec<&str> = content
        .strip_suffix('\n')
        .unwrap_or(content)
        .split('\n')
        .collect();
    if change.get("type").and_then(Value::as_str) == Some("delete") {
        vec![ToolHunk {
            old_start: 1,
            new_start: 0,
            lines: lines.into_iter().map(|l| format!("-{l}")).collect(),
        }]
    } else {
        vec![ToolHunk {
            old_start: 0,
            new_start: 1,
            lines: lines.into_iter().map(|l| format!("+{l}")).collect(),
        }]
    }
}

fn parse_unified_hunk_header(line: &str) -> Option<(u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let space = rest.find(' ')?;
    let old_part = &rest[..space];
    let old_start = old_part.split(',').next()?.parse::<u32>().ok()?;
    let after_plus = rest[space + 1..].strip_prefix('+')?;
    let end = after_plus.find(" @@")?;
    let new_start = after_plus[..end].split(',').next()?.parse::<u32>().ok()?;
    Some((old_start, new_start))
}

fn parse_codex_item(
    item_type: &str,
    item: &Map<String, Value>,
    at: Option<String>,
    cwd: Option<&str>,
) -> CodexItemParse {
    let Some(id) = item
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return CodexItemParse::Malformed;
    };
    let rel = |path: &str| -> String {
        if let Some(c) = cwd
            && let Some(rest) = path.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            return rest.to_owned();
        }
        path.to_owned()
    };

    match item_type {
        "UserMessage" => {
            let Some(content) = item.get("content").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let text = join_typed_text(content, "text");
            if text.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                let shown = unwrap_question_reply(&text).unwrap_or(text);
                CodexItemParse::Entries(vec![Entry::Message(MessageEntry {
                    id: id.to_owned(),
                    kind: MessageKind::User,
                    text: shown,
                    at,
                    ..Default::default()
                })])
            }
        }
        "AgentMessage" => {
            let Some(content) = item.get("content").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let text = join_typed_text(content, "Text");
            let ask = parse_codex_async_questions(item.get("questions"));
            if text.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                CodexItemParse::Entries(vec![Entry::Message(MessageEntry {
                    id: id.to_owned(),
                    kind: MessageKind::Assistant,
                    text,
                    at,
                    ask,
                })])
            }
        }
        "Reasoning" => {
            let Some(arr) = item.get("summary_text").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let mut parts = Vec::with_capacity(arr.len());
            for v in arr {
                let Some(s) = v.as_str() else {
                    return CodexItemParse::Malformed;
                };
                parts.push(s);
            }
            if parts.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                CodexItemParse::Entries(vec![Entry::Thinking(ThinkingEntry {
                    id: id.to_owned(),
                    text: parts.join("\n\n"),
                    at,
                })])
            }
        }
        "CommandExecution" => {
            let (Some(cmd_arr), Some(status)) = (
                item.get("command").and_then(Value::as_array),
                item.get("status").and_then(Value::as_str),
            ) else {
                return CodexItemParse::Malformed;
            };
            let mut cmd = Vec::with_capacity(cmd_arr.len());
            for v in cmd_arr {
                let Some(s) = v.as_str() else {
                    return CodexItemParse::Malformed;
                };
                cmd.push(s);
            }
            let text = if let [_, "-c" | "-lc", script] = cmd.as_slice() {
                (*script).to_owned()
            } else {
                cmd.join(" ")
            };
            let output = item
                .get("aggregated_output")
                .and_then(Value::as_str)
                .unwrap_or("");
            let (cut_text, line_count) = cut_output(output);
            let exit_code = item
                .get("exit_code")
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok());
            CodexItemParse::Entries(vec![
                Entry::ToolCall(ToolCallEntry {
                    id: id.to_owned(),
                    tool_use_id: id.to_owned(),
                    tool: ToolKind::Command,
                    name: "exec".to_owned(),
                    text: truncate_chars(&text, TOOL_OUTPUT_MAX_CHARS),
                    at: at.clone(),
                    ..Default::default()
                }),
                Entry::ToolResult(ToolResultEntry {
                    id: format!("{id}:result"),
                    tool_use_id: id.to_owned(),
                    status: codex_tool_status(status),
                    text: cut_text,
                    line_count,
                    exit_code,
                    at,
                    ..Default::default()
                }),
            ])
        }
        "FileChange" => {
            let (Some(status), Some(changes)) = (
                item.get("status").and_then(Value::as_str),
                item.get("changes").and_then(Value::as_object),
            ) else {
                return CodexItemParse::Malformed;
            };
            let mut entries = Vec::with_capacity(changes.len() * 2);
            for (index, (path, raw_change)) in changes.iter().enumerate() {
                let Some(change) = raw_change.as_object() else {
                    return CodexItemParse::Malformed;
                };
                if change.get("type").and_then(Value::as_str).is_none() {
                    return CodexItemParse::Malformed;
                }
                let tool_use_id = format!("{id}:{index}");
                let move_path = change.get("move_path").and_then(Value::as_str);
                let target = move_path.unwrap_or(path.as_str());
                let display_text = match move_path {
                    Some(mv) => format!("{} \u{2192} {}", rel(path), rel(mv)),
                    None => rel(path),
                };
                let file =
                    (target.starts_with('/') && target.len() <= 4096).then(|| target.to_owned());
                let (hunks, added, removed) = kept_hunks(change_hunks(change));
                entries.push(Entry::ToolCall(ToolCallEntry {
                    id: tool_use_id.clone(),
                    tool_use_id: tool_use_id.clone(),
                    tool: ToolKind::Edit,
                    name: "apply_patch".to_owned(),
                    text: display_text,
                    file,
                    at: at.clone(),
                    ..Default::default()
                }));
                entries.push(Entry::ToolResult(ToolResultEntry {
                    id: format!("{tool_use_id}:result"),
                    tool_use_id,
                    status: codex_tool_status(status),
                    text: String::new(),
                    line_count: 0,
                    hunks,
                    added,
                    removed,
                    at: at.clone(),
                    ..Default::default()
                }));
            }
            CodexItemParse::Entries(entries)
        }
        "McpToolCall" => {
            let (Some(server), Some(tool_name), Some(status)) = (
                item.get("server").and_then(Value::as_str),
                item.get("tool").and_then(Value::as_str),
                item.get("status").and_then(Value::as_str),
            ) else {
                return CodexItemParse::Malformed;
            };
            let empty_map = Map::new();
            let args = item
                .get("arguments")
                .and_then(Value::as_object)
                .unwrap_or(&empty_map);
            let subject = first_string_value(args).unwrap_or("");
            let output = item
                .get("result")
                .and_then(Value::as_object)
                .and_then(|r| r.get("content"))
                .and_then(Value::as_array)
                .map(|arr| join_typed_text(arr, "text"))
                .unwrap_or_default();
            let (cut_text, line_count) = cut_output(&output);
            CodexItemParse::Entries(vec![
                Entry::ToolCall(ToolCallEntry {
                    id: id.to_owned(),
                    tool_use_id: id.to_owned(),
                    tool: ToolKind::Other,
                    name: truncate_chars(&format!("mcp__{server}__{tool_name}"), 256),
                    text: truncate_chars(subject, TOOL_OUTPUT_MAX_CHARS),
                    input: input_lines(args),
                    at: at.clone(),
                    ..Default::default()
                }),
                Entry::ToolResult(ToolResultEntry {
                    id: format!("{id}:result"),
                    tool_use_id: id.to_owned(),
                    status: codex_tool_status(status),
                    text: cut_text,
                    line_count,
                    at,
                    ..Default::default()
                }),
            ])
        }
        "Extension" => {
            let Some(kind) = item.get("kind").and_then(Value::as_str) else {
                return CodexItemParse::Malformed;
            };
            if kind != "web.search" {
                return CodexItemParse::Entries(Vec::new());
            }
            let query = item.get("query").and_then(Value::as_str).unwrap_or("");
            let titles: Vec<&str> = item
                .get("results")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|r| {
                            r.as_object()?
                                .get("title")?
                                .as_str()
                                .filter(|s| !s.is_empty())
                        })
                        .collect()
                })
                .unwrap_or_default();
            let (cut_text, line_count) = cut_output(&titles.join("\n"));
            CodexItemParse::Entries(vec![
                Entry::ToolCall(ToolCallEntry {
                    id: id.to_owned(),
                    tool_use_id: id.to_owned(),
                    tool: ToolKind::Search,
                    name: "WebSearch".to_owned(),
                    text: truncate_chars(query, 4096),
                    at: at.clone(),
                    ..Default::default()
                }),
                Entry::ToolResult(ToolResultEntry {
                    id: format!("{id}:result"),
                    tool_use_id: id.to_owned(),
                    status: ToolResultStatus::Done,
                    text: cut_text,
                    line_count,
                    at,
                    ..Default::default()
                }),
            ])
        }
        "ContextCompaction" => CodexItemParse::Entries(vec![Entry::Message(MessageEntry {
            id: id.to_owned(),
            kind: MessageKind::Compaction,
            text: String::new(),
            at,
            ..Default::default()
        })]),
        _ => CodexItemParse::Unknown,
    }
}

/// Parses Codex's Plan-mode `request_user_input` `response_item` calls and outputs (decision 0141).
fn codex_question_record(
    payload: Option<&Value>,
    at: Option<String>,
    asking: &mut HashSet<String>,
) -> Line {
    let Some(obj) = payload.and_then(Value::as_object) else {
        return Line::Ignored;
    };
    let Some(kind) = obj.get("type").and_then(Value::as_str) else {
        return Line::Ignored;
    };
    if kind == "function_call_output" {
        let Some(call_id) = obj
            .get("call_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            return Line::Ignored;
        };
        if !asking.remove(call_id) {
            return Line::Ignored;
        }
        return Line::Entries {
            entries: vec![Entry::ToolResult(ToolResultEntry {
                id: format!("{call_id}:output"),
                tool_use_id: call_id.to_owned(),
                status: ToolResultStatus::Done,
                text: String::new(),
                line_count: 0,
                at,
                ..Default::default()
            })],
            branch: None,
        };
    }
    if kind != "function_call"
        || obj.get("name").and_then(Value::as_str) != Some("request_user_input")
    {
        return Line::Ignored;
    }
    let Some(call_id) = obj
        .get("call_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return Line::Ignored;
    };
    let Some(raw_args) = obj
        .get("arguments")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 256 * 1024)
    else {
        return Line::Ignored;
    };
    let Ok(Value::Object(args_obj)) = serde_json::from_str::<Value>(raw_args) else {
        return Line::Malformed;
    };
    let Some(raw_questions) = args_obj
        .get("questions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
    else {
        return Line::Malformed;
    };
    let mut questions = Vec::new();
    for raw_q in raw_questions.iter().take(ASK_MAX_QUESTIONS) {
        let Some(q_obj) = raw_q.as_object() else {
            return Line::Malformed;
        };
        let Some(parsed) = parse_ask_question(q_obj) else {
            return Line::Malformed;
        };
        questions.push(parsed);
    }
    let Some(first) = questions.first().map(|question| question.question.clone()) else {
        return Line::Malformed;
    };
    asking.insert(call_id.to_owned());
    Line::Entries {
        entries: vec![Entry::ToolCall(ToolCallEntry {
            id: call_id.to_owned(),
            tool_use_id: call_id.to_owned(),
            tool: ToolKind::Other,
            name: "request_user_input".to_owned(),
            text: truncate_chars(&first, TOOL_OUTPUT_MAX_CHARS),
            ask: questions,
            at,
            ..Default::default()
        })],
        branch: None,
    }
}

/// The questions an `AgentMessage` asks without stopping for them (decision 0131).
fn parse_codex_async_questions(raw: Option<&Value>) -> Vec<AskQuestion> {
    let Some(questions) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    questions
        .iter()
        .take(ASK_MAX_QUESTIONS)
        .filter_map(|raw| {
            let title = raw.get("title")?.as_str()?;
            if title.trim().is_empty() {
                return None;
            }
            let options = raw
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .take(16)
                .map(|label| AskOption {
                    label: truncate_chars(label, 512),
                    description: None,
                })
                .collect();
            Some(AskQuestion {
                question: truncate_chars(title, 4096),
                options,
                multiple: false,
            })
        })
        .collect()
}

/// Unwraps Codex's `<send_user_message_question_reply>` JSON array into plain lines (decision 0131).
fn unwrap_question_reply(text: &str) -> Option<String> {
    let trimmed = text.trim();
    let inner = trimmed
        .strip_prefix("<send_user_message_question_reply>")?
        .strip_suffix("</send_user_message_question_reply>")?;
    let arr = serde_json::from_str::<Value>(inner)
        .ok()?
        .as_array()?
        .clone();
    if arr.is_empty() {
        return None;
    }
    let mut answers = Vec::with_capacity(arr.len());
    for item in &arr {
        let answer = item.as_object()?.get("answer")?.as_str()?;
        answers.push(answer);
    }
    Some(answers.join("\n"))
}

/// Extracts touched files from Codex's `*** Begin Patch` text (decision 0141).
pub(crate) fn codex_patch_files(patch: &str, cwd: Option<&str>) -> Vec<PermissionFile> {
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
    let mut files: Vec<PermissionFile> = Vec::new();
    let mut budget = TOOL_OUTPUT_MAX_LINES;
    for line in patch.split('\n') {
        if let Some(rest) = line.strip_prefix("*** Add File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Add,
                ..Default::default()
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Delete File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Delete,
                ..Default::default()
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Update File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Update,
                ..Default::default()
            });
            continue;
        }
        let Some(file) = files.last_mut() else {
            continue;
        };
        if let Some(rest) = line.strip_prefix("*** Move to: ") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                file.move_to = Some(shown(trimmed));
            }
        } else if budget > 0 && (line.starts_with(['+', '-', ' ']) || line.starts_with("@@")) {
            file.lines.push(truncate_chars(line, TOOL_OUTPUT_MAX_CHARS));
            budget -= 1;
        }
    }
    files.truncate(PERMISSION_MAX_FILES);
    files
}

/// What a Codex `PermissionRequest` hook report asks for.
pub(crate) fn codex_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<PermissionEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest")
        || obj.get("session_id").and_then(Value::as_str) != Some(session_id)
    {
        return None;
    }
    let tool = obj
        .get("tool_name")
        .and_then(Value::as_str)
        .filter(|tool| tool.len() <= 256)?;
    let cwd = match obj.get("cwd") {
        None => None,
        Some(Value::String(s)) if s.len() <= 4096 => Some(s.as_str()),
        Some(_) => return None,
    };
    let command = obj
        .get("tool_input")
        .and_then(|input| input.get("command"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let entry = PermissionEntry {
        id: format!("codex-permission-{at_ms}"),
        at: at_ms,
        ..Default::default()
    };
    if tool == "apply_patch" {
        let files = codex_patch_files(command?, cwd);
        return (!files.is_empty()).then(|| PermissionEntry {
            question: "Make these edits?".to_owned(),
            files,
            ..entry
        });
    }
    if let Some((server, mcp_tool)) = parse_mcp_tool_name(tool) {
        return Some(PermissionEntry {
            question: cut_ellipsis(&format!("Allow {server} to run {mcp_tool}?"), 1024),
            ..entry
        });
    }
    if tool != "Bash" {
        return None;
    }
    let description = obj
        .get("tool_input")
        .and_then(|input| input.get("description"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let question = match description.map(|d| (d, d.strip_prefix(NETWORK_PREFIX))) {
        Some((_, Some(target))) => format!("Allow network access to {target}?"),
        Some((description, None)) => description.to_owned(),
        None => "Run this command?".to_owned(),
    };
    Some(PermissionEntry {
        question: cut_ellipsis(&question, 1024),
        command: Some(command?.to_owned()),
        ..entry
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_says_who_decides_about_what_codex_asks() {
        let mode = |context: &str| {
            codex_permission_mode(&format!(r#"{{"type":"turn_context","payload":{context}}}"#))
        };
        for (context, expected) in [
            (
                r#"{"approval_policy":"never","approvals_reviewer":"user"}"#,
                AgentPermissionMode::DoesNotAsk,
            ),
            (
                r#"{"approval_policy":"on-request"}"#,
                AgentPermissionMode::Asks,
            ),
            (
                r#"{"approval_policy":"on-request","approvals_reviewer":"user"}"#,
                AgentPermissionMode::Asks,
            ),
            (
                r#"{"approval_policy":"on-request","approvals_reviewer":"auto_review"}"#,
                AgentPermissionMode::MayActWithoutAsking,
            ),
            (
                r#"{"approval_policy":"later"}"#,
                AgentPermissionMode::Unknown,
            ),
            ("{}", AgentPermissionMode::Unknown),
        ] {
            assert_eq!(mode(context), Some(expected), "{context}");
        }
        assert_eq!(codex_permission_mode(r#"{"type":"event_msg"}"#), None);
    }

    fn entries(parser: &mut CodexLineParser, line: &str) -> Vec<Entry> {
        match parser.parse(line) {
            Line::Entries { entries, .. } => entries,
            other => panic!("no entries: {other:?}"),
        }
    }

    #[test]
    fn reads_messages_commands_and_a_stop() {
        let mut parser = CodexLineParser::new();
        let meta = r#"{"type":"session_meta","payload":{"id":"s1","cwd":"/work/app","cli_version":"0.175.0"}}"#;
        assert!(matches!(parser.parse(meta), Line::Ignored));

        let user = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u1","content":[{"type":"text","text":"Refactor"}]}}}"#;
        assert!(matches!(
            entries(&mut parser, user).as_slice(),
            [Entry::Message(message)] if message.text == "Refactor"
        ));

        let command = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"c1","command":["/bin/zsh","-lc","cargo test"],"status":"completed","aggregated_output":"ok\n","exit_code":0}}}"#;
        assert!(matches!(
            entries(&mut parser, command).as_slice(),
            [Entry::ToolCall(call), Entry::ToolResult(result)]
                if call.text == "cargo test" && result.exit_code == Some(0)
        ));

        let stop = r#"{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"turn1","reason":"interrupted"}}"#;
        assert!(matches!(
            entries(&mut parser, stop).as_slice(),
            [Entry::Notice(notice)] if notice.id == "turn1:stopped" && notice.tone == NoticeTone::Stopped
        ));
    }

    #[test]
    fn a_permission_report_says_what_is_asked() {
        let report = |tool: &str, input: Value| {
            let report = serde_json::json!({
                "hook_event_name": "PermissionRequest",
                "session_id": "s1",
                "cwd": "/work/repo",
                "tool_name": tool,
                "tool_input": input,
            });
            codex_permission_entry(&report, "s1", 1_700_000_000_000).unwrap()
        };

        let network = report(
            "Bash",
            serde_json::json!({
                "command": "curl https://example.com",
                "description": "network-access example.com"
            }),
        );
        assert_eq!(network.question, "Allow network access to example.com?");
        assert_eq!(network.command.as_deref(), Some("curl https://example.com"));

        let patch = report(
            "apply_patch",
            serde_json::json!({
                "command": "*** Begin Patch\n*** Update File: src/lib.rs\n@@\n-old\n+new1\n+new2\n*** Add File: src/extra.rs\n+hello\n*** End Patch"
            }),
        );
        assert_eq!(patch.question, "Make these edits?");
        let [changed, added] = patch.files.as_slice() else {
            panic!("two files, not {}", patch.files.len());
        };
        assert_eq!(
            (changed.path.as_str(), changed.change),
            ("src/lib.rs", PermissionFileChange::Update)
        );
        assert_eq!(changed.lines, ["@@", "-old", "+new1", "+new2"]);
        assert_eq!(
            (added.path.as_str(), added.change),
            ("src/extra.rs", PermissionFileChange::Add)
        );

        let mcp = report(
            "mcp__github__list_prs",
            serde_json::json!({ "repo": "sigo" }),
        );
        assert_eq!(mcp.question, "Allow github to run list_prs?");
    }

    #[test]
    fn reads_questions_that_stop_the_agent_and_ones_that_do_not() {
        let mut parser = CodexLineParser::new();
        let asks = r#"{"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"call-1","arguments":"{\"questions\":[{\"header\":\"Scope\",\"question\":\"Which package?\",\"options\":[{\"label\":\"Web\"},{\"label\":\"Mobile\"}]}]}"}}"#;
        let asked = entries(&mut parser, asks);
        let [Entry::ToolCall(call)] = asked.as_slice() else {
            panic!("one call, not {asked:?}");
        };
        assert_eq!(call.tool_use_id, "call-1");
        assert_eq!(call.ask[0].question, "Which package?");
        assert_eq!(call.ask[0].options[1].label, "Mobile");
        let answer = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"call-1","output":"ok"}}"#;
        assert!(matches!(
            entries(&mut parser, answer).as_slice(),
            [Entry::ToolResult(_)]
        ));

        let goes_on = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"a1","content":[{"type":"Text","text":"Need your choice"}],"questions":[{"title":"Pick one?","options":["Alpha","Beta"]}]}}}"#;
        let asked = entries(&mut parser, goes_on);
        let [Entry::Message(message)] = asked.as_slice() else {
            panic!("one message, not {asked:?}");
        };
        assert_eq!(message.ask[0].question, "Pick one?");
        assert_eq!(message.ask[0].options[1].label, "Beta");

        let answer = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"<send_user_message_question_reply>[{\"answer\":\"Alpha\"}]</send_user_message_question_reply>"}]}}}"#;
        assert!(matches!(
            entries(&mut parser, answer).as_slice(),
            [Entry::Message(message)] if message.text == "Alpha"
        ));
    }
}

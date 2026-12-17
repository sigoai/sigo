//! Codex SessionStart/PermissionRequest hook reading, rollout JSONL parsing,
//! paginated fork base history, and live conversation feed (ADR-0012, decision 0131, SIGO-845).

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::{Map, Value};
use sigo_protocol::conversations::v1::{
    AskOption, ConversationAsk, ConversationEntry, MessageEntry, MessageKind, NoticeEntry,
    NoticeTone, PermissionEntry, PermissionFile, PermissionFileChange, PermissionOption,
    ThinkingEntry, ToolCallEntry, ToolHunk, ToolKind, ToolResultEntry, ToolResultStatus,
    UnavailableReason, conversation_entry,
};
use tokio::sync::{mpsc, watch};

use crate::conversations::adapter::{
    AdapterPaths, BoxFuture, ChatAdapter, FeedEvent, OpenFeed, ReadFeedRequest,
    ResolvedConversation, ResolvedSession, TerminalFacts, VersionRange,
};
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget, truncate_chars};
use crate::conversations::claude::{
    TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES, cut_output, first_string_value,
    format_unix_ms_iso, input_lines, kept_hunks, now_iso_utc, parse_ask_question,
};
use crate::conversations::tail::{ActiveTail, TranscriptLineResult, entry_at};
use crate::conversations::{ASK_MAX_QUESTIONS, CODEX_APP, CODEX_CHAT_LABEL, PERMISSION_MAX_FILES};

const MAX_BASE_DEPTH: usize = 8;
const DECLINE_TEXT: &str = "No, and tell Codex what to do differently";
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

/// Verified Codex semver range `[0.174.0, 1.0.0)`.
pub const CODEX_VERSION_RANGE: VersionRange = VersionRange::new([0, 174, 0], [1, 0, 0]);

pub fn supported_codex_version(version: &str) -> bool {
    CODEX_VERSION_RANGE.contains(version)
}

struct CodexResolved {
    report_path: PathBuf,
    report: CodexReport,
}

/// [`ChatAdapter`] implementation for native Codex terminals (ADR-0086).
pub struct CodexAdapter;

impl ChatAdapter for CodexAdapter {
    fn app(&self) -> &str {
        CODEX_APP
    }

    fn version_range(&self) -> VersionRange {
        CODEX_VERSION_RANGE
    }

    fn resolve<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, ResolvedConversation> {
        let report_path = terminal
            .label(CODEX_CHAT_LABEL)
            .and_then(|token| codex_report_path(&paths.hook_reports_dir, token));
        let range = self.version_range();
        Box::pin(async move {
            let Some(report_path) = report_path else {
                return ResolvedConversation::Unavailable(UnavailableReason::NotLaunchedBySigo);
            };
            let rp = report_path.clone();
            let res = tokio::task::spawn_blocking(move || {
                resolve_codex_conversation_with_version(&rp, range)
            })
            .await
            .unwrap_or(Err(UnavailableReason::UnreadableTranscript));

            match res {
                Ok((report, version)) => {
                    let session_id = report.session_id.clone();
                    let transcript_path = report.transcript_path.clone();
                    ResolvedConversation::Open(
                        ResolvedSession::new(session_id)
                            .with_version(version)
                            .with_transcript_path(Some(transcript_path))
                            .with_metadata(CodexResolved {
                                report_path,
                                report,
                            }),
                    )
                }
                Err(UnavailableReason::NoSessionForPid | UnavailableReason::TranscriptNotFound) => {
                    ResolvedConversation::NotStarted
                }
                Err(reason) => ResolvedConversation::Unavailable(reason),
            }
        })
    }

    fn read<'a>(
        &'a self,
        request: ReadFeedRequest,
    ) -> BoxFuture<'a, Result<OpenFeed, UnavailableReason>> {
        Box::pin(async move {
            let Ok(resolved) = request.resolved.metadata.downcast::<CodexResolved>() else {
                return Err(UnavailableReason::UnreadableTranscript);
            };
            start_codex_feed(
                resolved.report_path,
                resolved.report,
                request.latest_count,
                request.poll_interval,
                request.event_tx,
            )
            .await
            .map_err(|_| UnavailableReason::TranscriptNotFound)
        })
    }
}

/// Validates that a launch token is a lowercase canonical UUID (prevents path traversal).
fn is_valid_codex_token(token: &str) -> bool {
    if token.len() != 36 {
        return false;
    }
    for (idx, b) in token.bytes().enumerate() {
        let is_dash = matches!(idx, 8 | 13 | 18 | 23);
        if is_dash {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

/// Resolves `<reports>/<token>.json` strictly for a valid UUID launch token.
pub fn codex_report_path(reports_dir: &Path, token: &str) -> Option<PathBuf> {
    is_valid_codex_token(token).then(|| reports_dir.join(format!("{token}.json")))
}

/// Resolves the PermissionRequest hook file beside `report_path`.
pub fn codex_permission_path(report_path: &Path) -> PathBuf {
    let s = report_path.to_string_lossy();
    if let Some(prefix) = s.strip_suffix(".json") {
        PathBuf::from(format!("{prefix}.permission.json"))
    } else {
        PathBuf::from(format!("{s}.permission.json"))
    }
}

#[derive(Debug, Clone)]
pub struct CodexReport {
    pub session_id: String,
    pub transcript_path: PathBuf,
}

pub fn read_codex_report(report_path: &Path) -> Option<CodexReport> {
    let raw = fs::read_to_string(report_path).ok()?;
    let Value::Object(obj) = serde_json::from_str::<Value>(&raw).ok()? else {
        return None;
    };
    let session_id = obj
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)?;
    let transcript_path = obj
        .get("transcript_path")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with('/') && s.len() <= 4096)?;
    Some(CodexReport {
        session_id: session_id.to_owned(),
        transcript_path: PathBuf::from(transcript_path),
    })
}

#[derive(Debug, Clone)]
pub struct CodexBaseRef {
    pub thread_id: String,
    pub end_byte_offset: usize,
}

#[derive(Debug, Clone)]
pub struct CodexSessionMeta {
    pub id: String,
    pub cwd: Option<String>,
    pub version: Option<String>,
    pub base: Option<CodexBaseRef>,
}

pub fn codex_session_meta(line: &str) -> Option<CodexSessionMeta> {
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
            let end_byte_offset = hb.get("end_byte_offset").and_then(Value::as_u64)? as usize;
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

fn read_first_line(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let _ = reader.read_line(&mut line).ok()?;
    Some(line.trim_end_matches(['\r', '\n']).to_owned())
}

fn resolve_codex_conversation_with_version(
    report_path: &Path,
    version_range: VersionRange,
) -> Result<(CodexReport, Option<String>), UnavailableReason> {
    let Some(report) = read_codex_report(report_path) else {
        return Err(UnavailableReason::NoSessionForPid);
    };
    let Some(head) = read_first_line(&report.transcript_path) else {
        return Err(UnavailableReason::TranscriptNotFound);
    };
    let Some(meta) = codex_session_meta(&head) else {
        return Err(UnavailableReason::UnreadableTranscript);
    };
    version_range.check_optional(meta.version.as_deref())?;
    Ok((report, meta.version))
}

pub fn resolve_codex_conversation(report_path: &Path) -> Result<CodexReport, UnavailableReason> {
    resolve_codex_conversation_with_version(report_path, CODEX_VERSION_RANGE)
        .map(|(report, _)| report)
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
pub fn codex_base_history(transcript_path: &Path, depth: usize) -> Vec<ConversationEntry> {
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
    while read_total < buf.len() {
        match file.read(&mut buf[read_total..]) {
            Ok(0) => break,
            Ok(n) => read_total += n,
            Err(_) => break,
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
        if let TranscriptLineResult::Entries {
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
pub struct CodexLineParser {
    cwd: Option<String>,
    asking: HashSet<String>,
}

impl Default for CodexLineParser {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexLineParser {
    pub fn new() -> Self {
        Self {
            cwd: None,
            asking: HashSet::new(),
        }
    }

    pub fn parse(&mut self, line: &str) -> TranscriptLineResult {
        let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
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
            return TranscriptLineResult::Ignored;
        }
        if rec_type != "event_msg" {
            return TranscriptLineResult::Unknown;
        }
        let Some(payload) = record.get("payload").and_then(Value::as_object) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(event_type) = payload.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };
        if event_type == "turn_aborted" {
            return parse_turn_aborted(payload, at);
        }
        if event_type != "item_completed" {
            return TranscriptLineResult::Ignored;
        }
        let Some(item) = payload.get("item").and_then(Value::as_object) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(item_type) = item.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };
        if IGNORED_CODEX_ITEMS.contains(&item_type) {
            return TranscriptLineResult::Ignored;
        }
        match parse_codex_item(item_type, item, at, self.cwd.as_deref()) {
            CodexItemParse::Entries(entries) if !entries.is_empty() => {
                TranscriptLineResult::Entries {
                    entries,
                    branch: None,
                }
            }
            CodexItemParse::Entries(_) => TranscriptLineResult::Ignored,
            CodexItemParse::Unknown => TranscriptLineResult::Unknown,
            CodexItemParse::Malformed => TranscriptLineResult::Malformed,
        }
    }
}

enum CodexItemParse {
    Entries(Vec<ConversationEntry>),
    Unknown,
    Malformed,
}

fn parse_turn_aborted(payload: &Map<String, Value>, at: Option<String>) -> TranscriptLineResult {
    let Some(turn_id) = payload
        .get("turn_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return TranscriptLineResult::Malformed;
    };
    let Some(reason) = payload
        .get("reason")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
    else {
        return TranscriptLineResult::Malformed;
    };
    if reason != "interrupted" {
        return TranscriptLineResult::Ignored;
    }
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(NoticeEntry {
                id: format!("{turn_id}:stopped"),
                text: "Stopped".to_owned(),
                tone: NoticeTone::Stopped as i32,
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
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id: id.to_owned(),
                        kind: MessageKind::User as i32,
                        text: shown,
                        at,
                        usage: None,
                        continues: false,
                        ask: None,
                    })),
                }])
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
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id: id.to_owned(),
                        kind: MessageKind::Assistant as i32,
                        text,
                        at,
                        usage: None,
                        continues: false,
                        ask,
                    })),
                }])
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
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Thinking(ThinkingEntry {
                        id: id.to_owned(),
                        text: parts.join("\n\n"),
                        at,
                        usage: None,
                        continues: false,
                    })),
                }])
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
            let text = if cmd.len() == 3 && matches!(cmd[1], "-c" | "-lc") {
                cmd[2].to_owned()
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
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Command as i32,
                        name: "exec".to_owned(),
                        text: truncate_chars(&text, TOOL_OUTPUT_MAX_CHARS),
                        scope: None,
                        file: None,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: codex_tool_status(status) as i32,
                        text: cut_text,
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
                },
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
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: tool_use_id.clone(),
                        tool_use_id: tool_use_id.clone(),
                        tool: ToolKind::Edit as i32,
                        name: "apply_patch".to_owned(),
                        text: display_text,
                        scope: None,
                        file,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                });
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{tool_use_id}:result"),
                        tool_use_id,
                        status: codex_tool_status(status) as i32,
                        text: String::new(),
                        line_count: 0,
                        exit_code: None,
                        first_line: None,
                        total_lines: None,
                        hunks,
                        has_hunks: true,
                        added: Some(added),
                        removed: Some(removed),
                        background: None,
                        task_id: None,
                        tool_count: None,
                        has_duration_ms: false,
                        duration_ms: 0,
                        parent: None,
                        at: at.clone(),
                    })),
                });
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
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Other as i32,
                        name: truncate_chars(&format!("mcp__{server}__{tool_name}"), 256),
                        text: truncate_chars(subject, TOOL_OUTPUT_MAX_CHARS),
                        scope: None,
                        file: None,
                        input: input_lines(args),
                        has_input: true,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: codex_tool_status(status) as i32,
                        text: cut_text,
                        line_count,
                        exit_code: None,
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
                },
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
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Search as i32,
                        name: "WebSearch".to_owned(),
                        text: truncate_chars(query, 4096),
                        scope: None,
                        file: None,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: ToolResultStatus::Done as i32,
                        text: cut_text,
                        line_count,
                        exit_code: None,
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
                },
            ])
        }
        "ContextCompaction" => CodexItemParse::Entries(vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: id.to_owned(),
                kind: MessageKind::Compaction as i32,
                text: String::new(),
                at,
                usage: None,
                continues: false,
                ask: None,
            })),
        }]),
        _ => CodexItemParse::Unknown,
    }
}

fn cut_ellipsis(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut s: String = text.chars().take(max.saturating_sub(1)).collect();
        s.push('\u{2026}');
        s
    }
}

/// Parses Codex's Plan-mode `request_user_input` `response_item` calls and outputs (decision 0141).
fn codex_question_record(
    payload: Option<&Value>,
    at: Option<String>,
    asking: &mut HashSet<String>,
) -> TranscriptLineResult {
    let Some(obj) = payload.and_then(Value::as_object) else {
        return TranscriptLineResult::Ignored;
    };
    let Some(kind) = obj.get("type").and_then(Value::as_str) else {
        return TranscriptLineResult::Ignored;
    };
    if kind == "function_call_output" {
        let Some(call_id) = obj
            .get("call_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            return TranscriptLineResult::Ignored;
        };
        if !asking.remove(call_id) {
            return TranscriptLineResult::Ignored;
        }
        return TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                    id: format!("{call_id}:output"),
                    tool_use_id: call_id.to_owned(),
                    status: ToolResultStatus::Done as i32,
                    text: String::new(),
                    line_count: 0,
                    exit_code: None,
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
        };
    }
    if kind != "function_call"
        || obj.get("name").and_then(Value::as_str) != Some("request_user_input")
    {
        return TranscriptLineResult::Ignored;
    }
    let Some(call_id) = obj
        .get("call_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return TranscriptLineResult::Ignored;
    };
    let Some(raw_args) = obj
        .get("arguments")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 256 * 1024)
    else {
        return TranscriptLineResult::Ignored;
    };
    let Ok(Value::Object(args_obj)) = serde_json::from_str::<Value>(raw_args) else {
        return TranscriptLineResult::Malformed;
    };
    let Some(raw_questions) = args_obj
        .get("questions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
    else {
        return TranscriptLineResult::Malformed;
    };
    let mut questions = Vec::new();
    for raw_q in raw_questions.iter().take(ASK_MAX_QUESTIONS) {
        let Some(q_obj) = raw_q.as_object() else {
            return TranscriptLineResult::Malformed;
        };
        let Some(parsed) = parse_ask_question(q_obj) else {
            return TranscriptLineResult::Malformed;
        };
        questions.push(parsed);
    }
    let Some(first) = questions.first().cloned() else {
        return TranscriptLineResult::Malformed;
    };
    asking.insert(call_id.to_owned());
    let several = questions.len() > 1;
    let ask = ConversationAsk {
        header: first.header,
        question: first.question.clone(),
        options: first.options,
        several,
        questions: if several { questions } else { Vec::new() },
        start: Vec::new(),
        next: Vec::new(),
        submit: Vec::new(),
    };
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                id: call_id.to_owned(),
                tool_use_id: call_id.to_owned(),
                tool: ToolKind::Other as i32,
                name: "request_user_input".to_owned(),
                text: truncate_chars(&first.question, TOOL_OUTPUT_MAX_CHARS),
                scope: None,
                file: None,
                input: Vec::new(),
                has_input: false,
                description: None,
                agent_type: None,
                ask: Some(ask),
                parent: None,
                at,
                usage: None,
            })),
        }],
        branch: None,
    }
}

/// Parses Codex async `AgentMessage.questions` into `ConversationAsk` with `shift+left` keys (decision 0131).
fn parse_codex_async_questions(raw: Option<&Value>) -> Option<ConversationAsk> {
    let arr = raw?.as_array()?;
    let first = arr.first()?.as_object()?;
    let title = first.get("title")?.as_str()?;
    if title.trim().is_empty() {
        return None;
    }
    let raw_options: Vec<&str> = first
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .take(16)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let several = arr.len() > 1 || raw_options.len() > 9;
    let options = raw_options
        .into_iter()
        .enumerate()
        .map(|(index, label)| AskOption {
            label: truncate_chars(label, 512),
            description: None,
            keys: if several {
                Vec::new()
            } else {
                vec!["shift+left".to_owned(), (index + 1).to_string()]
            },
        })
        .collect();
    Some(ConversationAsk {
        header: None,
        question: truncate_chars(title, 4096),
        options,
        several,
        questions: Vec::new(),
        start: Vec::new(),
        next: Vec::new(),
        submit: Vec::new(),
    })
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

fn parse_mcp_tool_name(tool: &str) -> Option<(&str, &str)> {
    let rest = tool.strip_prefix("mcp__")?;
    let sep = rest.find("__")?;
    let server = &rest[..sep];
    let name = &rest[sep + 2..];
    (!server.is_empty() && !name.is_empty()).then_some((server, name))
}

/// Extracts touched files from Codex's `*** Begin Patch` text (decision 0141).
pub fn codex_patch_files(patch: &str, cwd: Option<&str>) -> Vec<PermissionFile> {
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
                change: PermissionFileChange::Add as i32,
                move_to: None,
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Delete File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Delete as i32,
                move_to: None,
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Update File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Update as i32,
                move_to: None,
                lines: Vec::new(),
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

/// Converts a Codex PermissionRequest hook JSON report into a `PermissionEntry`.
pub fn codex_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<ConversationEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    if obj.get("session_id").and_then(Value::as_str) != Some(session_id) {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    if tool.len() > 256 {
        return None;
    }
    let cwd = match obj.get("cwd") {
        None => None,
        Some(Value::String(s)) if s.len() <= 4096 => Some(s.as_str()),
        Some(_) => return None,
    };
    let id = format!("codex-permission-{at_ms}");
    let at = Some(format_unix_ms_iso(at_ms));

    if tool == "apply_patch" {
        let patch = obj
            .get("tool_input")
            .and_then(Value::as_object)
            .and_then(|m| m.get("command"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?;
        let files = codex_patch_files(patch, cwd);
        if files.is_empty() {
            return None;
        }
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: "Would you like to make the following edits?".to_owned(),
                options: vec![
                    PermissionOption {
                        key: "1".to_owned(),
                        text: "Yes, proceed".to_owned(),
                    },
                    PermissionOption {
                        key: "2".to_owned(),
                        text: "Yes, and don't ask again for these files".to_owned(),
                    },
                    PermissionOption {
                        key: "3".to_owned(),
                        text: DECLINE_TEXT.to_owned(),
                    },
                ],
                escape: None,
                command: None,
                hunks: Vec::new(),
                has_hunks: false,
                added: None,
                removed: None,
                at,
                files,
                has_files: true,
            })),
        });
    }

    if let Some((server, mcp_tool)) = parse_mcp_tool_name(tool) {
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(&format!("Allow {server} to run {mcp_tool}?"), 1024),
                options: vec![PermissionOption {
                    key: "1".to_owned(),
                    text: "Allow".to_owned(),
                }],
                escape: Some("Cancel".to_owned()),
                command: None,
                hunks: Vec::new(),
                has_hunks: false,
                added: None,
                removed: None,
                at,
                files: Vec::new(),
                has_files: false,
            })),
        });
    }

    if tool != "Bash" {
        return None;
    }
    let tool_input = obj.get("tool_input")?.as_object()?;
    let command = tool_input
        .get("command")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let description = tool_input.get("description").and_then(Value::as_str);
    let network = description.and_then(|d| d.strip_prefix(NETWORK_PREFIX));
    let question = if let Some(target) = network {
        format!("Allow network access to {target}?")
    } else {
        description
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?")
            .to_owned()
    };
    let options = if network.is_some() {
        vec![
            PermissionOption {
                key: "1".to_owned(),
                text: "Yes, just this once".to_owned(),
            },
            PermissionOption {
                key: "2".to_owned(),
                text: "Yes, and allow this host for this conversation".to_owned(),
            },
            PermissionOption {
                key: "3".to_owned(),
                text: "Yes, and allow this host in the future".to_owned(),
            },
        ]
    } else {
        vec![PermissionOption {
            key: "1".to_owned(),
            text: "Yes, proceed".to_owned(),
        }]
    };
    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
            id: id.clone(),
            tool_use_id: id,
            question: cut_ellipsis(&question, 1024),
            options,
            escape: Some(DECLINE_TEXT.to_owned()),
            command: Some(cut_ellipsis(command, 4096)),
            hunks: Vec::new(),
            has_hunks: false,
            added: None,
            removed: None,
            at,
            files: Vec::new(),
            has_files: false,
        })),
    })
}

pub fn read_codex_permission(path: &Path, session_id: &str) -> Option<(ConversationEntry, i64)> {
    let raw = fs::read_to_string(path).ok()?;
    let meta = fs::metadata(path).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    let json: Value = serde_json::from_str(&raw).ok()?;
    let entry = codex_permission_entry(&json, session_id, mtime_ms)?;
    Some((entry, mtime_ms))
}

async fn start_rollout(
    transcript_path: PathBuf,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<(Vec<ConversationEntry>, bool, ActiveTail)> {
    let base_path = transcript_path.clone();
    let base = tokio::task::spawn_blocking(move || codex_base_history(&base_path, 0))
        .await
        .unwrap_or_default();
    let tx_entries = event_tx.clone();
    let tx_unreadable = event_tx;
    let mut parser = CodexLineParser::new();
    let (initial, unreadable, tail) = ActiveTail::start(
        transcript_path,
        Box::new(move |line| parser.parse(line)),
        Box::new(move |entries| {
            let _ = tx_entries.send(FeedEvent::Entries(entries));
        }),
        Box::new(move || {
            let _ = tx_unreadable.send(FeedEvent::Unreadable);
        }),
    )
    .await?;
    let mut history = base;
    history.extend(initial);
    Ok((history, unreadable, tail))
}

/// Starts tailing a Codex rollout, watching its SessionStart & PermissionRequest hook reports.
pub async fn start_codex_feed(
    report_path: PathBuf,
    report: CodexReport,
    latest_count: usize,
    poll_ms: Duration,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<OpenFeed> {
    let (stop_tx, stop_rx) = watch::channel(false);
    let tails: Arc<StdMutex<Vec<ActiveTail>>> = Arc::new(StdMutex::new(Vec::new()));

    let (history, unreadable, rollout_tail) =
        start_rollout(report.transcript_path.clone(), event_tx.clone()).await?;
    if let Ok(mut guard) = tails.lock() {
        guard.push(rollout_tail);
    }

    let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = history.len().saturating_sub(latest.len());

    let permission_path = codex_permission_path(&report_path);
    let initial_perm_path = permission_path.clone();
    let initial_session_id = report.session_id.clone();
    let initial_perm = tokio::task::spawn_blocking(move || {
        read_codex_permission(&initial_perm_path, &initial_session_id)
    })
    .await
    .ok()
    .flatten();

    let mut opening_entries = latest;
    let mut initial_asked_at: Option<String> = None;
    if let Some((perm_entry, _)) = initial_perm {
        let perm_at = entry_at(&perm_entry).map(ToOwned::to_owned);
        initial_asked_at = perm_at.clone();
        let last_at = history.last().and_then(entry_at);
        let answered = match (last_at, perm_at.as_deref()) {
            (Some(last), Some(asked)) => last > asked,
            _ => false,
        };
        if !answered {
            opening_entries.push(perm_entry);
        }
    }

    let mut handles = Vec::new();
    if !unreadable {
        let mut watch_stop = stop_rx;
        let watch_tails = Arc::clone(&tails);
        let watch_tx = event_tx;
        let mut current_session = report.session_id.clone();
        let mut asked_at = initial_asked_at;
        handles.push(tokio::spawn(async move {
            let mut switches = 0u64;
            let mut ticker = tokio::time::interval(poll_ms.max(Duration::from_millis(250)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    _ = async { let _ = watch_stop.wait_for(|&v| v).await; } => break,
                    _ = ticker.tick() => {
                        let pp = permission_path.clone();
                        let cur = current_session.clone();
                        if let Ok(Some((perm, _))) = tokio::task::spawn_blocking(move || {
                            read_codex_permission(&pp, &cur)
                        })
                        .await
                        {
                            let perm_at = entry_at(&perm).map(ToOwned::to_owned);
                            if perm_at != asked_at {
                                asked_at = perm_at;
                                let _ = watch_tx.send(FeedEvent::Entries(vec![perm]));
                            }
                        }

                        let rp = report_path.clone();
                        let next_report = tokio::task::spawn_blocking(move || read_codex_report(&rp))
                            .await
                            .ok()
                            .flatten();
                        let Some(next_report) = next_report else {
                            continue;
                        };
                        if next_report.session_id == current_session {
                            continue;
                        }
                        current_session = next_report.session_id.clone();
                        asked_at = None;
                        if let Ok(mut guard) = watch_tails.lock() {
                            for tail in guard.iter_mut() {
                                tail.stop();
                            }
                            guard.clear();
                        }
                        switches += 1;
                        let _ = watch_tx.send(FeedEvent::Entries(vec![ConversationEntry {
                            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                                id: format!("new-conversation-{switches}"),
                                kind: MessageKind::NewConversation as i32,
                                text: String::new(),
                                at: Some(now_iso_utc()),
                                usage: None,
                                continues: false,
                                ask: None,
                            })),
                        }]));

                        let target = current_session.clone();
                        loop {
                            let rp2 = report_path.clone();
                            let resolved = tokio::task::spawn_blocking(move || {
                                resolve_codex_conversation(&rp2)
                            })
                            .await
                            .ok();
                            if *watch_stop.borrow() {
                                return;
                            }
                            if let Some(Ok(found)) = resolved
                                && found.session_id == target
                            {
                                if let Ok((next_history, next_unreadable, next_tail)) =
                                    start_rollout(found.transcript_path, watch_tx.clone()).await
                                {
                                    if let Ok(mut guard) = watch_tails.lock() {
                                        guard.push(next_tail);
                                    }
                                    if next_unreadable {
                                        let _ = watch_tx.send(FeedEvent::Unreadable);
                                        return;
                                    }
                                    if !next_history.is_empty() {
                                        let slice = latest_within_budget(
                                            &next_history,
                                            latest_count,
                                            FRAME_ENTRIES_BUDGET,
                                        );
                                        if !slice.is_empty() {
                                            let _ = watch_tx.send(FeedEvent::Entries(slice));
                                        }
                                    }
                                }
                                break;
                            }
                            tokio::select! {
                                _ = watch_stop.wait_for(|&v| v) => return,
                                _ = tokio::time::sleep(poll_ms) => {}
                            }
                        }
                    }
                }
            }
        }));
    }

    Ok(OpenFeed {
        conversation_id: report.session_id,
        initial_entries: opening_entries,
        initial_more: from > 0,
        unreadable,
        history,
        from,
        stop_tx,
        handles,
        tails,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_codex_rollout_items_and_turn_aborted() {
        let mut parser = CodexLineParser::new();
        let meta = r#"{"type":"session_meta","payload":{"id":"s1","cwd":"/work/app","cli_version":"0.175.0"}}"#;
        assert!(matches!(parser.parse(meta), TranscriptLineResult::Ignored));

        let user = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u1","content":[{"type":"text","text":"Refactor"}]}}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(user) else {
            panic!("expected user message");
        };
        assert_eq!(entries.len(), 1);

        let cmd = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"c1","command":["/bin/zsh","-lc","cargo test"],"status":"completed","aggregated_output":"ok\n","exit_code":0}}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(cmd) else {
            panic!("expected command entries");
        };
        assert_eq!(entries.len(), 2);

        let stop = r#"{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"turn1","reason":"interrupted"}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(stop) else {
            panic!("expected stopped notice");
        };
        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::Notice(n)) => {
                assert_eq!(n.id, "turn1:stopped");
                assert_eq!(n.text, "Stopped");
                assert_eq!(n.tone, NoticeTone::Stopped as i32);
            }
            other => panic!("expected Stopped notice, got {other:?}"),
        }
    }

    #[test]
    fn parses_codex_permission_hook_report() {
        let json = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "sess-1",
            "tool_name": "Bash",
            "tool_input": {
                "command": "curl https://example.com",
                "description": "network-access example.com"
            }
        });
        let entry = codex_permission_entry(&json, "sess-1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Allow network access to example.com?");
                assert_eq!(p.options[0].text, "Yes, just this once");
                assert_eq!(p.command.as_deref(), Some("curl https://example.com"));
            }
            other => panic!("expected Permission, got {other:?}"),
        }
    }

    #[test]
    fn rejects_non_uuid_codex_token_for_path_safety() {
        let reports = Path::new("/tmp/codex-chat");
        assert!(codex_report_path(reports, "../escape").is_none());
        assert!(codex_report_path(reports, "019b0000-0000-7000-8000-000000000012").is_some());
    }

    #[test]
    fn parses_codex_apply_patch_permission_with_files_and_mcp_permission() {
        let patch = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "sess-1",
            "cwd": "/work/repo",
            "tool_name": "apply_patch",
            "tool_input": {
                "command": "*** Begin Patch\n*** Update File: src/lib.rs\n@@\n-old\n+new1\n+new2\n*** Add File: src/extra.rs\n+hello\n*** End Patch"
            }
        });
        let entry = codex_permission_entry(&patch, "sess-1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Would you like to make the following edits?");
                assert!(p.has_files);
                assert_eq!(p.files.len(), 2);
                assert_eq!(p.files[0].path, "src/lib.rs");
                assert_eq!(p.files[0].change, PermissionFileChange::Update as i32);
                assert_eq!(p.files[0].lines, vec!["@@", "-old", "+new1", "+new2"]);
                assert_eq!(p.files[1].path, "src/extra.rs");
                assert_eq!(p.files[1].change, PermissionFileChange::Add as i32);
                assert_eq!(p.files[1].lines, vec!["+hello"]);
            }
            other => panic!("expected Permission, got {other:?}"),
        }

        let mcp = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "sess-1",
            "tool_name": "mcp__github__list_prs",
            "tool_input": { "repo": "sigo" }
        });
        let entry = codex_permission_entry(&mcp, "sess-1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Allow github to run list_prs?");
                assert_eq!(p.options.len(), 1);
                assert_eq!(p.escape.as_deref(), Some("Cancel"));
            }
            other => panic!("expected Permission, got {other:?}"),
        }
    }

    #[test]
    fn parses_codex_plan_mode_request_user_input_and_async_agent_questions() {
        let mut parser = CodexLineParser::new();
        let req_line = r#"{"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"call-1","arguments":"{\"questions\":[{\"header\":\"Scope\",\"question\":\"Which package?\",\"options\":[{\"label\":\"Web\"},{\"label\":\"Mobile\"}]}]}"}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(req_line) else {
            panic!("expected tool_call for request_user_input");
        };
        assert_eq!(entries.len(), 1);
        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(tc)) => {
                assert_eq!(tc.tool_use_id, "call-1");
                let ask = tc.ask.as_ref().expect("ask payload");
                assert_eq!(ask.header.as_deref(), Some("Scope"));
                assert_eq!(ask.options.len(), 2);
                assert_eq!(ask.options[0].label, "Web");
            }
            other => panic!("expected ToolCall, got {other:?}"),
        }

        let out_line = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"call-1","output":"ok"}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(out_line) else {
            panic!("expected tool_result for call-1");
        };
        assert_eq!(entries.len(), 1);

        let async_q = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"a1","content":[{"type":"Text","text":"Need your choice"}],"questions":[{"title":"Pick one?","options":["Alpha","Beta"]}]}}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(async_q) else {
            panic!("expected agent message with ask");
        };
        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) => {
                let ask = m.ask.as_ref().expect("message ask");
                assert_eq!(ask.question, "Pick one?");
                assert_eq!(ask.options[0].keys, vec!["shift+left", "1"]);
                assert_eq!(ask.options[1].keys, vec!["shift+left", "2"]);
            }
            other => panic!("expected Message, got {other:?}"),
        }

        let reply_line = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"<send_user_message_question_reply>[{\"answer\":\"Alpha\"}]</send_user_message_question_reply>"}]}}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parser.parse(reply_line) else {
            panic!("expected unwrapped user reply");
        };
        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) => {
                assert_eq!(m.text, "Alpha");
            }
            other => panic!("expected Message, got {other:?}"),
        }
    }
}

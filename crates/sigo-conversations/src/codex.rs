//! Codex process-based rollout discovery, PermissionRequest hook reading, rollout JSONL parsing,
//! paginated fork base history, and live conversation feed (ADR-0086, decision 0131, SIGO-1034).

use std::borrow::Cow;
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
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::{
    AdapterPaths, BoxFuture, ChatAdapter, FeedEvent, OpenFeed, ReadFeedRequest,
    ResolvedConversation, ResolvedSession, ScreenState, TerminalFacts, VersionRange,
};
use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget, truncate_chars};
use crate::claude::{
    TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES, cut_output, first_string_value,
    format_unix_ms_iso, input_lines, kept_hunks, now_iso_utc, parse_ask_question,
};
use crate::codex_screen::{detect_codex_screen, read_codex_input_draft};
use crate::hooks::codex_permission_path;
use crate::proc_files::open_files_for_pid;
use crate::tail::{ActiveTail, TranscriptLineResult, entry_at};
use crate::{ASK_MAX_QUESTIONS, CODEX_APP, CODEX_CHAT_LABEL, PERMISSION_MAX_FILES};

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
pub(crate) const CODEX_VERSION_RANGE: VersionRange = VersionRange::new([0, 174, 0], [1, 0, 0]);

struct CodexResolved {
    pid: u32,
    codex_home: PathBuf,
    session_id: String,
    transcript_path: PathBuf,
}

/// Resolves Codex's home directory (`SIGO_CODEX_HOME`, `CODEX_HOME`, or `$HOME/.codex`).
pub(crate) fn resolve_codex_home() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("SIGO_CODEX_HOME")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if let Some(codex_home) = std::env::var_os("CODEX_HOME")
        && !codex_home.is_empty()
    {
        return PathBuf::from(codex_home);
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".codex");
    }
    PathBuf::from(".codex")
}

/// Returns true when the terminal's command line explicitly runs Codex with `--no-daemon`.
pub(crate) fn argv_has_no_daemon(argv: &[String]) -> bool {
    if argv.iter().any(|arg| arg == "--no-daemon") {
        return true;
    }
    // Fallback when `foreground.argv` is temporarily unavailable and `TerminalFacts` fell back to
    // Sigo's `sigo-agent` login-shell wrapper argv.
    if argv.get(3).map(String::as_str) == Some("sigo-agent")
        && let Some(cmd) = argv.get(4)
    {
        return cmd
            .split_whitespace()
            .any(|tok| tok == "--no-daemon" || tok == "'--no-daemon'" || tok == "\"--no-daemon\"");
    }
    false
}

/// Extracts the `YYYY-MM-DDTHH-MM-SS` timestamp prefix from a Codex rollout filename.
fn rollout_filename_timestamp(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let rest = name.strip_prefix("rollout-")?;
    let ts = rest.get(..19)?;
    // `YYYY-MM-DDTHH-MM-SS`: digits everywhere except the fixed separators.
    let valid = ts.bytes().enumerate().all(|(idx, byte)| match idx {
        4 | 7 | 13 | 16 => byte == b'-',
        10 => byte == b'T',
        _ => byte.is_ascii_digit(),
    });
    valid.then(|| ts.to_owned())
}

fn is_codex_rollout_path(path: &Path, sessions_dir: &Path) -> bool {
    if !path.starts_with(sessions_dir) {
        return false;
    }
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with("rollout-"))
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct RolloutFreshness {
    timestamp: Option<String>,
    created: Option<std::time::SystemTime>,
    modified: Option<std::time::SystemTime>,
    file_name: String,
}

fn newest_codex_rollout(paths: &[PathBuf], sessions_dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(RolloutFreshness, PathBuf)> = None;
    for path in paths {
        if !is_codex_rollout_path(path, sessions_dir) {
            continue;
        }
        let meta = fs::metadata(path).ok();
        let key = RolloutFreshness {
            timestamp: rollout_filename_timestamp(path),
            created: meta.as_ref().and_then(|m| m.created().ok()),
            modified: meta.as_ref().and_then(|m| m.modified().ok()),
            file_name: path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_owned(),
        };
        if best.as_ref().is_none_or(|(best_key, _)| key > *best_key) {
            best = Some((key, path.clone()));
        }
    }
    best.map(|(_, path)| path)
}

fn find_newest_open_codex_rollout(
    pid: u32,
    codex_home: &Path,
) -> Result<Option<PathBuf>, UnavailableReason> {
    let open_files = open_files_for_pid(pid).map_err(|_| UnavailableReason::NoForegroundProcess)?;
    let sessions_dir = codex_home.join("sessions");
    let Ok(canonical_sessions) = fs::canonicalize(&sessions_dir) else {
        return Ok(None);
    };
    Ok(newest_codex_rollout(&open_files, &canonical_sessions))
}

fn resolve_codex_from_process(
    pid: Option<u32>,
    argv: &[String],
    codex_home: &Path,
    version_range: VersionRange,
) -> ResolvedConversation {
    let Some(pid) = pid else {
        return ResolvedConversation::Unavailable(UnavailableReason::NoForegroundProcess);
    };
    let rollout_path = match find_newest_open_codex_rollout(pid, codex_home) {
        Ok(Some(path)) => path,
        Ok(None) => {
            if argv_has_no_daemon(argv) {
                return ResolvedConversation::NotStarted;
            }
            return ResolvedConversation::Unavailable(UnavailableReason::CodexDaemonMode);
        }
        Err(reason) => return ResolvedConversation::Unavailable(reason),
    };
    let Some(head) = read_first_line(&rollout_path) else {
        return ResolvedConversation::NotStarted;
    };
    if head.trim().is_empty() {
        return ResolvedConversation::NotStarted;
    }
    let Some(meta) = codex_session_meta(&head) else {
        return ResolvedConversation::Unavailable(UnavailableReason::UnreadableTranscript);
    };
    if let Err(reason) = version_range.check_optional(meta.version.as_deref()) {
        return ResolvedConversation::Unavailable(reason);
    }
    let session_id = meta.id;
    ResolvedConversation::Open(
        ResolvedSession::new(session_id.clone())
            .with_version(meta.version)
            .with_transcript_path(Some(rollout_path.clone()))
            .with_metadata(CodexResolved {
                pid,
                codex_home: codex_home.to_path_buf(),
                session_id,
                transcript_path: rollout_path,
            }),
    )
}

/// [`ChatAdapter`] implementation for native Codex terminals (ADR-0086).
#[derive(Debug, Default)]
pub struct CodexAdapter {
    codex_home_override: Option<PathBuf>,
}

impl CodexAdapter {
    pub const fn new() -> Self {
        Self {
            codex_home_override: None,
        }
    }

    fn resolve_from_report(
        &self,
        terminal: &TerminalFacts,
        paths: &AdapterPaths,
        range: VersionRange,
    ) -> Option<ResolvedConversation> {
        let token = terminal.label(CODEX_CHAT_LABEL)?;
        if !crate::hooks::is_valid_chat_token(token) {
            return None;
        }
        let report_path = paths.hook_reports_dir.join(format!("{token}.json"));
        let raw = fs::read_to_string(report_path).ok()?;
        let Value::Object(obj) = serde_json::from_str::<Value>(&raw).ok()? else {
            return None;
        };
        let report_session = obj
            .get("session_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)?
            .to_owned();
        let transcript_path = PathBuf::from(
            obj.get("transcript_path")
                .and_then(Value::as_str)
                .filter(|s| s.starts_with('/') && s.len() <= 4096)?,
        );
        let head = read_first_line(&transcript_path)?;
        if head.trim().is_empty() {
            return Some(ResolvedConversation::NotStarted);
        }
        let meta = codex_session_meta(&head)?;
        if let Err(reason) = range.check_optional(meta.version.as_deref()) {
            return Some(ResolvedConversation::Unavailable(reason));
        }
        let session_id = if meta.id.is_empty() {
            report_session
        } else {
            meta.id
        };
        let pid = terminal.pid.unwrap_or(0);
        let codex_home = self.codex_home();
        Some(ResolvedConversation::Open(
            ResolvedSession::new(session_id.clone())
                .with_version(meta.version)
                .with_transcript_path(Some(transcript_path.clone()))
                .with_metadata(CodexResolved {
                    pid,
                    codex_home,
                    session_id,
                    transcript_path,
                }),
        ))
    }

    pub fn with_codex_home(codex_home: PathBuf) -> Self {
        Self {
            codex_home_override: Some(codex_home),
        }
    }

    fn codex_home(&self) -> PathBuf {
        self.codex_home_override
            .clone()
            .unwrap_or_else(resolve_codex_home)
    }
}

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
        let pid = terminal.pid;
        let argv = terminal.argv.clone();
        let codex_home = self.codex_home();
        let range = self.version_range();
        let terminal = terminal.clone();
        let paths = paths.clone();
        Box::pin(async move {
            let resolved = tokio::task::spawn_blocking(move || {
                resolve_codex_from_process(pid, &argv, &codex_home, range)
            })
            .await
            .unwrap_or(ResolvedConversation::Unavailable(
                UnavailableReason::UnreadableTranscript,
            ));
            if matches!(resolved, ResolvedConversation::Open(_)) {
                return resolved;
            }
            self.resolve_from_report(&terminal, &paths, range)
                .unwrap_or(resolved)
        })
    }

    fn read(&self, request: ReadFeedRequest) -> BoxFuture<'_, Result<OpenFeed, UnavailableReason>> {
        Box::pin(async move {
            let Ok(resolved) = request.resolved.metadata.downcast::<CodexResolved>() else {
                return Err(UnavailableReason::UnreadableTranscript);
            };
            let permission_path = request
                .terminal
                .label(CODEX_CHAT_LABEL)
                .and_then(|token| codex_permission_path(&request.paths.hook_reports_dir, token));
            start_codex_feed(
                *resolved,
                permission_path,
                request.latest_count,
                request.poll_interval,
                request.event_tx,
            )
            .await
            .map_err(|_| UnavailableReason::TranscriptNotFound)
        })
    }

    fn detect_screen(&self, screen_text: &str) -> ScreenState {
        detect_codex_screen(screen_text)
    }

    fn read_input_draft(&self, screen_text: &str) -> Option<String> {
        read_codex_input_draft(screen_text)
    }

    /// Codex opens a completion popup while the cursor sits in a `$skill` or `@file` token, and
    /// Enter then accepts the popup's choice instead of submitting: the message stays in the
    /// input as a draft, and an `@` token is rewritten to the chosen item. A message that ends in
    /// a space has no open popup, so Enter always submits the text as written. Codex trims the
    /// trailing space (measured on codex-cli 0.179.0, SIGO-1302).
    fn paste_text<'a>(&self, text: &'a str) -> Cow<'a, str> {
        if text.ends_with(' ') {
            Cow::Borrowed(text)
        } else {
            Cow::Owned(format!("{text} "))
        }
    }
}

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

fn read_first_line(path: &Path) -> Option<String> {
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
pub(crate) fn codex_base_history(transcript_path: &Path, depth: usize) -> Vec<ConversationEntry> {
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

    pub(crate) fn parse(&mut self, line: &str) -> TranscriptLineResult {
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
pub(crate) fn codex_permission_entry(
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

pub(crate) fn read_codex_permission(
    path: &Path,
    session_id: &str,
) -> Option<(ConversationEntry, i64)> {
    let raw = fs::read_to_string(path).ok()?;
    let meta = fs::metadata(path).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis();
    let mtime_ms = i64::try_from(mtime_ms).unwrap_or(i64::MAX);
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

/// Starts tailing a Codex rollout, watching for newer open rollouts (e.g. after `/new`) and
/// optional per-launch `PermissionRequest` hook reports.
async fn start_codex_feed(
    resolved: CodexResolved,
    permission_path: Option<PathBuf>,
    latest_count: usize,
    poll_ms: Duration,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<OpenFeed> {
    let cancel = CancellationToken::new();
    let tasks = TaskTracker::new();
    let tails: Arc<StdMutex<Vec<ActiveTail>>> = Arc::new(StdMutex::new(Vec::new()));

    let (history, unreadable, rollout_tail) =
        start_rollout(resolved.transcript_path.clone(), event_tx.clone()).await?;
    if let Ok(mut guard) = tails.lock() {
        guard.push(rollout_tail);
    }

    let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = history.len().saturating_sub(latest.len());

    let initial_perm = match permission_path.clone() {
        Some(initial_perm_path) => {
            let initial_session_id = resolved.session_id.clone();
            tokio::task::spawn_blocking(move || {
                read_codex_permission(&initial_perm_path, &initial_session_id)
            })
            .await
            .ok()
            .flatten()
        }
        None => None,
    };

    let mut opening_entries = latest;
    let mut initial_asked_at: Option<String> = None;
    if let Some((perm_entry, _)) = initial_perm {
        let perm_at = entry_at(&perm_entry).map(ToOwned::to_owned);
        initial_asked_at.clone_from(&perm_at);
        let last_at = history.last().and_then(entry_at);
        let answered = match (last_at, perm_at.as_deref()) {
            (Some(last), Some(asked)) => last > asked,
            _ => false,
        };
        if !answered {
            opening_entries.push(perm_entry);
        }
    }

    if !unreadable {
        let watch_cancel = cancel.clone();
        let watch_tails = Arc::clone(&tails);
        let watch_tx = event_tx;
        let pid = resolved.pid;
        let codex_home = resolved.codex_home;
        let mut current_session = resolved.session_id.clone();
        let mut current_rollout_path = resolved.transcript_path;
        let mut asked_at = initial_asked_at;
        tasks.spawn(async move {
            let mut switches = 0u64;
            let mut ticker = tokio::time::interval(poll_ms.max(Duration::from_millis(250)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    () = watch_cancel.cancelled() => break,
                    _ = ticker.tick() => {
                        if let Some(ref perm_path) = permission_path {
                            let pp = perm_path.clone();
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
                        }

                        let home_for_scan = codex_home.clone();
                        let next_rollout = tokio::task::spawn_blocking(move || {
                            let next_path = find_newest_open_codex_rollout(pid, &home_for_scan).ok()??;
                            let head = read_first_line(&next_path)?;
                            if head.trim().is_empty() {
                                return None;
                            }
                            let meta = codex_session_meta(&head)?;
                            Some((next_path, meta))
                        })
                        .await
                        .ok()
                        .flatten();

                        let Some((next_path, next_meta)) = next_rollout else {
                            continue;
                        };
                        if next_path == current_rollout_path || next_meta.id == current_session {
                            continue;
                        }
                        if watch_cancel.is_cancelled() {
                            return;
                        }

                        current_rollout_path = next_path.clone();
                        current_session = next_meta.id;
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

                        if let Ok((next_history, next_unreadable, next_tail)) =
                            start_rollout(next_path, watch_tx.clone()).await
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
                    }
                }
            }
        });
    }

    Ok(OpenFeed {
        conversation_id: resolved.session_id,
        initial_entries: opening_entries,
        initial_more: from > 0,
        initial_config: Vec::new(),
        unreadable,
        history,
        from,
        cancel,
        tasks,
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
    fn rejects_non_uuid_codex_token_for_permission_path_safety() {
        let reports = Path::new("/tmp/codex-chat");
        assert!(codex_permission_path(reports, "../escape").is_none());
        assert_eq!(
            codex_permission_path(reports, "019b0000-0000-7000-8000-000000000012"),
            Some(reports.join("019b0000-0000-7000-8000-000000000012.permission.json"))
        );
    }

    #[test]
    fn detects_no_daemon_flag_in_direct_and_sigo_wrapper_argv() {
        assert!(argv_has_no_daemon(&[
            "codex".to_owned(),
            "--no-daemon".to_owned()
        ]));
        assert!(!argv_has_no_daemon(&["codex".to_owned()]));
        assert!(!argv_has_no_daemon(&[
            "codex".to_owned(),
            "explain --no-daemon".to_owned()
        ]));
        assert!(argv_has_no_daemon(&[
            "/bin/sh".to_owned(),
            "-c".to_owned(),
            "exec ...".to_owned(),
            "sigo-agent".to_owned(),
            "codex '--no-daemon' '-c' 'check_for_update_on_startup=false'".to_owned()
        ]));
    }

    #[test]
    fn picks_newest_codex_rollout_by_timestamp_and_ignores_outside_sessions_dir() {
        let sessions = Path::new("/codex/sessions");
        let outside = PathBuf::from("/tmp/rollout-2099-01-01T00-00-00-outside.jsonl");
        let older = sessions.join("2026/12/17/rollout-2026-12-17T09-00-00-a.jsonl");
        let newer = sessions.join("2026/12/17/rollout-2026-12-17T10-30-00-b.jsonl");
        let other = sessions.join("2026/12/17/not-a-rollout.jsonl");

        let picked = newest_codex_rollout(&[outside, older, other, newer.clone()], sessions);
        assert_eq!(picked, Some(newer));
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

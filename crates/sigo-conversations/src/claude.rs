//! Claude Code session discovery, JSONL transcript parser, subagent tailing,
//! next-message suggestion reader, and live conversation feed (ADR-0012, SIGO-845).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};
use sigo_protocol::conversations::v1::{
    AskOption, AskQuestion, CommandEntry, CommandOutputEntry, ConversationAsk, ConversationCommand,
    ConversationEntry, ConversationUsage, MessageEntry, MessageKind, NoticeEntry, NoticeTone,
    PermissionEntry, PermissionFile, PermissionFileChange, PermissionOption, PlanEntry, PlanTask,
    PlanTaskStatus, ThinkingEntry, ToolCallEntry, ToolHunk, ToolInputPair, ToolKind,
    ToolResultEntry, ToolResultStatus, UnavailableReason, conversation_entry,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::adapter::{
    AdapterPaths, BoxFuture, ChatAdapter, ReadFeedRequest, ResolvedConversation, ResolvedSession,
    ScreenState, TerminalFacts, VersionRange,
};
pub(crate) use crate::adapter::{FeedEvent, OpenFeed};
use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget, truncate_chars};
use crate::claude_screen::{detect_claude_screen, read_claude_input_draft};
use crate::commands::list_claude_commands;
use crate::hooks::claude_permission_path;
use crate::tail::{ActiveTail, TranscriptLineResult, entry_at};
use crate::{ASK_MAX_QUESTIONS, CLAUDE_CHAT_LABEL, CLAUDE_CODE_APP, PERMISSION_MAX_FILES};

/// Lines of output, excerpt, or diff kept per tool result.
pub(crate) const TOOL_OUTPUT_MAX_LINES: usize = 200;
/// Characters of output kept per tool result.
pub(crate) const TOOL_OUTPUT_MAX_CHARS: usize = 32 * 1024;
/// Characters kept for a background subagent's finish notice preview.
pub(crate) const NOTICE_RESULT_MAX_CHARS: usize = 2000;
/// Max tasks kept in a plan entry.
pub(crate) const PLAN_MAX_TASKS: usize = 50;
/// Max characters per task text in a plan entry.
pub(crate) const PLAN_TASK_MAX_CHARS: usize = 256;
/// Max characters for next-message suggestion.
pub(crate) const CONVERSATIONS_MAX_SUGGESTION_CHARS: usize = 500;

const INPUT_VALUE_MAX_CHARS: usize = 500;
const INPUT_MAX_KEYS: usize = 12;
const NESTED_LINE_MAX_CHARS: usize = 500;
const FIND_SUBAGENT_TIMEOUT: Duration = Duration::from_secs(30);

/// Verified Claude Code semver range `[2.1.0, 3.0.0)`.
pub(crate) const CLAUDE_VERSION_RANGE: VersionRange = VersionRange::new([2, 1, 0], [3, 0, 0]);

pub(crate) fn supported_claude_version(version: &str) -> bool {
    CLAUDE_VERSION_RANGE.contains(version)
}

/// [`ChatAdapter`] implementation for native Claude Code terminals (ADR-0086).
#[derive(Debug, Default, Clone)]
pub struct ClaudeAdapter {
    claude_home_override: Option<PathBuf>,
}

impl ClaudeAdapter {
    pub const fn new() -> Self {
        Self {
            claude_home_override: None,
        }
    }

    /// Creates a [`ClaudeAdapter`] pinned to an explicit Claude home directory for isolated tests.
    pub fn with_claude_home(claude_home: PathBuf) -> Self {
        Self {
            claude_home_override: Some(claude_home),
        }
    }

    fn claude_home(&self, paths: &AdapterPaths) -> PathBuf {
        self.claude_home_override
            .clone()
            .unwrap_or_else(|| paths.claude_home.clone())
    }
}

impl ChatAdapter for ClaudeAdapter {
    fn app(&self) -> &str {
        CLAUDE_CODE_APP
    }

    fn version_range(&self) -> VersionRange {
        CLAUDE_VERSION_RANGE
    }

    fn hands_back(&self) -> bool {
        true
    }

    fn resolve<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, ResolvedConversation> {
        let claude_home = self.claude_home(paths);
        let pid = terminal.pid;
        let range = self.version_range();
        Box::pin(async move {
            let res = tokio::task::spawn_blocking(move || {
                let session = read_claude_session_file(&claude_home, pid)?;
                range.check_optional(session.version.as_deref())?;
                let Some(transcript_path) =
                    find_claude_transcript(&claude_home, &session.session_id)
                else {
                    return Err(UnavailableReason::TranscriptNotFound);
                };
                Ok((session, transcript_path))
            })
            .await
            .unwrap_or(Err(UnavailableReason::InvalidTranscriptFile));

            match res {
                Ok((session, transcript_path)) => {
                    let conv = ClaudeConversation {
                        pid: session.pid,
                        session_id: session.session_id.clone(),
                        transcript_path: transcript_path.clone(),
                    };
                    ResolvedConversation::Open(
                        ResolvedSession::new(session.session_id)
                            .with_version(session.version)
                            .with_transcript_path(Some(transcript_path))
                            .with_metadata(conv),
                    )
                }
                Err(
                    UnavailableReason::NoConversationForPid | UnavailableReason::TranscriptNotFound,
                ) => ResolvedConversation::NotStarted,
                Err(reason) => ResolvedConversation::Unavailable(reason),
            }
        })
    }

    fn read(&self, request: ReadFeedRequest) -> BoxFuture<'_, Result<OpenFeed, UnavailableReason>> {
        let claude_home = self.claude_home(&request.paths);
        Box::pin(async move {
            let Ok(conv) = request.resolved.metadata.downcast::<ClaudeConversation>() else {
                return Err(UnavailableReason::InvalidTranscriptFile);
            };
            let permission_path = request
                .terminal
                .label(CLAUDE_CHAT_LABEL)
                .and_then(|token| claude_permission_path(&request.paths.hook_reports_dir, token));
            start_claude_feed(
                claude_home,
                *conv,
                permission_path,
                request.latest_count,
                request.poll_interval,
                request.event_tx,
            )
            .await
            .map_err(|_| UnavailableReason::TranscriptNotFound)
        })
    }

    fn commands<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, Vec<ConversationCommand>> {
        let claude_home = self.claude_home(paths);
        let pid = terminal.pid;
        Box::pin(async move {
            tokio::task::spawn_blocking(move || list_claude_commands(&claude_home, pid))
                .await
                .unwrap_or_default()
        })
    }

    fn detect_screen(&self, screen_text: &str) -> ScreenState {
        detect_claude_screen(screen_text)
    }

    fn read_input_draft(&self, screen_text: &str) -> Option<String> {
        read_claude_input_draft(screen_text)
    }

    fn supports_suggestion(&self) -> bool {
        true
    }

    fn suggestion(&self, screen_text: &str) -> Option<String> {
        claude_suggestion(screen_text)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ClaudeSessionFile {
    pub pid: u32,
    pub session_id: String,
    pub cwd: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ClaudeConversation {
    pub pid: u32,
    pub session_id: String,
    pub transcript_path: PathBuf,
}

fn is_valid_claude_session_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// Reads `<claude_home>/sessions/<pid>.json` strictly without guessing.
pub(crate) fn read_claude_session_file(
    claude_home: &Path,
    pid: Option<u32>,
) -> Result<ClaudeSessionFile, UnavailableReason> {
    let Some(pid) = pid.filter(|&p| p > 0) else {
        return Err(UnavailableReason::NoForegroundProcess);
    };
    let path = claude_home.join("sessions").join(format!("{pid}.json"));
    let raw = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err)
            if matches!(
                err.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            return Err(UnavailableReason::NoConversationForPid);
        }
        Err(_) => return Err(UnavailableReason::InvalidTranscriptFile),
    };
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
        return Err(UnavailableReason::InvalidTranscriptFile);
    };
    let Some(session_id) = obj
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|s| is_valid_claude_session_id(s))
    else {
        return Err(UnavailableReason::InvalidTranscriptFile);
    };
    let cwd = obj
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with('/') && s.len() <= 4096)
        .map(ToOwned::to_owned);
    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    Ok(ClaudeSessionFile {
        pid,
        session_id: session_id.to_owned(),
        cwd,
        version,
    })
}

/// Locates `<claude_home>/projects/<dir>/<session_id>.jsonl` without ever guessing by time or dir.
pub(crate) fn find_claude_transcript(claude_home: &Path, session_id: &str) -> Option<PathBuf> {
    let projects_dir = claude_home.join("projects");
    let entries = fs::read_dir(&projects_dir).ok()?;
    for entry in entries.flatten() {
        let candidate = entry.path().join(format!("{session_id}.jsonl"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Exact mapping only (ADR-0012): `pid -> sessions/<pid>.json -> projects/*/<sessionId>.jsonl`.
pub(crate) fn resolve_claude_conversation(
    claude_home: &Path,
    pid: Option<u32>,
) -> Result<ClaudeConversation, UnavailableReason> {
    let session = read_claude_session_file(claude_home, pid)?;
    if let Some(ref version) = session.version
        && !supported_claude_version(version)
    {
        return Err(UnavailableReason::UnsupportedAgentVersion);
    }
    let Some(transcript_path) = find_claude_transcript(claude_home, &session.session_id) else {
        return Err(UnavailableReason::TranscriptNotFound);
    };
    Ok(ClaudeConversation {
        pid: session.pid,
        session_id: session.session_id,
        transcript_path,
    })
}

/// How much of a transcript is read to find its first prompt.
const FIRST_PROMPT_MAX_BYTES: u64 = 4 * 1024 * 1024;
const FIRST_PROMPT_MAX_CHARS: usize = 80;

/// The first line the user wrote in the session that `pid` runs, short enough for a name.
pub fn claude_first_prompt(claude_home: &Path, pid: Option<u32>) -> Option<String> {
    let session = resolve_claude_conversation(claude_home, pid).ok()?;
    let transcript = fs::File::open(session.transcript_path).ok()?;
    BufReader::new(transcript.take(FIRST_PROMPT_MAX_BYTES))
        .lines()
        .map_while(Result::ok)
        .find_map(|line| {
            let TranscriptLineResult::Entries { entries, .. } = parse_claude_line(&line, None)
            else {
                return None;
            };
            entries.into_iter().find_map(|entry| match entry.kind {
                Some(conversation_entry::Kind::Message(message))
                    if message.kind == MessageKind::User as i32 =>
                {
                    let first = message
                        .text
                        .lines()
                        .map(str::trim)
                        .find(|l| !l.is_empty())?;
                    Some(truncate_chars(first, FIRST_PROMPT_MAX_CHARS))
                }
                _ => None,
            })
        })
}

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
    "queue-operation",
    "system",
    "file-history-snapshot",
    "file-history-delta",
    "tools-used",
    "summary",
];

const CLAUDE_PLAN_TOOLS: &[&str] = &[
    "TodoWrite",
    "TaskCreate",
    "TaskUpdate",
    "TaskList",
    "TaskGet",
];

const INTERRUPTED_PREFIXES: &[&str] = &[
    "[Request interrupted by user",
    "The user doesn't want to proceed with this tool use",
];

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
        tone: tone as i32,
        mid_turn: None,
        tool_use_id,
        result,
        tool_count,
        has_duration_ms: duration_ms.is_some(),
        duration_ms: duration_ms.unwrap_or(0),
        at: None,
    })
}

fn parse_injected_user_text(
    id: String,
    text: &str,
    at: Option<String>,
) -> Option<ConversationEntry> {
    if let Some(mut notice) = parse_task_notice(text) {
        notice.id = id;
        notice.at = at;
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(notice)),
        });
    }
    let trimmed = text.trim();
    if trimmed.starts_with("[Request interrupted by user")
        && trimmed.ends_with(']')
        && !trimmed[1..trimmed.len() - 1].contains(']')
    {
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(NoticeEntry {
                id,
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
        });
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Command(CommandEntry {
                id,
                text: cmd_text,
                at,
            })),
        });
    }
    if trimmed.starts_with("<bash-input>") {
        let input = tag_text(trimmed, "bash-input").unwrap_or_default();
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Command(CommandEntry {
                id,
                text: format!("!{input}"),
                at,
            })),
        });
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::CommandOutput(
                CommandOutputEntry {
                    id,
                    text: output,
                    at,
                },
            )),
        });
    }
    None
}

fn parse_queued_attachment(
    attachment: Option<&Value>,
    uuid: Option<&str>,
    is_sidechain: bool,
    at: Option<String>,
) -> TranscriptLineResult {
    let Some(uuid) = uuid.filter(|s| !s.is_empty()) else {
        return TranscriptLineResult::Ignored;
    };
    if is_sidechain {
        return TranscriptLineResult::Ignored;
    }
    let Some(obj) = attachment.and_then(Value::as_object) else {
        return TranscriptLineResult::Ignored;
    };
    if obj.get("type").and_then(Value::as_str) != Some("queued_command") {
        return TranscriptLineResult::Ignored;
    }
    let Some(prompt_val) = obj.get("prompt") else {
        return TranscriptLineResult::Ignored;
    };
    if !matches!(prompt_val, Value::String(_) | Value::Array(_)) {
        return TranscriptLineResult::Ignored;
    }
    let text = text_of_content(Some(prompt_val));
    if let Some(mut notice) = parse_task_notice(&text) {
        uuid.clone_into(&mut notice.id);
        notice.mid_turn = Some(true);
        notice.at = at;
        return TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::Notice(notice)),
            }],
            branch: None,
        };
    }
    let origin_kind = obj
        .get("origin")
        .and_then(Value::as_object)
        .and_then(|o| o.get("kind"))
        .and_then(Value::as_str);
    if origin_kind != Some("human") || text.is_empty() {
        return TranscriptLineResult::Ignored;
    }
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: uuid.to_owned(),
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
    let header = obj
        .get("header")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 256));
    let mut options = Vec::new();
    if let Some(options_arr) = obj.get("options").and_then(Value::as_array) {
        for opt in options_arr.iter().take(16) {
            let opt_obj = opt.as_object()?;
            let label = opt_obj.get("label")?.as_str()?;
            let description = opt_obj
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, 4096));
            options.push(AskOption {
                label: truncate_chars(label, 512),
                description,
                keys: Vec::new(),
            });
        }
    }
    let multiple = obj
        .get("multiSelect")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Some(AskQuestion {
        header,
        question: truncate_chars(question, 4096),
        options,
        multiple,
    })
}

fn parse_ask_input(input: &Map<String, Value>) -> Option<ConversationAsk> {
    let questions_arr = input.get("questions")?.as_array()?;
    let mut shown = Vec::new();
    for raw in questions_arr.iter().take(ASK_MAX_QUESTIONS) {
        let obj = raw.as_object()?;
        // Claude's AskUserQuestion requires an options array on each question.
        obj.get("options").and_then(Value::as_array)?;
        shown.push(parse_ask_question(obj)?);
    }
    let first = shown.first()?.clone();
    if shown.len() == 1 && !first.multiple {
        return Some(ConversationAsk {
            header: first.header,
            question: first.question,
            options: first.options,
            several: false,
            questions: Vec::new(),
            start: Vec::new(),
            next: Vec::new(),
            submit: Vec::new(),
        });
    }
    let submit = if shown.len() == 1 {
        vec!["enter".to_owned()]
    } else {
        vec!["1".to_owned()]
    };
    Some(ConversationAsk {
        header: first.header,
        question: first.question,
        options: first.options,
        several: true,
        questions: shown,
        start: Vec::new(),
        next: vec!["tab".to_owned()],
        submit,
    })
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
) -> Option<ConversationEntry> {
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
            status: status as i32,
        });
    }
    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Plan(PlanEntry {
            id,
            replace: true,
            tasks,
            at,
        })),
    })
}

fn parse_claude_plan_result(
    id: String,
    content: &str,
    tool_use_result: Option<&Value>,
    at: Option<String>,
) -> Option<ConversationEntry> {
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Plan(PlanEntry {
                id,
                replace: false,
                tasks: vec![PlanTask {
                    key: key.to_owned(),
                    text: Some(truncate_chars(subject, PLAN_TASK_MAX_CHARS)),
                    active: None,
                    status: PlanTaskStatus::Pending as i32,
                }],
                at,
            })),
        });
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Plan(PlanEntry {
                id,
                replace: false,
                tasks: vec![PlanTask {
                    key: key.to_owned(),
                    text: None,
                    active: None,
                    status: to as i32,
                }],
                at,
            })),
        });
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
) -> ConversationEntry {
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
    let (input_pairs, has_input) = if tool == ToolKind::Other {
        (input_lines(input), true)
    } else {
        (Vec::new(), false)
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
        parse_ask_input(input)
    } else {
        None
    };

    ConversationEntry {
        kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
            id,
            tool_use_id,
            tool: tool as i32,
            name: truncate_chars(name, 256),
            text,
            scope,
            file,
            input: input_pairs,
            has_input,
            description,
            agent_type,
            ask,
            parent: None,
            at,
            usage: None,
        })),
    }
}

fn build_tool_result_entry(
    id: &str,
    tool_use_id: &str,
    content: &str,
    is_error: bool,
    tool_use_result: Option<&Value>,
    at: Option<&str>,
) -> ConversationEntry {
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

    let make = |text: String, line_count: u32| ToolResultEntry {
        id: id.to_owned(),
        tool_use_id: tool_use_id.to_owned(),
        status: status as i32,
        text,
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
        at: at.map(ToOwned::to_owned),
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
        return ConversationEntry {
            kind: Some(conversation_entry::Kind::ToolResult(entry)),
        };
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
            entry.has_hunks = true;
            entry.added = Some(added);
            entry.removed = Some(removed);
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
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
            entry.background = Some(true);
            entry.task_id = Some(truncate_chars(agent_id, 256));
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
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
            if let Some(dur) = obj.get("totalDurationMs").and_then(Value::as_u64) {
                entry.has_duration_ms = true;
                entry.duration_ms = dur;
            }
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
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
            entry.background = Some(true);
            entry.task_id = Some(task_id.to_owned());
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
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
    ConversationEntry {
        kind: Some(conversation_entry::Kind::ToolResult(entry)),
    }
}

fn to_nested_entry(entry: ConversationEntry, parent: &str) -> Option<ConversationEntry> {
    match entry.kind? {
        conversation_entry::Kind::ToolCall(mut call) => {
            call.usage = None;
            call.parent = Some(parent.to_owned());
            Some(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolCall(call)),
            })
        }
        conversation_entry::Kind::ToolResult(mut res) => {
            res.hunks.clear();
            res.has_hunks = false;
            let non_empty: Vec<&str> = res
                .text
                .split('\n')
                .filter(|l| !l.trim().is_empty())
                .collect();
            let chosen = if res.status == ToolResultStatus::Failed as i32 {
                non_empty.first().copied().unwrap_or("")
            } else {
                non_empty.last().copied().unwrap_or("")
            };
            res.text = truncate_chars(chosen.trim(), NESTED_LINE_MAX_CHARS);
            res.parent = Some(parent.to_owned());
            Some(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(res)),
            })
        }
        _ => None,
    }
}

/// Parses one Claude Code JSONL transcript line.
/// When `parent` is `Some(tool_use_id)`, parses a subagent sidechain transcript line.
pub(crate) fn parse_claude_line(line: &str, parent: Option<&str>) -> TranscriptLineResult {
    let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
        return TranscriptLineResult::Malformed;
    };
    let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
        return TranscriptLineResult::Malformed;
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
            TranscriptLineResult::Ignored
        } else {
            parse_queued_attachment(record.get("attachment"), uuid, is_sidechain, at)
        };
    }
    if IGNORED_CLAUDE_TYPES.contains(&rec_type) {
        return TranscriptLineResult::Ignored;
    }
    if rec_type != "user" && rec_type != "assistant" {
        return TranscriptLineResult::Unknown;
    }
    if (is_sidechain && parent.is_none()) || is_meta {
        return TranscriptLineResult::Ignored;
    }
    let Some(uuid) = uuid else {
        return TranscriptLineResult::Ignored;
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

    let mut entries: Vec<ConversationEntry> = Vec::new();
    let mut text_parts: Vec<&str> = Vec::new();
    let mut text_index = 0usize;

    let flush_text =
        |entries: &mut Vec<ConversationEntry>, text_parts: &mut Vec<&str>, text_index: usize| {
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
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id,
                        kind: text_kind as i32,
                        text: joined,
                        at: at.clone(),
                        usage: None,
                        continues: false,
                        ask: None,
                    })),
                });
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
            entries.push(ConversationEntry {
                kind: Some(conversation_entry::Kind::Thinking(ThinkingEntry {
                    id,
                    text: thinking,
                    at: at.clone(),
                    usage: None,
                    continues: false,
                })),
            });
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

    // Attach output token usage for assistant records carrying `message.id` and `usage.output_tokens`.
    if rec_type == "assistant"
        && let Some(msg) = message
        && let (Some(msg_id), Some(output_tokens)) = (
            msg.get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256),
            msg.get("usage")
                .and_then(Value::as_object)
                .and_then(|u| u.get("output_tokens"))
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok()),
        )
    {
        let usage = ConversationUsage {
            message: msg_id.to_owned(),
            output: output_tokens,
        };
        for entry in &mut entries {
            match entry.kind.as_mut() {
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::Assistant as i32 =>
                {
                    m.usage = Some(usage.clone());
                }
                Some(conversation_entry::Kind::Thinking(t)) => {
                    t.usage = Some(usage.clone());
                }
                Some(conversation_entry::Kind::ToolCall(c)) => {
                    c.usage = Some(usage.clone());
                }
                _ => {}
            }
        }
    }

    let shown: Vec<ConversationEntry> = if let Some(parent_id) = parent {
        entries
            .into_iter()
            .filter_map(|e| to_nested_entry(e, parent_id))
            .collect()
    } else {
        entries
    };

    if shown.is_empty() {
        return TranscriptLineResult::Ignored;
    }

    let branch = if parent.is_none()
        && let Some(p_uuid) = parent_uuid
        && matches!(
            shown.first().and_then(|e| e.kind.as_ref()),
            Some(conversation_entry::Kind::Message(m)) if m.kind == MessageKind::User as i32
        ) {
        Some(p_uuid.to_owned())
    } else {
        None
    };

    TranscriptLineResult::Entries {
        entries: shown,
        branch,
    }
}

/// Extracts Claude Code's next-message suggestion from its terminal screen text (decision 0127).
pub(crate) fn claude_suggestion(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.split('\n').collect();
    let is_rule = |line: &str| {
        let trimmed = line.trim();
        trimmed.chars().count() >= 8 && trimmed.chars().all(|c| c == '─')
    };
    let row = lines
        .iter()
        .rposition(|line| line.trim_start().starts_with('❯'))?;
    let (&above, &prompt, &below) = (
        lines.get(row.checked_sub(1)?)?,
        lines.get(row)?,
        lines.get(row + 1)?,
    );
    if !is_rule(above) || !is_rule(below) {
        return None;
    }
    let after_prompt = prompt.trim_start().strip_prefix('❯')?.trim();
    if after_prompt.is_empty() {
        return None;
    }
    if after_prompt.starts_with("Try \"") && after_prompt.ends_with('"') {
        return None;
    }
    Some(truncate_chars(
        after_prompt,
        CONVERSATIONS_MAX_SUGGESTION_CHARS,
    ))
}

#[derive(Debug, Clone)]
struct SubagentFile {
    tool_use_id: String,
    path: PathBuf,
    finished: bool,
}

fn is_agent_meta_filename(name: &str) -> bool {
    let Some(stem) = name
        .strip_prefix("agent-")
        .and_then(|s| s.strip_suffix(".meta.json"))
    else {
        return false;
    };
    !stem.is_empty()
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn list_subagents(transcript_path: &Path) -> Vec<SubagentFile> {
    let stem = transcript_path
        .to_string_lossy()
        .strip_suffix(".jsonl")
        .map_or_else(|| transcript_path.to_path_buf(), PathBuf::from);
    let dir = stem.join("subagents");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_agent_meta_filename(&name) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(Value::Object(meta)) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(tool_use_id) = meta
            .get("toolUseId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            continue;
        };
        let spawn_depth = meta.get("spawnDepth").and_then(Value::as_i64).unwrap_or(1);
        if spawn_depth > 1 {
            continue;
        }
        let finished = meta
            .get("finished")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let jsonl_name = name.replace(".meta.json", ".jsonl");
        found.push(SubagentFile {
            tool_use_id: tool_use_id.to_owned(),
            path: dir.join(jsonl_name),
            finished,
        });
    }
    found
}

pub(crate) fn now_iso_utc() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    format_unix_ms_iso(i64::try_from(millis).unwrap_or(i64::MAX))
}

pub(crate) fn format_unix_ms_iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let rem_ms = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3600;
    let minute = (sod % 3600) / 60;
    let second = sod % 60;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{rem_ms:03}Z")
}

pub(crate) fn parse_iso_unix_ms(iso: &str) -> Option<i64> {
    // Parse RFC 3339 / ISO 8601 timestamps like `2026-12-15T10:20:30.123Z` or `...+08:00`.
    let bytes = iso.as_bytes();
    if bytes.len() < 20
        || bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || !matches!(bytes.get(10), Some(b'T' | b't'))
    {
        return None;
    }
    let year: i64 = iso.get(0..4)?.parse().ok()?;
    let month: u32 = iso.get(5..7)?.parse().ok()?;
    let day: u32 = iso.get(8..10)?.parse().ok()?;
    let hour: i64 = iso.get(11..13)?.parse().ok()?;
    let minute: i64 = iso.get(14..16)?.parse().ok()?;
    let second: i64 = iso.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let rest = &iso[19..];
    let (frac_ms, tz_part) = if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        let digits = &after_dot[..digits_len];
        let mut ms_str = String::with_capacity(3);
        for ch in digits.chars().take(3) {
            ms_str.push(ch);
        }
        while ms_str.len() < 3 {
            ms_str.push('0');
        }
        let ms: i64 = ms_str.parse().ok()?;
        (ms, &after_dot[digits_len..])
    } else {
        (0, rest)
    };
    let tz_offset_secs: i64 = if tz_part == "Z" || tz_part == "z" {
        0
    } else if tz_part.len() == 6 && (tz_part.starts_with('+') || tz_part.starts_with('-')) {
        let sign = if tz_part.starts_with('+') { 1 } else { -1 };
        let th: i64 = tz_part.get(1..3)?.parse().ok()?;
        let tm: i64 = tz_part.get(4..6)?.parse().ok()?;
        sign * (th * 3600 + tm * 60)
    } else {
        return None;
    };
    // Howard Hinnant days_from_civil.
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let total_secs = days * 86_400 + hour * 3600 + minute * 60 + second - tz_offset_secs;
    Some(total_secs * 1000 + frac_ms)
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

fn parse_mcp_tool_name(tool: &str) -> Option<(&str, &str)> {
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
            PermissionFileChange::Add as i32
        } else {
            PermissionFileChange::Update as i32
        },
        move_to: None,
        lines,
    }
}

/// Converts a Claude Code `PermissionRequest` hook report into a `PermissionEntry` (decision 0141).
pub(crate) fn claude_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<ConversationEntry> {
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
    let options = vec![PermissionOption {
        key: "1".to_owned(),
        text: "Yes".to_owned(),
    }];
    let at = Some(format_unix_ms_iso(at_ms));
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(question, 1024),
                options,
                escape: Some("No".to_owned()),
                command: Some(cut_ellipsis(command, 4096)),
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(&format!("{verb} {display_path}?"), 1024),
                options,
                escape: Some("No".to_owned()),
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

    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
            id: id.clone(),
            tool_use_id: id,
            question: cut_ellipsis(&question, 1024),
            options,
            escape: Some("No".to_owned()),
            command: None,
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

/// Reads a Claude Code `PermissionRequest` report file at `path`, dated by mtime.
pub(crate) fn read_claude_permission(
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
    let entry = claude_permission_entry(&json, session_id, mtime_ms)?;
    Some((entry, mtime_ms))
}

/// Starts tailing a Claude Code conversation, its subagents, its permission hook report,
/// and its session file (for `/clear` switches).
pub(crate) async fn start_claude_feed(
    claude_home: PathBuf,
    conversation: ClaudeConversation,
    permission_path: Option<PathBuf>,
    latest_count: usize,
    poll_ms: Duration,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<OpenFeed> {
    let cancel = CancellationToken::new();
    let tasks = TaskTracker::new();
    let tails: Arc<StdMutex<Vec<ActiveTail>>> = Arc::new(StdMutex::new(Vec::new()));
    let tracked_subagents: Arc<StdMutex<HashSet<String>>> = Arc::new(StdMutex::new(HashSet::new()));

    let (main_initial, unreadable, main_tail) = start_claude_conversation_tail(
        conversation.transcript_path.clone(),
        event_tx.clone(),
        poll_ms,
        cancel.clone(),
        tasks.clone(),
        Arc::clone(&tails),
        Arc::clone(&tracked_subagents),
    )
    .await?;

    if let Ok(mut guard) = tails.lock() {
        guard.push(main_tail);
    }

    let mut opening_entries =
        latest_within_budget(&main_initial, latest_count, FRAME_ENTRIES_BUDGET);
    let from = main_initial.len().saturating_sub(opening_entries.len());

    let mut initial_asked_at: Option<String> = None;
    if let Some(ref perm_path) = permission_path {
        let pp = perm_path.clone();
        let sess = conversation.session_id.clone();
        if let Ok(Some((perm_entry, perm_ms))) =
            tokio::task::spawn_blocking(move || read_claude_permission(&pp, &sess)).await
        {
            let perm_at = entry_at(&perm_entry).map(ToOwned::to_owned);
            initial_asked_at = perm_at;
            let last_ms = main_initial
                .last()
                .and_then(entry_at)
                .and_then(parse_iso_unix_ms);
            let answered = last_ms.is_some_and(|last| last > perm_ms);
            if !answered {
                opening_entries.push(perm_entry);
            }
        }
    }

    let shared_session = Arc::new(StdMutex::new(conversation.session_id.clone()));

    if !unreadable {
        if let Some(perm_path) = permission_path {
            let perm_session = Arc::clone(&shared_session);
            let perm_tx = event_tx.clone();
            let perm_cancel = cancel.clone();
            let mut asked_at = initial_asked_at;
            tasks.spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(1));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                ticker.tick().await;
                loop {
                    tokio::select! {
                        () = perm_cancel.cancelled() => break,
                        _ = ticker.tick() => {
                            let cur = perm_session.lock().ok().map(|g| g.clone()).unwrap_or_default();
                            let pp = perm_path.clone();
                            if let Ok(Some((perm, _))) = tokio::task::spawn_blocking(move || {
                                read_claude_permission(&pp, &cur)
                            })
                            .await
                            {
                                let perm_at = entry_at(&perm).map(ToOwned::to_owned);
                                if perm_at != asked_at {
                                    asked_at = perm_at;
                                    let _ = perm_tx.send(FeedEvent::Entries(vec![perm]));
                                }
                            }
                        }
                    }
                }
            });
        }

        let watch_home = claude_home;
        let watch_pid = conversation.pid;
        let initial_session_id = conversation.session_id.clone();
        let watch_session = Arc::clone(&shared_session);
        let watch_tx = event_tx;
        let watch_cancel = cancel.clone();
        let watch_tails = Arc::clone(&tails);
        let watch_subs = Arc::clone(&tracked_subagents);
        let watch_tasks = tasks.clone();
        tasks.spawn(async move {
            let mut current_session = initial_session_id;
            let mut switches = 0u64;
            let mut ticker = tokio::time::interval(poll_ms.max(Duration::from_millis(250)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    () = watch_cancel.cancelled() => break,
                    _ = ticker.tick() => {
                        let home_clone = watch_home.clone();
                        let session = tokio::task::spawn_blocking(move || {
                            read_claude_session_file(&home_clone, Some(watch_pid))
                        })
                        .await;
                        let Ok(Ok(found)) = session else {
                            continue;
                        };
                        if found.session_id == current_session {
                            continue;
                        }
                        current_session = found.session_id.clone();
                        if let Ok(mut guard) = watch_session.lock() {
                            (*guard).clone_from(&current_session);
                        }
                        if let Ok(mut guard) = watch_tails.lock() {
                            for tail in guard.iter_mut() {
                                tail.stop();
                            }
                            guard.clear();
                        }
                        if let Ok(mut guard) = watch_subs.lock() {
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

                        // Wait until the new session's transcript file appears on disk.
                        let target_session = current_session.clone();
                        loop {
                            let home_c = watch_home.clone();
                            let sess_c = target_session.clone();
                            let found_path = tokio::task::spawn_blocking(move || {
                                find_claude_transcript(&home_c, &sess_c)
                            })
                            .await
                            .ok()
                            .flatten();
                            if watch_cancel.is_cancelled() {
                                return;
                            }
                            if let Some(next_path) = found_path {
                                if let Ok((next_initial, next_unreadable, next_tail)) =
                                    start_claude_conversation_tail(
                                        next_path,
                                        watch_tx.clone(),
                                        poll_ms,
                                        watch_cancel.clone(),
                                        watch_tasks.clone(),
                                        Arc::clone(&watch_tails),
                                        Arc::clone(&watch_subs),
                                    )
                                    .await
                                {
                                    if let Ok(mut guard) = watch_tails.lock() {
                                        guard.push(next_tail);
                                    }
                                    if next_unreadable {
                                        let _ = watch_tx.send(FeedEvent::Unreadable);
                                        return;
                                    }
                                    if !next_initial.is_empty() {
                                        let slice = latest_within_budget(
                                            &next_initial,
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
                            // Check if session switched again while waiting.
                            let home_recheck = watch_home.clone();
                            if let Ok(Ok(again)) = tokio::task::spawn_blocking(move || {
                                read_claude_session_file(&home_recheck, Some(watch_pid))
                            })
                            .await
                                && again.session_id != target_session
                            {
                                break;
                            }
                            tokio::select! {
                                () = watch_cancel.cancelled() => return,
                                () = tokio::time::sleep(poll_ms) => {}
                            }
                        }
                    }
                }
            }
        });
    }

    Ok(OpenFeed {
        conversation_id: conversation.session_id,
        initial_entries: opening_entries,
        initial_more: from > 0,
        initial_config: Vec::new(),
        unreadable,
        history: main_initial,
        from,
        cancel,
        tasks,
        tails,
    })
}

async fn start_claude_conversation_tail(
    transcript_path: PathBuf,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
    poll_ms: Duration,
    cancel: CancellationToken,
    tasks: TaskTracker,
    tails: Arc<StdMutex<Vec<ActiveTail>>>,
    tracked_subagents: Arc<StdMutex<HashSet<String>>>,
) -> std::io::Result<(Vec<ConversationEntry>, bool, ActiveTail)> {
    let tx_entries = event_tx.clone();
    let tx_unreadable = event_tx.clone();
    let sub_path = transcript_path.clone();
    let sub_tails = Arc::clone(&tails);
    let sub_tracked = Arc::clone(&tracked_subagents);
    let sub_cancel = cancel.clone();
    let sub_tasks = tasks.clone();

    let (main_initial, main_unreadable, main_tail) = ActiveTail::start(
        transcript_path.clone(),
        Box::new(|line| parse_claude_line(line, None)),
        Box::new(move |entries| {
            let new_agents: Vec<String> = entries
                .iter()
                .filter_map(|e| match e.kind.as_ref() {
                    Some(conversation_entry::Kind::ToolCall(c))
                        if c.tool == ToolKind::Agent as i32 && c.parent.is_none() =>
                    {
                        Some(c.tool_use_id.clone())
                    }
                    _ => None,
                })
                .collect();
            let _ = tx_entries.send(FeedEvent::Entries(entries));
            for tool_use_id in new_agents {
                let p = sub_path.clone();
                let t = Arc::clone(&sub_tails);
                let tr = Arc::clone(&sub_tracked);
                let tx = tx_entries.clone();
                let st = sub_cancel.clone();
                sub_tasks.spawn(async move {
                    let deadline = Instant::now() + FIND_SUBAGENT_TIMEOUT;
                    while Instant::now() < deadline && !st.is_cancelled() {
                        if tr.lock().is_ok_and(|g| g.contains(&tool_use_id)) {
                            return;
                        }
                        let pc = p.clone();
                        let found = tokio::task::spawn_blocking(move || list_subagents(&pc))
                            .await
                            .ok()
                            .and_then(|list| {
                                list.into_iter().find(|s| s.tool_use_id == tool_use_id)
                            });
                        if let Some(sub) = found {
                            let inserted = tr
                                .lock()
                                .is_ok_and(|mut g| g.insert(sub.tool_use_id.clone()));
                            if !inserted {
                                return;
                            }
                            let parent_id = sub.tool_use_id.clone();
                            let tx_sub = tx.clone();
                            if let Ok((sub_init, _, mut sub_tail)) = ActiveTail::start(
                                sub.path,
                                Box::new(move |line| parse_claude_line(line, Some(&parent_id))),
                                Box::new(move |ev| {
                                    let _ = tx_sub.send(FeedEvent::Entries(ev));
                                }),
                                Box::new(|| {}),
                            )
                            .await
                            {
                                if !sub_init.is_empty() {
                                    let _ = tx.send(FeedEvent::Entries(sub_init));
                                }
                                if sub.finished || st.is_cancelled() {
                                    sub_tail.stop();
                                } else if let Ok(mut g) = t.lock() {
                                    g.push(sub_tail);
                                }
                            }
                            return;
                        }
                        tokio::select! {
                            () = st.cancelled() => return,
                            () = tokio::time::sleep(poll_ms) => {}
                        }
                    }
                });
            }
        }),
        Box::new(move || {
            let _ = tx_unreadable.send(FeedEvent::Unreadable);
        }),
    )
    .await?;

    // Collect existing subagent transcripts and nest them right after their Agent call.
    let tp_clone = transcript_path.clone();
    let subagents = tokio::task::spawn_blocking(move || list_subagents(&tp_clone))
        .await
        .unwrap_or_default();
    let mut nested_map: HashMap<String, Vec<ConversationEntry>> = HashMap::new();
    for sub in subagents {
        let already = tracked_subagents
            .lock()
            .map_or(true, |mut g| !g.insert(sub.tool_use_id.clone()));
        if already {
            continue;
        }
        let parent_id = sub.tool_use_id.clone();
        let tx_sub = event_tx.clone();
        if let Ok((sub_init, _, mut sub_tail)) = ActiveTail::start(
            sub.path,
            Box::new(move |line| parse_claude_line(line, Some(&parent_id))),
            Box::new(move |ev| {
                let _ = tx_sub.send(FeedEvent::Entries(ev));
            }),
            Box::new(|| {}),
        )
        .await
        {
            nested_map.insert(sub.tool_use_id.clone(), sub_init);
            if sub.finished || cancel.is_cancelled() {
                sub_tail.stop();
            } else if let Ok(mut g) = tails.lock() {
                g.push(sub_tail);
            }
        }
    }

    let mut combined = Vec::with_capacity(main_initial.len());
    for entry in main_initial {
        let agent_call_id = match entry.kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(c)) if c.tool == ToolKind::Agent as i32 => {
                Some(c.tool_use_id.clone())
            }
            _ => None,
        };
        combined.push(entry);
        if let Some(call_id) = agent_call_id
            && let Some(sub_entries) = nested_map.remove(&call_id)
        {
            combined.extend(sub_entries);
        }
    }

    Ok((combined, main_unreadable, main_tail))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::TranscriptReader;

    #[test]
    fn a_session_is_named_after_the_first_thing_the_user_wrote() {
        let home = std::env::temp_dir().join(format!("sigo-first-prompt-{}", std::process::id()));
        let session_id = "f0fe98ac-0000-4000-8000-000000000001";
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(home.join("projects/-repo")).unwrap();
        fs::write(
            home.join("sessions/42.json"),
            format!(r#"{{"sessionId":"{session_id}","cwd":"/repo","version":"2.1.358"}}"#),
        )
        .unwrap();
        let user = |id: &str, content: &str| {
            format!(
                r#"{{"type":"user","uuid":"{id}","message":{{"role":"user","content":{content}}}}}"#
            )
        };
        let transcript = home.join(format!("projects/-repo/{session_id}.jsonl"));
        let command = user("u1", r#""<command-name>/clear</command-name>""#);
        fs::write(&transcript, &command).unwrap();
        assert_eq!(claude_first_prompt(&home, Some(42)), None);

        let long = "x".repeat(200);
        let lines = [
            command,
            r#"{"type":"mode","mode":"default"}"#.to_owned(),
            user("u2", &format!(r#""\n  What changed? \nMore: {long}""#)),
            user("u3", r#""And then?""#),
        ];
        fs::write(&transcript, lines.join("\n")).unwrap();
        assert_eq!(
            claude_first_prompt(&home, Some(42)).as_deref(),
            Some("What changed?")
        );
        assert_eq!(claude_first_prompt(&home, Some(43)), None);

        fs::write(&transcript, user("u4", &format!(r#""{long}""#))).unwrap();
        assert_eq!(
            claude_first_prompt(&home, Some(42)).map(|p| p.len()),
            Some(80)
        );
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn iso_timestamps_round_trip_on_both_sides_of_the_epoch() {
        for (ms, iso) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_798_761_599_999, "2026-12-31T23:59:59.999Z"),
        ] {
            assert_eq!(format_unix_ms_iso(ms), iso);
            assert_eq!(parse_iso_unix_ms(iso), Some(ms));
        }
        assert_eq!(
            parse_iso_unix_ms("2000-02-29T08:00:00+08:00"),
            Some(951_782_400_000)
        );
    }

    #[test]
    fn parses_real_shape_claude_fixture_with_exact_entry_counts() {
        let fixture_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../contexts/conversations/test/fixtures/claude-real-shape.jsonl");
        let mut reader =
            TranscriptReader::new(fixture_path, Box::new(|line| parse_claude_line(line, None)));
        let delta = reader.read_delta().unwrap();
        assert!(!reader.is_unreadable());
        assert_eq!(delta.entries.len(), 81);

        let mut user = 0;
        let mut assistant = 0;
        let mut thinking = 0;
        let mut tool_call = 0;
        let mut tool_result = 0;
        for entry in &delta.entries {
            match entry.kind.as_ref() {
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::User as i32 =>
                {
                    user += 1;
                }
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::Assistant as i32 =>
                {
                    assistant += 1;
                }
                Some(conversation_entry::Kind::Thinking(_)) => thinking += 1,
                Some(conversation_entry::Kind::ToolCall(_)) => tool_call += 1,
                Some(conversation_entry::Kind::ToolResult(_)) => tool_result += 1,
                _ => {}
            }
        }
        assert_eq!(
            [user, assistant, thinking, tool_call, tool_result],
            [1, 4, 20, 28, 28]
        );
    }

    #[test]
    fn parses_claude_suggestion_between_box_rules() {
        let rule = "─".repeat(40);
        let screen = format!("hello\n{rule}\n❯\u{00a0}run the tests\n{rule}\n");
        assert_eq!(claude_suggestion(&screen).as_deref(), Some("run the tests"));

        let example = format!("{rule}\n❯ Try \"fix lint errors\"\n{rule}\n");
        assert_eq!(claude_suggestion(&example), None);
    }

    #[test]
    fn parses_claude_interrupted_stop_and_injected_commands() {
        let stop_line = r#"{"type":"user","uuid":"stop1","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#;
        let TranscriptLineResult::Entries { entries, .. } = parse_claude_line(stop_line, None)
        else {
            panic!("expected notice");
        };
        assert_eq!(entries.len(), 1);
        match entries[0].kind.as_ref() {
            Some(conversation_entry::Kind::Notice(n)) => {
                assert_eq!(n.text, "Stopped");
                assert_eq!(n.tone, NoticeTone::Stopped as i32);
            }
            other => panic!("expected Stopped notice, got {other:?}"),
        }
    }

    #[test]
    fn rejects_out_of_range_claude_version() {
        assert!(supported_claude_version("2.1.341"));
        assert!(!supported_claude_version("2.0.9"));
        assert!(!supported_claude_version("3.0.0"));
    }

    #[test]
    fn parses_multi_question_ask_user_question_with_navigation_keys() {
        let input = serde_json::json!({
            "questions": [
                {
                    "header": "Database",
                    "question": "Which DB?",
                    "multiSelect": true,
                    "options": [
                        { "label": "SQLite", "description": "Embedded" },
                        { "label": "Postgres" }
                    ]
                },
                {
                    "header": "Region",
                    "question": "Where?",
                    "options": [{ "label": "us-east" }]
                }
            ]
        });
        let ask = parse_ask_input(input.as_object().unwrap()).unwrap();
        assert_eq!(ask.header.as_deref(), Some("Database"));
        assert_eq!(ask.questions.len(), 2);
        assert!(ask.questions[0].multiple);
        assert_eq!(ask.questions[0].options.len(), 2);
        assert_eq!(ask.questions[0].options[0].label, "SQLite");
        assert_eq!(
            ask.questions[0].options[0].description.as_deref(),
            Some("Embedded")
        );
        assert_eq!(ask.next, vec!["tab"]);
        assert_eq!(ask.submit, vec!["1"]);
    }

    #[test]
    fn parses_claude_permission_entries_for_bash_edit_write_mcp_webfetch_and_ignores_exit_plan() {
        let bash = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s1",
            "tool_name": "Bash",
            "tool_input": { "command": "rm -rf /tmp/x", "description": "Remove temp" }
        });
        let entry = claude_permission_entry(&bash, "s1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Remove temp");
                assert_eq!(p.command.as_deref(), Some("rm -rf /tmp/x"));
                assert_eq!(p.options.len(), 1);
                assert_eq!(p.escape.as_deref(), Some("No"));
                assert!(!p.has_files);
            }
            other => panic!("expected Permission, got {other:?}"),
        }

        let edit = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s1",
            "cwd": "/repo",
            "tool_name": "Edit",
            "tool_input": {
                "file_path": "/repo/src/app.rs",
                "old_string": "let a = 1;",
                "new_string": "let a = 2;\nlet b = 3;"
            }
        });
        let entry = claude_permission_entry(&edit, "s1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Make this edit to src/app.rs?");
                assert!(p.has_files);
                assert_eq!(p.files.len(), 1);
                assert_eq!(p.files[0].path, "src/app.rs");
                assert_eq!(p.files[0].change, PermissionFileChange::Update as i32);
                assert!(p.files[0].lines.iter().any(|l| l == "-let a = 1;"));
                assert!(p.files[0].lines.iter().any(|l| l == "+let a = 2;"));
            }
            other => panic!("expected Permission, got {other:?}"),
        }

        let mcp = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s1",
            "tool_name": "mcp__linear__create_issue",
            "tool_input": { "title": "Fix bug" }
        });
        let entry = claude_permission_entry(&mcp, "s1", 1_700_000_000_000).unwrap();
        match entry.kind {
            Some(conversation_entry::Kind::Permission(p)) => {
                assert_eq!(p.question, "Allow linear to run create_issue?");
            }
            other => panic!("expected Permission, got {other:?}"),
        }

        let exit_plan = serde_json::json!({
            "hook_event_name": "PermissionRequest",
            "session_id": "s1",
            "tool_name": "ExitPlanMode",
            "tool_input": {}
        });
        assert!(claude_permission_entry(&exit_plan, "s1", 1_700_000_000_000).is_none());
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

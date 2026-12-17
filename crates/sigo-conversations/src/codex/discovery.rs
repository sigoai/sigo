use super::*;

pub(crate) const MAX_BASE_DEPTH: usize = 8;
pub(crate) const DECLINE_TEXT: &str = "No, and tell Codex what to do differently";
pub(crate) const NETWORK_PREFIX: &str = "network-access ";

pub(crate) const IGNORED_CODEX_RECORDS: &[&str] = &[
    "session_meta",
    "turn_context",
    "compacted",
    "token_usage_record",
    "world_state",
    "inter_agent_communication_metadata",
];

pub(crate) const IGNORED_CODEX_ITEMS: &[&str] =
    &["ImageView", "SubAgentActivity", "CollabAgentToolCall"];

pub fn supported_codex_version(version: &str) -> bool {
    version_within(version, [0, 174, 0], [1, 0, 0])
}

/// Validates that a launch token is a lowercase canonical UUID (prevents path traversal).
pub(crate) fn is_valid_codex_token(token: &str) -> bool {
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
    let _validated_id = id.to_owned();
    Some(CodexSessionMeta { cwd, version, base })
}

pub(crate) fn read_first_line(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let _ = reader.read_line(&mut line).ok()?;
    Some(line.trim_end_matches(['\r', '\n']).to_owned())
}

pub fn resolve_codex_conversation(report_path: &Path) -> Result<CodexReport, UnavailableReason> {
    let Some(report) = read_codex_report(report_path) else {
        return Err(UnavailableReason::NoConversationForPid);
    };
    let Some(head) = read_first_line(&report.transcript_path) else {
        return Err(UnavailableReason::TranscriptNotFound);
    };
    let Some(meta) = codex_session_meta(&head) else {
        return Err(UnavailableReason::UnreadableTranscript);
    };
    if let Some(ref version) = meta.version
        && !supported_codex_version(version)
    {
        return Err(UnavailableReason::UnsupportedAgentVersion);
    }
    Ok(report)
}

pub(crate) fn find_file_with_suffix_recursive(dir: &Path, suffix: &str) -> Option<PathBuf> {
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

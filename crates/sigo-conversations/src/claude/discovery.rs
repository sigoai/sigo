use super::*;

pub fn version_within(version: &str, from: [u32; 3], below: [u32; 3]) -> bool {
    let mut parts = version.split('.');
    let Some(major) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(minor) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(patch_raw) = parts.next() else {
        return false;
    };
    let patch_digits: String = patch_raw
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    let Ok(patch) = patch_digits.parse::<u32>() else {
        return false;
    };
    let parsed = [major, minor, patch];
    parsed >= from && parsed < below
}

pub fn supported_claude_version(version: &str) -> bool {
    version_within(version, [2, 1, 0], [3, 0, 0])
}

#[derive(Debug, Clone)]
pub struct ClaudeSessionFile {
    pub pid: u32,
    pub session_id: String,
    pub cwd: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ClaudeConversation {
    pub pid: u32,
    pub session_id: String,
    pub transcript_path: PathBuf,
}

pub(crate) fn is_valid_claude_session_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// Reads `<claude_home>/sessions/<pid>.json` strictly without guessing.
pub fn read_claude_session_file(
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
pub fn find_claude_transcript(claude_home: &Path, session_id: &str) -> Option<PathBuf> {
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
pub fn resolve_claude_conversation(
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

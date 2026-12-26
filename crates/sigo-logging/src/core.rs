//! Redaction of connection diagnostics before they enter the core log.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};

pub const MAX_LOG_ENTRIES: usize = 200;
const MAX_LOG_SOCKET_LEN: usize = 256;
const MAX_LOG_DETAIL_LEN: usize = 512;

fn is_sensitive_token(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    lower.contains("bearer")
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("cookie")
        || lower.contains("authorization")
        || lower.contains("private_key")
        || lower.contains("private-key")
        || lower.contains("privatekey")
}

fn has_control_char(raw: &str) -> bool {
    raw.bytes().any(|b| b <= 0x1f || b == 0x7f)
}

fn sanitize_core_code(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        || is_sensitive_token(trimmed)
    {
        return "unknown_error".to_owned();
    }
    trimmed.to_owned()
}

fn sanitize_socket(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let cleaned = trimmed
        .split(['?', '#', ' ', '\t', '\r', '\n'])
        .next()
        .unwrap_or("");
    if cleaned.is_empty() || is_sensitive_token(cleaned) || has_control_char(cleaned) {
        return "<redacted>".to_owned();
    }
    if cleaned.len() > MAX_LOG_SOCKET_LEN {
        cleaned.chars().take(MAX_LOG_SOCKET_LEN).collect()
    } else {
        cleaned.to_owned()
    }
}

fn format_core_detail(sockets: &[String]) -> String {
    let safe: Vec<String> = sockets
        .iter()
        .map(|s| sanitize_socket(s))
        .filter(|s| !s.is_empty())
        .collect();
    if safe.is_empty() {
        return String::new();
    }
    let joined = safe.join(", ");
    if joined.len() > MAX_LOG_DETAIL_LEN {
        joined.chars().take(MAX_LOG_DETAIL_LEN).collect()
    } else {
        joined
    }
}

/// One sanitized connection event, suitable for operator diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreLogEntry {
    pub at_ms: i64,
    pub kind: String,
    pub detail: String,
    pub scope: Option<String>,
    pub stage: Option<String>,
    pub code: Option<String>,
    pub duration_ms: Option<u32>,
    pub attempt: Option<u32>,
    pub generation: Option<u32>,
    pub outcome: Option<String>,
}

/// Input for recording a structured core connection log entry.
#[derive(Debug, Clone)]
pub struct CoreLogRecord {
    pub kind: &'static str,
    pub scope: &'static str,
    pub stage: &'static str,
    pub code: String,
    pub outcome: &'static str,
    pub sockets: Vec<String>,
    pub duration_ms: Option<u32>,
    pub attempt: Option<u32>,
    pub generation: Option<u32>,
}

struct CoreLogInner {
    entries: VecDeque<CoreLogEntry>,
    had_failure: bool,
}

/// Bounded in-memory ring buffer of structured core connection log entries (max 200 entries).
#[derive(Clone)]
pub struct CoreLog {
    inner: Arc<Mutex<CoreLogInner>>,
}

impl Default for CoreLog {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreLog {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(CoreLogInner {
                entries: VecDeque::with_capacity(64),
                had_failure: false,
            })),
        }
    }

    pub fn record(&self, input: &CoreLogRecord) {
        let code = sanitize_core_code(&input.code);
        let detail = format_core_detail(&input.sockets);
        let mut guard = self.inner.lock_unpoisoned();

        if input.kind == "unreachable" || input.kind == "reconnecting" {
            guard.had_failure = true;
        } else if input.kind == "connected" {
            guard.had_failure = false;
        }

        if let Some(last) = guard.entries.back()
            && last.kind == input.kind
            && last.scope.as_deref() == Some(input.scope)
            && last.stage.as_deref() == Some(input.stage)
            && last.code.as_deref() == Some(code.as_str())
            && last.outcome.as_deref() == Some(input.outcome)
            && last.attempt == input.attempt
            && last.detail == detail
        {
            return;
        }

        let entry = CoreLogEntry {
            at_ms: SystemClock.now().0,
            kind: input.kind.to_owned(),
            detail,
            scope: Some(input.scope.to_owned()),
            stage: Some(input.stage.to_owned()),
            code: Some(code),
            duration_ms: input.duration_ms,
            attempt: input.attempt,
            generation: input.generation,
            outcome: Some(input.outcome.to_owned()),
        };

        guard.entries.push_back(entry);
        while guard.entries.len() > MAX_LOG_ENTRIES {
            guard.entries.pop_front();
        }
    }

    pub fn record_connected(&self, sockets: &[PathBuf]) {
        let mut guard = self.inner.lock_unpoisoned();
        if guard
            .entries
            .back()
            .is_some_and(|last| last.kind == "connected")
        {
            return;
        }
        let outcome = if guard.had_failure { "recovered" } else { "ok" };
        guard.had_failure = false;
        let detail = format_core_detail(
            &sockets
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
        );
        let entry = CoreLogEntry {
            at_ms: SystemClock.now().0,
            kind: "connected".to_owned(),
            detail,
            scope: Some("local_core".to_owned()),
            stage: Some("rpc".to_owned()),
            code: Some("ok".to_owned()),
            duration_ms: None,
            attempt: None,
            generation: None,
            outcome: Some(outcome.to_owned()),
        };
        guard.entries.push_back(entry);
        while guard.entries.len() > MAX_LOG_ENTRIES {
            guard.entries.pop_front();
        }
    }

    pub fn record_unreachable(
        &self,
        sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        duration_ms: Option<u32>,
    ) {
        let socket_strings: Vec<String> = sockets
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let (resolved_stage, resolved_code) = if socket_strings.is_empty() {
            ("connect", "no_socket".to_owned())
        } else {
            (stage, code.to_owned())
        };
        let outcome = if resolved_stage == "identity" {
            "identity_changed"
        } else {
            "failed"
        };
        self.record(&CoreLogRecord {
            kind: "unreachable",
            scope: "local_core",
            stage: resolved_stage,
            code: resolved_code,
            outcome,
            sockets: socket_strings,
            duration_ms,
            attempt: None,
            generation: None,
        });
    }

    pub fn record_selected(&self, socket: &str) {
        self.record(&CoreLogRecord {
            kind: "selected",
            scope: "local_core",
            stage: "select",
            code: "selected".to_owned(),
            outcome: "selected",
            sockets: vec![socket.to_owned()],
            duration_ms: None,
            attempt: None,
            generation: None,
        });
    }

    pub fn entries(&self) -> Vec<CoreLogEntry> {
        let guard = self.inner.lock_unpoisoned();
        guard.entries.iter().cloned().collect()
    }
}

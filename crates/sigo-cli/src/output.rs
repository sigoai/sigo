//! CLI output contract: command results, progress and failures go through [`OutputWriter`]; the free
//! functions below are the only places outside it that write to the process streams (ADR-0097
//! section 5).
#![expect(
    clippy::print_stderr,
    reason = "the sigo CLI writes interactive prompts and pre-dispatch errors to stderr"
)]

use std::fmt::Display;
use std::io::Write;

use serde::Serialize;
use sigo_types::id::{ApprovalRequestId, WorkspaceMutationId};

use crate::codes::{ErrorCode, ExitCode};

pub const SCHEMA_VERSION: u32 = 1;

/// The CLI reports approval requests and unconfirmed Workspace mutations in the same field.
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum RequestId {
    Approval(ApprovalRequestId),
    Mutation(WorkspaceMutationId),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliError {
    pub code: ErrorCode,
    pub message: String,
    pub next: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<RequestId>,
    /// Workspace sync contract version the Service requires, with `sync_contract_mismatch`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_version: Option<u32>,
}

impl CliError {
    pub fn new(code: ErrorCode, message: impl Into<String>, next: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            next: next.into(),
            request_id: None,
            required_version: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Envelope<'a, T: Serialize> {
    schema_version: u32,
    #[serde(flatten)]
    body: &'a T,
}

#[derive(Serialize)]
struct ErrorRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    error: &'a CliError,
}

pub struct OutputWriter<'a> {
    json: bool,
    stderr_is_tty: bool,
    no_color: bool,
    stdout: &'a mut dyn Write,
    stderr: &'a mut dyn Write,
}

impl<'a> OutputWriter<'a> {
    pub fn new(
        json: bool,
        stderr_is_tty: bool,
        no_color: bool,
        stdout: &'a mut dyn Write,
        stderr: &'a mut dyn Write,
    ) -> Self {
        Self {
            json,
            stderr_is_tty,
            no_color,
            stdout,
            stderr,
        }
    }

    pub fn is_json(&self) -> bool {
        self.json
    }

    pub fn no_color(&self) -> bool {
        self.no_color
    }

    pub fn stderr_is_tty(&self) -> bool {
        self.stderr_is_tty
    }

    pub fn record<T: Serialize>(&mut self, body: &T) {
        let envelope = Envelope {
            schema_version: SCHEMA_VERSION,
            body,
        };
        if let Ok(line) = serde_json::to_string(&envelope) {
            let _ = writeln!(self.stdout, "{line}");
            let _ = self.stdout.flush();
        }
    }

    pub fn write_raw_stdout(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.stdout.write_all(bytes)?;
        self.stdout.flush()
    }

    pub fn write_raw_stderr(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.stderr.write_all(bytes)?;
        self.stderr.flush()
    }

    pub fn result<T: Serialize>(&mut self, body: &T, text: &str) {
        if self.json {
            self.record(body);
        } else if !text.is_empty() {
            let _ = writeln!(self.stdout, "{}", text.trim_end_matches('\n'));
        }
    }

    pub fn exact<T: Serialize>(&mut self, body: &T, text: &str) {
        if self.json {
            self.record(body);
        } else if !text.is_empty() {
            let _ = write!(self.stdout, "{text}");
        }
    }

    pub fn progress(&mut self, message: &str) {
        if !message.is_empty() {
            let _ = writeln!(self.stderr, "{}", message.trim_end_matches('\n'));
            let _ = self.stderr.flush();
        }
    }

    pub(crate) fn finish(&mut self, result: Result<(), CliError>) -> ExitCode {
        match result {
            Ok(()) => ExitCode::Success,
            Err(err) => self.failure(&err),
        }
    }

    pub fn failure(&mut self, error: &CliError) -> ExitCode {
        if self.json {
            self.record(&ErrorRecord {
                record_type: "error",
                error,
            });
        } else if self.stderr_is_tty && !self.no_color {
            let _ = writeln!(
                self.stderr,
                "\x1b[31m{}\x1b[0m\nNext: {}",
                error.message, error.next
            );
        } else {
            let _ = writeln!(self.stderr, "{}\nNext: {}", error.message, error.next);
        }
        error.code.exit_code()
    }
}

/// Writes an interactive prompt to stderr without a trailing newline.
pub(crate) fn prompt(text: impl Display) {
    eprint!("{text}");
}

/// Writes one error line to stderr for hidden internal commands that run before an
/// [`OutputWriter`] exists.
pub(crate) fn error_line(text: impl Display) {
    eprintln!("{text}");
}

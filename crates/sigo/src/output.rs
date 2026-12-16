use std::io::Write;

use serde::Serialize;

use crate::codes::{ErrorCode, ExitCode};

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliError {
    pub code: ErrorCode,
    pub message: String,
    pub next: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

impl CliError {
    pub fn new(code: ErrorCode, message: impl Into<String>, next: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            next: next.into(),
            request_id: None,
        }
    }

    pub fn operation_approval_error(code: &str, request_id: Option<String>) -> Option<Self> {
        match code {
            "approval_required" => {
                let mut err = Self::new(
                    ErrorCode::ApprovalRequired,
                    "The operation requires approval in Inbox.",
                    "Open Inbox to review the Request.",
                );
                err.request_id = request_id;
                Some(err)
            }
            "caller_identity_unavailable" => Some(Self::new(
                ErrorCode::Failed,
                "The Computer service could not verify the calling process.",
                "Check the local core and try again from an ordinary shell.",
            )),
            "approval_unavailable" => Some(Self::new(
                ErrorCode::Failed,
                "The Computer service could not create an approval Request.",
                "Resolve pending Requests in Inbox and try again.",
            )),
            "remote_write_disabled" => Some(Self::new(
                ErrorCode::RemoteWriteDisabled,
                "Cross-Computer writes are disabled by a Computer service.",
                "Run sigo update on the selected Computer.",
            )),
            _ => None,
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

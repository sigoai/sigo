use serde::Serialize;

/// Canonical CLI exit codes defined in ADR-0063.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum ExitCode {
    Success = 0,
    Failed = 1,
    Usage = 2,
    SignInRequired = 3,
    AccountMismatch = 4,
    ComputerOffline = 5,
    ApprovalRequired = 6,
    RemoteWriteDisabled = 7,
    DocumentConflict = 8,
    WaitTimeout = 9,
    CloudWakeFailed = 10,
}

impl ExitCode {
    pub const fn as_i32(self) -> i32 {
        self as i32
    }
}

/// Stable machine-readable error codes emitted in `--json` error envelopes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Failed,
    Usage,
    SignInRequired,
    AccountMismatch,
    ComputerOffline,
    ApprovalRequired,
    RemoteWriteDisabled,
    DocumentConflict,
    WaitTimeout,
    CloudWakeFailed,
}

impl ErrorCode {
    pub const fn exit_code(self) -> ExitCode {
        match self {
            Self::Failed => ExitCode::Failed,
            Self::Usage => ExitCode::Usage,
            Self::SignInRequired => ExitCode::SignInRequired,
            Self::AccountMismatch => ExitCode::AccountMismatch,
            Self::ComputerOffline => ExitCode::ComputerOffline,
            Self::ApprovalRequired => ExitCode::ApprovalRequired,
            Self::RemoteWriteDisabled => ExitCode::RemoteWriteDisabled,
            Self::DocumentConflict => ExitCode::DocumentConflict,
            Self::WaitTimeout => ExitCode::WaitTimeout,
            Self::CloudWakeFailed => ExitCode::CloudWakeFailed,
        }
    }
}

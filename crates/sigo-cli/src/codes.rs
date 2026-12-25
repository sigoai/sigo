use serde::Serialize;

/// Canonical CLI exit codes defined in ADR-0063.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitCode {
    Success,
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
    Custom(i32),
}

impl ExitCode {
    pub const fn as_i32(self) -> i32 {
        match self {
            Self::Success => 0,
            Self::Failed => 1,
            Self::Usage => 2,
            Self::SignInRequired => 3,
            Self::AccountMismatch => 4,
            Self::ComputerOffline => 5,
            Self::ApprovalRequired => 6,
            Self::RemoteWriteDisabled => 7,
            Self::DocumentConflict => 8,
            Self::WaitTimeout => 9,
            Self::CloudWakeFailed => 10,
            Self::Custom(code) => code,
        }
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
    /// The Service syncs Workspaces with another contract version (ADR-0090).
    SyncContractMismatch,
    /// macOS does not let Sigo run in the background (ADR-0101).
    ServiceBlocked,
    /// The new Host daemon failed, and the previous version serves again (ADR-0101).
    UpdateRolledBack,
}

impl ErrorCode {
    pub const fn exit_code(self) -> ExitCode {
        match self {
            Self::Failed
            | Self::SyncContractMismatch
            | Self::ServiceBlocked
            | Self::UpdateRolledBack => ExitCode::Failed,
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

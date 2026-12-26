//! Pure domain types and client helpers for `CoreManagementService`, `EnvironmentService`
//! lifecycle RPCs (`Ping`, `PrepareRestart`), and `EnvironmentStreamService` (`StreamEnvironment`).
//!
//! No generated `sigo_protocol` types appear in this module (ADR-0087 section 9).

use sigo_environment_machine::CoreHealthEvent;
use sigo_types::BoxFuture;
use sigo_types::id::{AccountId, CoreId, EnvironmentId, ExplainerId, PaneId, TerminalId};

use crate::EnvironmentClient;
use crate::error::EnvironmentClientError;

/// Domain view of `CoreManagementService/GetLocalEnvironment`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalEnvironmentInfo {
    pub id: EnvironmentId,
    pub name: String,
}

/// Linked account metadata returned by `CoreManagementService/GetAccountLinkStatus`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedAccountSummary {
    pub service: String,
    pub account_id: AccountId,
    pub account_name: Option<String>,
}

/// Domain view of `CoreManagementService/GetAccountLinkStatus`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountLinkStatusInfo {
    pub linked: Option<LinkedAccountSummary>,
}

/// Source description of the active local `herdr-core`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreSourceInfo {
    /// `"explicit"`, `"selected"`, or `"scanned"`.
    pub kind: String,
    pub sockets: Vec<String>,
}

/// Active local `herdr-core` report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreReportInfo {
    pub source: CoreSourceInfo,
    pub state: String,
    pub core_ids: Vec<CoreId>,
}

/// One discovered local `herdr-core` candidate socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreCandidateInfo {
    pub socket: String,
    pub state: String,
    pub core_id: Option<CoreId>,
    pub terminals: Option<u32>,
}

/// Domain view of `CoreManagementService/GetCoreState`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreStateSnapshot {
    pub current: CoreReportInfo,
    pub candidates: Vec<CoreCandidateInfo>,
}

/// Domain view of `CoreManagementService/SelectCore` outcome.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreSelectOutcomeInfo {
    Selected,
    Explicit,
    NotFound,
}

impl CoreSelectOutcomeInfo {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Selected => "selected",
            Self::Explicit => "explicit",
            Self::NotFound => "not_found",
        }
    }
}

/// Sanitized connection log entry returned by `CoreManagementService/GetCoreLog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreLogEntryInfo {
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

/// System sleep/wake event reported to `CoreManagementService/ReportCorePower`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CorePowerEvent {
    Suspend,
    Resume,
}

/// Power state reported back by `CoreManagementService/ReportCorePower`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CorePowerStatus {
    Suspended,
    Probing,
    Idle,
}

impl CorePowerStatus {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Suspended => "suspended",
            Self::Probing => "probing",
            Self::Idle => "idle",
        }
    }
}

/// Domain view of `CoreManagementService/ReportCorePower`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CorePowerReport {
    pub ok: bool,
    pub state: CorePowerStatus,
}

/// Domain view of `CoreManagementService/GetHostDaemonStatus`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostDaemonStatusInfo {
    pub host: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub app_version: String,
}

/// Domain view of `EnvironmentService/PrepareRestart`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrepareRestartInfo {
    pub new_pid: u64,
    pub transferred_streams: u32,
    pub listener_inherited: bool,
}

/// Resume cursor for `EnvironmentStreamService/StreamEnvironment`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentStreamCursor {
    pub generation: String,
    pub seq: u64,
}

/// Directory projection freshness state (DP-002 slow-directory tolerance).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirectoryFreshnessKind {
    Fresh,
    Stale,
    Syncing,
}

impl DirectoryFreshnessKind {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Fresh => "fresh",
            Self::Stale => "stale",
            Self::Syncing => "syncing",
        }
    }
}

/// Local core connection status projected over `EnvironmentStreamService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalCoreStatusInfo {
    pub state: String,
    pub generation: u64,
    pub freshness: DirectoryFreshnessKind,
    pub last_synced_at_ms: Option<i64>,
    pub last_error_stage: Option<String>,
    pub last_error_code: Option<String>,
    pub attempt: Option<u32>,
    pub next_retry_at_ms: Option<i64>,
    pub suspended: Option<bool>,
    pub last_recovered_at_ms: Option<i64>,
}

/// Program metadata reported for a projected terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedTerminalProgramInfo {
    pub key: String,
    pub name: String,
    pub agent: bool,
}

/// Scratch terminal metadata reported for a projected terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedTerminalScratchInfo {
    pub root: String,
    pub foreground_busy: Option<bool>,
}

/// Remote machine target (`hc machine`) status attached to a projected core or stream update.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedMachineTargetInfo {
    pub id: CoreId,
    pub name: String,
    pub source_core_id: Option<CoreId>,
    pub state: String,
    pub raw_state: Option<String>,
    pub freshness: Option<DirectoryFreshnessKind>,
    pub since_ms: Option<i64>,
    pub why: Option<String>,
    pub host: Option<String>,
    pub version: Option<String>,
    pub generation: Option<u64>,
    pub last_synced_at_ms: Option<i64>,
    pub expected_id: Option<CoreId>,
    pub actual_id: Option<CoreId>,
}

/// Original pane binding for a confirmed interactive shell exit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedShellCompletionInfo {
    pub pane_id: PaneId,
    pub created_ms: u64,
}

/// Projected terminal summary from `EnvironmentStreamService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedTerminalInfo {
    pub terminal_id: TerminalId,
    pub name: Option<String>,
    pub title: String,
    pub state: String,
    pub cwd: Option<String>,
    pub exit_code: Option<i32>,
    pub finished_at_ms: Option<i64>,
    pub program: Option<ProjectedTerminalProgramInfo>,
    pub chat_hook: bool,
    pub scratch: Option<ProjectedTerminalScratchInfo>,
    pub shell_completion: Option<ProjectedShellCompletionInfo>,
}

/// Projected local or remote core directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedCoreDirectoryInfo {
    pub core_id: CoreId,
    pub name: String,
    pub machine: Option<ProjectedMachineTargetInfo>,
    pub freshness: DirectoryFreshnessKind,
    pub terminals: Vec<ProjectedTerminalInfo>,
}

/// Full projected environment directory snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentDirectoryInfo {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub freshness: DirectoryFreshnessKind,
    pub core_status: Option<LocalCoreStatusInfo>,
    pub cores: Vec<ProjectedCoreDirectoryInfo>,
}

/// An Explainer that a terminal of this Environment published just now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadyExplainer {
    pub explainer_id: ExplainerId,
    pub version: u32,
    pub title: String,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub published_at_ms: i64,
    /// `None` when the Sigo service does not say.
    pub has_thumbnail: Option<bool>,
}

/// Typed event delivered by `EnvironmentStreamService/StreamEnvironment`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvironmentStreamEvent {
    Snapshot {
        revision: u64,
        generation: u64,
        directory: Option<Box<EnvironmentDirectoryInfo>>,
        local_core: Option<LocalCoreStatusInfo>,
        machines: Vec<ProjectedMachineTargetInfo>,
    },
    Delta {
        revision: u64,
        generation: u64,
        core_id: CoreId,
        upserts: Vec<ProjectedTerminalInfo>,
        removes: Vec<TerminalId>,
        core: Option<Box<ProjectedCoreDirectoryInfo>>,
        remove_core: bool,
        freshness: DirectoryFreshnessKind,
    },
    StatusUpdate {
        revision: u64,
        generation: u64,
        local_core: Option<LocalCoreStatusInfo>,
        freshness: DirectoryFreshnessKind,
        machines: Vec<ProjectedMachineTargetInfo>,
        has_machines: bool,
    },
    Heartbeat {
        revision: u64,
        generation: u64,
        at_ms: i64,
        /// Another Environment took the place of this one in the Account (ADR-0100).
        superseded: bool,
    },
    CaughtUp {
        cursor: Option<EnvironmentStreamCursor>,
    },
    ExplainerReady(ReadyExplainer),
}

/// Object-safe server stream port for `EnvironmentStreamService/StreamEnvironment`.
pub trait EnvironmentStreamPort: Send + Sync {
    /// Receives the next typed environment stream event, or `None` on clean stream end.
    fn next_event(
        &self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>>;

    /// Closes/cancels the underlying stream.
    fn close(&self);
}

impl EnvironmentClient {
    /// Executes `EnvironmentService/Ping` (typed liveness check).
    pub async fn ping(&self) -> Result<(), EnvironmentClientError> {
        crate::metrics::record_ping_call();
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.ping(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `EnvironmentService/PrepareRestart`, transitioning the connection state machine
    /// into planned-restart drain mode so no user-facing interruption notice is shown (DP-023).
    pub async fn prepare_restart(
        &self,
        next_executable: Option<String>,
    ) -> Result<PrepareRestartInfo, EnvironmentClientError> {
        let timeout = self.rpc_timeout().max(std::time::Duration::from_secs(15));
        let info = self
            .call_once(|conn| async move { conn.prepare_restart(next_executable, timeout).await })
            .await?;
        self.begin_planned_restart(Some(info.new_pid)).await;
        Ok(info)
    }

    /// Executes `CoreManagementService/GetLocalEnvironment`.
    pub async fn get_local_environment(
        &self,
    ) -> Result<LocalEnvironmentInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_local_environment(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `CoreManagementService/GetAccountLinkStatus`.
    pub async fn get_account_link_status(
        &self,
    ) -> Result<AccountLinkStatusInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_account_link_status(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `CoreManagementService/GetCoreState` and updates the client's `CoreHealthMachine`.
    pub async fn get_core_state(&self) -> Result<CoreStateSnapshot, EnvironmentClientError> {
        crate::metrics::record_core_state_call();
        let generation = self.snapshot().generation;
        let snapshot = self
            .call_replayable(|conn, options| {
                Box::pin(async move { conn.get_core_state(options.rpc_timeout).await })
            })
            .await?;
        let current = self.snapshot();
        if current.connected && current.generation == generation {
            self.ingest_core_state(&snapshot).await;
        }
        Ok(snapshot)
    }

    /// Executes `CoreManagementService/SelectCore` (`socket` must be an absolute path; relative
    /// paths are rejected by the daemon with `INVALID_ARGUMENT`, DP-029).
    pub async fn select_core(
        &self,
        socket: &str,
    ) -> Result<CoreSelectOutcomeInfo, EnvironmentClientError> {
        let timeout = self.rpc_timeout();
        let outcome = self
            .call_once(|conn| async move { conn.select_core(socket, timeout).await })
            .await?;
        if outcome == CoreSelectOutcomeInfo::Selected {
            self.apply_core_health_event(CoreHealthEvent::CoreSelected {
                socket: socket.to_owned(),
            })
            .await;
        }
        Ok(outcome)
    }

    /// Executes `CoreManagementService/GetCoreLog`.
    pub async fn get_core_log(&self) -> Result<Vec<CoreLogEntryInfo>, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_core_log(options.rpc_timeout).await })
        })
        .await
    }

    /// Executes `CoreManagementService/ReportCorePower` and updates both `EnvironmentMachine` and
    /// `CoreHealthMachine` (DP-001, DP-029).
    pub async fn report_core_power(
        &self,
        event: CorePowerEvent,
        at_ms: i64,
    ) -> Result<CorePowerReport, EnvironmentClientError> {
        self.apply_power_event(event).await;
        self.call_once(|conn| async move {
            conn.report_core_power(event, at_ms, self.rpc_timeout())
                .await
        })
        .await
    }

    /// Executes `CoreManagementService/GetHostDaemonStatus`.
    pub async fn get_host_daemon_status(
        &self,
    ) -> Result<HostDaemonStatusInfo, EnvironmentClientError> {
        self.call_replayable(|conn, options| {
            Box::pin(async move { conn.get_host_daemon_status(options.rpc_timeout).await })
        })
        .await
    }

    /// Opens an event-driven `EnvironmentStreamService/StreamEnvironment` stream (DP-002, DP-015).
    pub async fn stream_environment(
        &self,
        resume_cursor: Option<EnvironmentStreamCursor>,
    ) -> Result<Box<dyn EnvironmentStreamPort>, EnvironmentClientError> {
        self.call_replayable(move |conn, options| {
            let resume_cursor = resume_cursor.clone();
            Box::pin(async move {
                conn.stream_environment(resume_cursor, options.rpc_timeout)
                    .await
            })
        })
        .await
    }
}

//! Transport ports for `sigo-environment-client` (local Unix mux now; Relay pluggable in SIGO-1055).

pub mod local;

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CoreSelectOutcomeInfo, CoreStateSnapshot, EnvironmentStreamCursor, EnvironmentStreamPort,
    HostDaemonStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo,
};
use crate::types::{
    CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClientError, HelloInfo, LayoutEditOutcome, LayoutSnapshot, TerminalStreamPriority,
    TransportTarget,
};

/// Heap-allocated `Send` future alias used by object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Bidirectional binary stream port carrying rev-7 terminal records (`sigo-records`).
pub trait RecordsStreamPort: Send + Sync {
    /// Sends one encoded record frame on the stream.
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Receives the next chunk of raw stream bytes, or `None` on clean EOF.
    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Closes/resets the stream cleanly.
    fn close(&self);
}

/// Active Environment connection port backed by either local Unix mux or a future Relay channel.
pub trait EnvironmentConnectionPort: Send + Sync {
    /// Executes `EnvironmentService/Hello`.
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>>;

    /// Executes `EnvironmentService/Status`.
    fn status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>>;

    /// Executes `EnvironmentService/Diagnostics`.
    fn diagnostics(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>>;

    /// Executes `WorkbenchService/GetCatalog`.
    fn get_catalog(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>>;

    /// Executes `LayoutService/ReadLayout`.
    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>>;

    /// Executes `LayoutService/EditLayout` with a `CreateTerminal` intent.
    fn create_terminal<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        spec: CreateTerminalSpec,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>>;

    /// Opens a rev-7 binary `TerminalService/Records` stream on this Environment channel.
    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError>;

    /// Executes `EnvironmentService/Ping`.
    fn ping(&self, _timeout: Duration) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async { Ok(()) })
    }

    /// Executes `EnvironmentService/PrepareRestart` (local owner only).
    fn prepare_restart(
        &self,
        _next_executable: Option<String>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<PrepareRestartInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("PrepareRestart is only supported on local connections"),
            })
        })
    }

    /// Executes `CoreManagementService/GetLocalEnvironment`.
    fn get_local_environment(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<LocalEnvironmentInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetAccountLinkStatus`.
    fn get_account_link_status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<AccountLinkStatusInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetCoreState`.
    fn get_core_state(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<CoreStateSnapshot, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/SelectCore`.
    fn select_core<'a>(
        &'a self,
        _socket: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<CoreSelectOutcomeInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetCoreLog`.
    fn get_core_log(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Vec<CoreLogEntryInfo>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/ReportCorePower`.
    fn report_core_power(
        &self,
        _event: CorePowerEvent,
        _at_ms: i64,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<CorePowerReport, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetHostDaemonStatus`.
    fn get_host_daemon_status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<HostDaemonStatusInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Opens an `EnvironmentStreamService/StreamEnvironment` server stream.
    fn stream_environment(
        &self,
        _resume_cursor: Option<EnvironmentStreamCursor>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn EnvironmentStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("StreamEnvironment is not implemented on this transport"),
            })
        })
    }

    /// Closes the underlying transport session.
    fn close(&self);
}

/// Connector port opening a new [`EnvironmentConnectionPort`] for a [`TransportTarget`].
pub trait EnvironmentConnector: Send + Sync {
    /// Connects to `target` within `timeout`.
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>>;
}

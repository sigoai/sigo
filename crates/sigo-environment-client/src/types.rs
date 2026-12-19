//! Pure domain types and typed errors for `sigo-environment-client` (ADR-0087 section 9).
//!
//! No generated `sigo_protocol` types appear anywhere in this module.

use std::path::PathBuf;
use std::time::Duration;

use sigo_environment_machine::{BackoffConfig, CoreHealthConfig, DisconnectReason};
use thiserror::Error;

/// Typed errors returned by `sigo-environment-client` operations.
#[derive(Debug, Error)]
pub enum EnvironmentClientError {
    /// Local Unix socket does not exist yet.
    #[error("local Host daemon socket is missing")]
    SocketMissing,

    /// Socket ownership or permission check failed.
    #[error("local Host daemon permission denied: {0}")]
    PermissionDenied(String),

    /// Protocol version mismatch requiring a client or daemon update.
    #[error("protocol mismatch: {0}")]
    ProtocolMismatch(String),

    /// Underlying transport connection closed or could not be established.
    #[error("environment transport error: {0}")]
    Transport(String),

    /// Structured domain error returned by the Host daemon.
    #[error("environment domain error ({code}): {message}")]
    Domain { code: String, message: String },

    /// Environment client is not currently connected.
    #[error("environment client is not connected")]
    NotConnected,

    /// Environment client has been shut down.
    #[error("environment client is closed")]
    Closed,
}

impl EnvironmentClientError {
    /// Maps an error to a machine [`DisconnectReason`] when it indicates transport loss or failure.
    #[must_use]
    pub fn as_disconnect_reason(&self) -> Option<DisconnectReason> {
        match self {
            Self::SocketMissing => Some(DisconnectReason::SocketMissing),
            Self::PermissionDenied(_) => Some(DisconnectReason::PermissionDenied),
            Self::ProtocolMismatch(_) => Some(DisconnectReason::ProtocolMismatch),
            Self::Transport(_) => Some(DisconnectReason::TransportClosed),
            Self::Domain { .. } | Self::NotConnected | Self::Closed => None,
        }
    }
}

/// Mux priority lane for opening a rev-7 binary terminal records stream (ADR-0087 Gate 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TerminalStreamPriority {
    /// Dedicated high-priority lane for the focused interactive pane.
    Interactive,
    /// Background lane for unfocused panes.
    Background,
}

/// Connection configuration for [`crate::EnvironmentClient`].
#[derive(Debug, Clone)]
pub struct EnvironmentClientOptions {
    /// Desktop app version sent during `EnvironmentService/Hello`.
    pub app_version: String,
    /// Optional feature flags advertised during `Hello`.
    pub features: Vec<String>,
    /// Per-call RPC timeout.
    pub rpc_timeout: Duration,
    /// Reconnect backoff settings forwarded to `sigo-environment-machine`.
    pub backoff: BackoffConfig,
    /// Local core health grace/warning/backoff configuration.
    pub core_health: CoreHealthConfig,
}

impl Default for EnvironmentClientOptions {
    fn default() -> Self {
        Self {
            app_version: env!("CARGO_PKG_VERSION").to_owned(),
            features: vec![String::from("diagnostics")],
            rpc_timeout: Duration::from_secs(5),
            backoff: BackoffConfig::default(),
            core_health: CoreHealthConfig::default(),
        }
    }
}

/// Target describing how to reach an Environment (extensible for Relay in `SIGO-1055`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportTarget {
    /// Local Host daemon reachable via Unix domain socket resolved from `state_dir`.
    Local { state_dir: PathBuf },
}

/// Observable connection snapshot published by [`crate::EnvironmentClient`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentConnectionSnapshot {
    /// Stable state label (`disconnected`, `connecting`, `handshaking`, `connected`, `reconnecting`, `failed`).
    pub state_label: &'static str,
    /// Whether the connection is ready for RPC and terminal streams.
    pub connected: bool,
    /// Monotonic handshake generation incremented on every successful reconnect.
    pub generation: u64,
    /// Active Host daemon PID (`0` when disconnected).
    pub daemon_pid: u64,
    /// Environment identifier reported by the Host daemon.
    pub environment_id: String,
    /// Negotiated protocol version (`0` when disconnected).
    pub protocol_version: u32,
    /// `true` while draining across a planned seamless restart (`DP-023`).
    pub planned_restart: bool,
    /// `true` while the host OS is suspended (`DP-001`).
    pub power_suspended: bool,
    /// `true` when disconnect notices should be suppressed (planned restart or sleep).
    pub suppress_interruption_notice: bool,
    /// Consecutive transport/handshake failures since last `Hello`.
    pub consecutive_failures: u32,
}

impl Default for EnvironmentConnectionSnapshot {
    fn default() -> Self {
        Self {
            state_label: "disconnected",
            connected: false,
            generation: 0,
            daemon_pid: 0,
            environment_id: String::new(),
            protocol_version: 0,
            planned_restart: false,
            power_suspended: false,
            suppress_interruption_notice: false,
            consecutive_failures: 0,
        }
    }
}

/// Host daemon identity descriptor returned in `Hello`, `Status`, and `Diagnostics`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonDescriptorInfo {
    pub environment_id: String,
    pub app_version: String,
    pub pid: u64,
    pub started_at_ms: i64,
    pub host: String,
}

/// Degraded daemon capability reported alongside `Hello`, `Status`, and `Diagnostics`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DegradedCapabilityInfo {
    pub module: String,
    pub code: i32,
    pub message: String,
    pub recovery_action: String,
}

/// Domain view of `EnvironmentService/Hello`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelloInfo {
    pub protocol_version: u32,
    pub app_version: String,
    pub features: Vec<String>,
    pub daemon: Option<DaemonDescriptorInfo>,
    pub degraded: Vec<DegradedCapabilityInfo>,
}

/// Domain view of `EnvironmentService/Status`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonStatus {
    pub daemon: Option<DaemonDescriptorInfo>,
    pub link_state: String,
    pub service_origin: String,
    pub trusted_devices: u32,
    pub workbench_origin: String,
    pub degraded: Vec<DegradedCapabilityInfo>,
}

/// Reachability state of the local `herdr-core` reported by `Diagnostics`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreHealth {
    Unspecified,
    Reachable,
    Unreachable,
    NotFound,
    Unknown,
}

/// Domain view of `EnvironmentService/Diagnostics`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonDiagnostics {
    pub daemon: Option<DaemonDescriptorInfo>,
    pub core_health: CoreHealth,
    pub degraded: Vec<DegradedCapabilityInfo>,
}

/// Terminal entry in a workbench catalog target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogTerminalInfo {
    pub terminal_id: String,
    pub name: String,
    pub title: String,
    pub state: String,
}

/// Pane placement inside a catalog tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogPaneInfo {
    pub id: String,
    pub name: String,
    pub terminal_id: String,
}

/// Tab inside a catalog Space.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogTabInfo {
    pub id: String,
    pub name: String,
    pub panes: Vec<CatalogPaneInfo>,
}

/// Space inside a catalog target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSpaceInfo {
    pub id: String,
    pub name: String,
    pub checkout_directory: String,
    pub tabs: Vec<CatalogTabInfo>,
}

/// Local or remote core target discovered by the Host daemon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogTargetInfo {
    pub id: String,
    pub name: String,
    pub socket_path: String,
    pub status: String,
    pub spaces: Vec<CatalogSpaceInfo>,
    pub terminals: Vec<CatalogTerminalInfo>,
}

/// Domain view of `WorkbenchService/GetCatalog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentCatalog {
    pub environment_id: String,
    pub name: String,
    pub targets: Vec<CatalogTargetInfo>,
}

/// Domain view of `LayoutService/ReadLayout`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutSnapshot {
    pub version: u64,
    pub value_json: Option<String>,
}

/// Parameters for creating a terminal in a Space via `LayoutService/EditLayout`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateTerminalSpec {
    /// Client-generated idempotency intent identifier.
    pub intent_id: String,
    /// Optional space name (creates a new Space if `tab_space_id` is `None`).
    pub space_name: Option<String>,
    /// Existing space id to place the new terminal tab in, if any.
    pub tab_space_id: Option<String>,
    /// Optional shell command to run (default interactive shell when `None`).
    pub command: Option<String>,
    /// Optional display name for the new terminal.
    pub name: Option<String>,
}

/// Outcome of a `LayoutService/EditLayout` call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LayoutEditOutcome {
    Settled {
        version: u64,
        created_tab_id: Option<String>,
        created_pane_id: Option<String>,
        focused_pane_id: Option<String>,
    },
    Conflict {
        current_version: u64,
    },
    Rejected {
        code: String,
    },
}

//! Pure domain types and typed errors for `sigo-environment-client` (ADR-0087 section 9).
//!
//! No generated `sigo_protocol` types appear anywhere in this module.

use sigo_types::id::{
    AccountId, CoreId, DeviceId, EnvironmentId, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId,
};
use std::path::PathBuf;
use std::time::Duration;

use sigo_environment_machine::{BackoffConfig, CoreHealthConfig, DisconnectReason, HostActivity};
use sigo_service_client::ChannelKeyCertificate;
use sigo_service_client::ServiceOrigin;

/// Mux priority lane for opening a rev-7 binary terminal records stream (ADR-0087 Gate 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TerminalStreamPriority {
    /// Dedicated high-priority lane for the focused interactive pane.
    Interactive,
    /// Background lane for unfocused panes.
    Background,
}

/// Mux priority lane carried by Web surface Environment carrier streams (ADR-0087 §5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum CarrierStreamPriority {
    #[default]
    Control,
    InteractiveTerminal,
    Metadata,
    BackgroundTerminal,
    Bulk,
}

impl CarrierStreamPriority {
    /// Parses a wire priority discriminant from `sigo.desktop_bridge.v1.CarrierOpenStream`.
    #[must_use]
    pub const fn from_wire(raw: u32) -> Self {
        match raw {
            1 => Self::InteractiveTerminal,
            2 => Self::Metadata,
            3 => Self::BackgroundTerminal,
            4 => Self::Bulk,
            // `0` and unknown discriminants.
            _ => Self::Control,
        }
    }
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

/// Target parameters for connecting to a remote Environment over Relay v2 + Noise NK (ADR-0066).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayTarget {
    /// Target Environment identifier.
    pub environment_id: EnvironmentId,
    /// User-facing Computer display name.
    pub environment_name: String,
    /// Service-advertised Relay origin (`/.well-known/sigo`).
    pub relay_origin: ServiceOrigin,
    /// Pinned base64url uncompressed P-256 identity key of the target Environment.
    pub public_key: String,
    /// Signed Noise NK static channel key certificate advertised by Service.
    pub channel_key_certificate: Option<ChannelKeyCertificate>,
}

/// Target describing how to reach an Environment (local Unix mux or Relay v2 + Noise NK).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportTarget {
    /// Local Host daemon reachable via Unix domain socket resolved from `state_dir`.
    Local { state_dir: PathBuf },
    /// Remote Host daemon reachable over Relay v2 + Noise NK (ADR-0066).
    Relay(Box<RelayTarget>),
}

/// `Hello` version negotiation result, local or over Relay, carried on [`EnvironmentConnectionSnapshot`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionMismatchInfo {
    /// `true` when Desktop must be updated; `false` when the Host daemon/Computer must be updated.
    pub update_desktop: bool,
    /// Daemon version reported by the handshake, when available.
    pub daemon_version: Option<String>,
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
    /// Last connection loss or failure reason, if disconnected/reconnecting/failed.
    pub failure_reason: Option<DisconnectReason>,
    /// Which side is too old, when negotiation requires an explicit update action.
    pub version_mismatch: Option<VersionMismatchInfo>,
    /// Active Host daemon PID (`0` when disconnected).
    pub daemon_pid: u64,
    /// Environment identifier reported by the Host daemon.
    pub environment_id: Option<EnvironmentId>,
    /// Negotiated protocol version (`0` when disconnected).
    pub protocol_version: u32,
    /// `true` while draining across a planned seamless restart (`DP-023`).
    pub planned_restart: bool,
    /// `true` while the host OS is suspended (`DP-001`).
    pub power_suspended: bool,
    /// Consecutive transport/handshake failures since last `Hello`.
    pub consecutive_failures: u32,
    /// Why a remote computer is not reachable over Relay, when known.
    pub relay_access: RelayAccessInfo,
}

impl EnvironmentConnectionSnapshot {
    /// `true` when disconnect notices should be suppressed (planned restart or sleep).
    #[must_use]
    pub const fn suppress_interruption_notice(&self) -> bool {
        self.planned_restart || self.power_suspended
    }
}

/// Relay-side access state of a remote computer, reported while it is not connected.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum RelayAccessInfo {
    /// No Relay-side obstacle is known.
    #[default]
    Clear,
    /// Waiting for the owner to approve this device on the remote computer.
    ApprovalPending {
        verification_code: String,
        /// Expiration timestamp (Unix ms) of `verification_code`.
        expires_at_ms: i64,
    },
    /// The remote computer explicitly refused or revoked this device.
    Revoked,
    /// The remote computer is offline (`Computer offline`).
    Offline,
}

impl Default for EnvironmentConnectionSnapshot {
    fn default() -> Self {
        Self {
            state_label: "disconnected",
            connected: false,
            generation: 0,
            failure_reason: None,
            version_mismatch: None,
            daemon_pid: 0,
            environment_id: None,
            protocol_version: 0,
            planned_restart: false,
            power_suspended: false,
            consecutive_failures: 0,
            relay_access: RelayAccessInfo::Clear,
        }
    }
}

/// Host daemon identity descriptor returned in `Hello`, `Status`, and `Diagnostics`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonDescriptorInfo {
    pub environment_id: EnvironmentId,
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
    /// `None` when the daemon is too old to report it.
    pub activity: Option<HostActivity>,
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
    pub terminal_id: TerminalId,
    pub name: String,
    pub title: String,
    pub state: String,
}

/// Pane placement inside a catalog tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogPaneInfo {
    pub id: PaneId,
    pub name: String,
    pub terminal_id: TerminalId,
}

/// Tab inside a catalog Space.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogTabInfo {
    pub id: TabId,
    pub name: String,
    pub panes: Vec<CatalogPaneInfo>,
}

/// Space inside a catalog target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSpaceInfo {
    pub id: SpaceId,
    pub name: String,
    pub checkout_directory: String,
    pub tabs: Vec<CatalogTabInfo>,
}

/// Local or remote core target discovered by the Host daemon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogTargetInfo {
    pub id: CoreId,
    pub name: String,
    pub socket_path: String,
    pub status: String,
    pub spaces: Vec<CatalogSpaceInfo>,
    pub terminals: Vec<CatalogTerminalInfo>,
}

impl CatalogTargetInfo {
    /// Whether this is a Remote machine reached through the Computer, not a core of its own.
    ///
    /// Only a Remote machine has a name. `socket_path` cannot tell: another Computer leaves out
    /// the path of its own core.
    #[must_use]
    pub fn is_remote_machine(&self) -> bool {
        !self.name.is_empty()
    }
}

/// Domain view of `WorkbenchService/GetCatalog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentCatalog {
    pub environment_id: EnvironmentId,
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
    pub intent_id: LayoutIntentId,
    /// Optional space name (creates a new Space if `tab_space_id` is `None`).
    pub space_name: Option<String>,
    /// Optional initial folder for a newly created Space.
    pub folder: Option<String>,
    /// Existing space id to place the new terminal tab in, if any.
    pub tab_space_id: Option<SpaceId>,
    /// Optional git worktree path inside the Space's repository.
    pub worktree: Option<String>,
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
        created_tab_id: Option<TabId>,
        created_pane_id: Option<PaneId>,
        focused_pane_id: Option<PaneId>,
    },
    Conflict {
        current_version: u64,
    },
    Rejected {
        code: String,
    },
}

/// Pure domain projection of an Inbox agent entry (`InboxService/GetInbox`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxEntryInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub title: String,
    pub agent: String,
    pub state: String,
    pub group: String,
    pub cwd: String,
}

/// Pure domain view of `InboxService/GetInbox`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvironmentInbox {
    pub entries: Vec<InboxEntryInfo>,
}

/// Pure domain view of `CoreManagementService/LinkAccount`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LinkAccountResult {
    pub linked_service: Option<String>,
    pub linked_account_id: Option<AccountId>,
    pub linked_account_name: Option<String>,
    pub login_state: Option<String>,
    pub login_reason: Option<String>,
    /// The running link in the way when `login_state` is `computer_active`.
    pub active_computer: Option<sigo_service_client::ActiveComputer>,
}

/// Trusted device record surfaced by `OwnerAccessService` or `DeviceAccessService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceAccessInfo {
    pub id: DeviceId,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub added_via: String,
    pub added_at_ms: Option<i64>,
    pub last_active_at_ms: Option<i64>,
    pub online: bool,
    pub confirmed: bool,
}

/// Pending new-device approval entry surfaced by `OwnerAccessService` or `DeviceAccessService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDeviceApprovalInfo {
    pub device_id: DeviceId,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub code: String,
    pub expires_at_ms: i64,
}

/// Revoked device record surfaced by `OwnerAccessService`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RevokedDeviceInfo {
    pub id: DeviceId,
    pub revoked_at_ms: i64,
}

/// Pure domain view of device access state on an Environment.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvironmentDevicesInfo {
    pub policy: String,
    pub current_device_id: Option<DeviceId>,
    pub approvals: Vec<PendingDeviceApprovalInfo>,
    pub devices: Vec<DeviceAccessInfo>,
    pub revoked_ids: Vec<DeviceId>,
    pub revoked: Vec<RevokedDeviceInfo>,
}

/// How far an update of Sigo is that another device asked for (ADR-0108).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateStage {
    Downloading,
    /// Sigo replaces itself and restarts.
    Installing,
    /// There is no newer version.
    UpToDate,
    Failed,
}

//! Layer 3 desktop client for Sigo Environments (ADR-0087).
//!
//! Reuses `sigo-host-core::LocalDaemonClient`, `sigo-channel::MuxSession::open_local_unix`, and
//! `sigo-rpc::RpcClient` on the local transport path, driven by the sans-IO
//! `sigo-environment-machine` with structured concurrency (`TaskTracker` + `CancellationToken`).
//! Generated `sigo-protocol` types are translated strictly inside a private edge module and never
//! appear in the public API.

#![forbid(unsafe_code)]

mod client;
pub mod conversations_port;
pub mod core_mgmt;
pub mod daemon_host;
pub mod inbox_handoff;
mod proto_edge;
pub mod reconnect;
pub mod transport;
mod types;

pub use client::EnvironmentClient;
pub use conversations_port::{
    ConversationsChannelReceiverPort, ConversationsChannelSenderPort, ConversationsChannelStream,
};
pub use core_mgmt::{
    AccountLinkStatusInfo, CoreCandidateInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CorePowerStatus, CoreReportInfo, CoreSelectOutcomeInfo, CoreSourceInfo, CoreStateSnapshot,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamCursor,
    EnvironmentStreamEvent, EnvironmentStreamPort, HostDaemonStatusInfo, LinkedAccountSummary,
    LocalCoreStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo, ProjectedCoreDirectoryInfo,
    ProjectedTerminalInfo,
};
pub use daemon_host::{
    DaemonHostCoordinator, DaemonHostPort, DaemonHostSnapshot, StartupHealthSummary,
};
pub use inbox_handoff::{
    HandoffFocusTarget, InboxCursorInfo, InboxEntryDetail, InboxFallbackTerminalInfo,
    InboxHandoffInfo, InboxMarkActionKind, InboxMarkInfo, InboxMarkTarget, InboxSnapshotInfo,
    InboxStreamEvent, InboxStreamPort,
};
pub use reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot};
pub use sigo_environment_machine::{
    BackoffConfig, ComputerServicePhase, CoreDisconnectCause, CoreHealthConfig, CoreHealthEvent,
    DaemonEvent, DaemonHolder, LoginItemMachine, LoginItemPolicy, QUIT_ONLINE_CONFIRMATION_MESSAGE,
    QuitPolicy, TrayStatusProjection, evaluate_quit_policy, project_tray_status,
};
pub use sigo_host_core::SocketEndpoint;
pub use transport::local::{
    LocalUnixConnector, default_local_state_dir, resolve_local_socket_endpoint,
};
pub use transport::relay::{RelayConnector, RelayCredentialPort};
pub use transport::{
    BoxFuture, EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort,
    RpcResponseStreamPort,
};
pub use types::{
    CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo, CatalogTerminalInfo,
    CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionSnapshot, EnvironmentDevicesInfo,
    EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, PendingDeviceApprovalInfo, RelayTarget, TerminalStreamPriority,
    TransportTarget,
};

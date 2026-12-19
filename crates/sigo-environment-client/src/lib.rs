//! Layer 3 desktop client for Sigo Environments (ADR-0087).
//!
//! Reuses `sigo-host-core::LocalDaemonClient`, `sigo-channel::MuxSession::open_local_unix`, and
//! `sigo-rpc::RpcClient` on the local transport path, driven by the sans-IO
//! `sigo-environment-machine` with structured concurrency (`TaskTracker` + `CancellationToken`).
//! Generated `sigo-protocol` types are translated strictly inside a private edge module and never
//! appear in the public API.

#![forbid(unsafe_code)]

mod client;
mod proto_edge;
pub mod transport;
mod types;

pub use client::EnvironmentClient;
pub use sigo_host_core::SocketEndpoint;
pub use transport::local::{
    LocalUnixConnector, default_local_state_dir, resolve_local_socket_endpoint,
};
pub use transport::relay::{RelayConnector, RelayCredentialPort};
pub use transport::{
    BoxFuture, EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort,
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

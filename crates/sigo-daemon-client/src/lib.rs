//! Local Host daemon access over its owner-only Unix socket.

mod client;

pub use client::{
    DomainDetails, HOST_TIMEOUT, IssuedAddDeviceCode, LocalAccountLink, LocalClientError,
    LocalComputerIdentity, LocalDaemonClient, LocalHost, OwnerAddDeviceStatus,
    PendingDeviceApproval,
};

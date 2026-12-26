//! Local Host daemon access over its owner-only Unix socket.

mod client;

pub use client::{
    IssuedAddDeviceCode, LocalAccountLink, LocalClientError, LocalComputerIdentity,
    LocalDaemonClient, OwnerAddDeviceStatus, PendingDeviceApproval,
};

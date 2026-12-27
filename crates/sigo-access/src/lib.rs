//! Bounded-context crate for Device trust, Access sessions, Access policies, pending approvals,
//! Add-device codes, `access.sqlite`, and Host daemon authorization (ADR-0082).
//!
//! The public facade exposes only service constructors/handles, [`Config`], narrow Port traits,
//! public DTOs and errors, [`schema_plan()`], the offline CLI facade, and generated service trait
//! implementations plus Host daemon's [`DaemonAuthorizer`].

mod auth;
mod caller;
mod config;
mod fingerprint;
mod grant;
mod manager;
mod model;
mod offline;
mod ports;
mod rpc;
mod store;
mod watch;

pub use auth::{
    DaemonAuthorizer, LocalOwnerCtx, PublicCtx, RelayDeviceCtx, RuntimeInternalCtx,
    TrustedRelayCtx, WorkbenchCtx,
};
pub use caller::{RelayDeviceContext, SessionAttachment, SessionCaller};
pub use config::Config;
pub use fingerprint::identify_channel_device;
pub use grant::{
    ADD_DEVICE_TICKET_LIFETIME_MS, APPROVAL_LIFETIME_MS, ValidatedDeviceLabel, is_valid_token,
    validate_device_label, verification_code,
};
pub use manager::{
    AccessManager, ApprovalDecision, ApprovalDecisionResult, ChannelGrantRedemption,
    ChannelGrantResult, approval_request_notice, new_device_notice,
};
pub use model::{
    AccessError, AccessEvent, AccessPolicy, AddDeviceCodePollStatus, ApprovalPollStatus,
    DeviceTrust, GrantLink, GrantRedemptionOutcome, IssuedAddDeviceCode, OwnerDevicesSnapshot,
    PendingApproval, PendingApprovalLink, RevokedDevice, TicketRedemptionOutcome, TrustedDevice,
};
pub use offline::OfflineAccess;
pub use ports::ApprovalGatePort as ApprovalGate;
pub use ports::{
    ApprovalDeferred, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort, EnvironmentLink,
    EnvironmentPort,
};
pub use rpc::{DeviceAccess, OwnerAccess};
pub use sigo_types::id::DeviceId;
pub use sigo_types::time::UnixMs;
pub use store::schema_plan;
pub use watch::DeviceSessionWatch;

/// Apply this store's migrations to the updater's isolated copy.
pub fn rehearse_store(copy_dir: &std::path::Path) -> Result<(), sigo_store::StoreError> {
    sigo_store::maintenance::Database::Access.rehearse(copy_dir, schema_plan())
}

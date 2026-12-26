//! Public domain DTOs, events, and errors of the Access context (ADR-0082).

use sigo_service_client::error::ServiceError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::{AccountId, DeviceId};
use sigo_types::time::UnixMs;

/// Why the Access store could not be read or changed.
#[derive(Debug, thiserror::Error)]
pub enum AccessError {
    #[error("failed to create the state directory: {0}")]
    StateDir(#[source] std::io::Error),
    #[error("Access database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("failed to generate an Add-device code: {0}")]
    Ticket(#[from] ServiceError),
    #[error(transparent)]
    Store(#[from] sigo_store::StoreError),
    #[error("invalid policy")]
    InvalidPolicy,
}

impl IntoDomainError for AccessError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Store(err) => err.into_domain_error(),
            other => DomainError::new(ErrorKind::Internal, "", other.to_string()),
        }
    }
}

/// A trusted device persisted in `access.sqlite`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedDevice {
    pub id: DeviceId,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub added_via: String,
    pub added_at: Option<UnixMs>,
    pub last_active_at: Option<UnixMs>,
    pub confirmed: bool,
}

/// A pending new-device approval request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingApproval {
    pub device_id: DeviceId,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub code: String,
    pub expires_at: UnixMs,
}

/// A locally revoked or denied device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RevokedDevice {
    pub id: DeviceId,
    pub revoked_at: UnixMs,
}

/// Access policy for new devices. An Environment with no stored choice asks for approval (ADR-0098).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AccessPolicy {
    Trust,
    #[default]
    Approve,
}

impl AccessPolicy {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "trust" => Some(Self::Trust),
            "approve" => Some(Self::Approve),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Trust => "trust",
            Self::Approve => "approve",
        }
    }
}

/// Trust classification of one device ID against `access.sqlite`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceTrust {
    Trusted,
    Untrusted,
    Revoked,
}

/// Snapshot of owner-visible device state used by the offline facade.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnerDevicesSnapshot {
    pub policy: AccessPolicy,
    pub devices: Vec<TrustedDevice>,
    pub approvals: Vec<PendingApproval>,
    pub revoked: Vec<RevokedDevice>,
}

/// A freshly issued Add-device code and its expiry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuedAddDeviceCode {
    pub code: String,
    pub expires_at: UnixMs,
}

/// Poll result for an Add-device code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AddDeviceCodePollStatus {
    Waiting {
        expires_at: UnixMs,
    },
    Redeemed {
        device_name: Option<String>,
        device_kind: Option<String>,
    },
    Pending(PendingApproval),
    Denied,
    Cancelled,
    Expired,
    Revoked,
}

/// Outcome of redeeming a live Relay channel's Add-device code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TicketRedemptionOutcome {
    Trusted,
    Pending {
        request: PendingApproval,
        created: bool,
    },
    Invalid,
    Revoked,
    UpdateRequired,
    ApprovalExpired,
    ApprovalDenied,
    ApprovalCancelled,
}

/// Outcome of redeeming a pending approval receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalPollStatus {
    Pending { expires_at: UnixMs },
    Approved,
    Denied,
    Expired,
    Revoked,
}

/// Link binding a pending approval request to an Account Service generation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantLink {
    pub service: String,
    pub account_id: AccountId,
    pub generation: Option<String>,
}

/// Stored pending-approval link data used by trusted-device and owner approval decisions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingApprovalLink {
    pub receipt_digest: String,
    pub code: String,
    pub expires_at: UnixMs,
    pub link: Option<GrantLink>,
    pub from_ticket: bool,
}

/// Outcome of atomically redeeming a BootstrapGrant JWT.
#[derive(Debug, Clone)]
pub enum GrantRedemptionOutcome {
    Trusted {
        new_device: bool,
    },
    Pending {
        receipt: sigo_types::secret::SecretString,
        request: PendingApproval,
    },
    Replayed,
    Revoked,
}

/// Events emitted by the Access authority for other bounded contexts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessEvent {
    /// The device was revoked; `sigo-notifications` cleans up its push registrations.
    DeviceRevoked(DeviceId),
}

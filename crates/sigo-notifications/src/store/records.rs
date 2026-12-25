//! Public DTOs and errors persisted in `notifications.sqlite`.

use serde::{Deserialize, Serialize};
use sigo_inbox::{InboxRequest, TerminalReference};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::id::DeviceId;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;

use crate::crypto::PushPlatform;

#[derive(Debug, Clone)]
pub struct LiveActivityKeyInput {
    pub installation: String,
    pub display_key: SecretString,
}

#[derive(Debug, Clone)]
pub struct GatewayCredentialInput {
    pub gateway: String,
    pub credential: SecretString,
}

#[derive(Debug, Clone)]
pub struct PushRegistrationInput {
    pub registration: String,
    pub encryption_key: SecretString,
    pub token: SecretString,
    pub platform: PushPlatform,
    pub done_only_when_away: bool,
    pub live_activity: Option<LiveActivityKeyInput>,
    pub gateway_credential: Option<GatewayCredentialInput>,
}

#[derive(Debug, Clone)]
pub struct Recipient {
    pub device: DeviceId,
    pub registration: String,
    pub encryption_key: SecretString,
    pub token: SecretString,
    pub platform: PushPlatform,
    pub registered_at: UnixMs,
    pub done_only_when_away: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenTarget {
    Request(InboxRequest),
    Terminal(TerminalReference),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryState {
    Pending,
    Submitted,
    ProviderAccepted,
    Failed,
    Unknown,
    Suppressed,
}

impl DeliveryState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Submitted => "submitted",
            Self::ProviderAccepted => "provider_accepted",
            Self::Failed => "failed",
            Self::Unknown => "unknown",
            Self::Suppressed => "suppressed",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw {
            "pending" => Self::Pending,
            "submitted" => Self::Submitted,
            "provider_accepted" => Self::ProviderAccepted,
            "failed" => Self::Failed,
            "suppressed" => Self::Suppressed,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryRecord {
    pub state: DeliveryState,
    pub read_at: Option<UnixMs>,
    pub handled_at: Option<UnixMs>,
}

#[derive(Debug, Clone)]
pub(crate) struct WithdrawableDelivery {
    pub id: String,
    pub request_json: String,
    pub recipient: Recipient,
}

#[derive(Debug, Clone)]
pub(crate) struct WithdrawableBotDelivery {
    pub id: String,
    pub request_key: String,
    pub request_json: String,
    pub recipient: Recipient,
}

#[derive(Debug, Clone)]
pub(crate) struct DueReceipt {
    pub id: String,
    pub device: String,
    pub ticket: String,
    pub token: SecretString,
    pub via: String,
}

#[derive(Debug, Clone)]
pub(crate) struct GatewaySyncRow {
    pub device: String,
    pub service: String,
    pub token: SecretString,
    pub platform: String,
}

#[derive(Debug, Clone)]
pub(crate) struct GatewayCredentialRow {
    pub credential: SecretString,
    pub device: String,
    pub gateway: String,
    pub registration: String,
    pub current: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct LiveActivityKeyRow {
    pub device: String,
    pub installation: String,
    pub key: SecretString,
    pub registration: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct TerminalTargetWrapper {
    pub terminal: TerminalReference,
}

/// Failure creating or writing `notifications.sqlite`.
#[derive(Debug, thiserror::Error)]
pub enum NotificationsStoreError {
    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),

    #[error(transparent)]
    Store(#[from] sigo_store::StoreError),
}

impl IntoDomainError for NotificationsStoreError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Store(err) => err.into_domain_error(),
            Self::Io(_) | Self::Sqlite(_) => {
                DomainError::new(ErrorKind::Internal, "", self.to_string())
            }
        }
    }
}

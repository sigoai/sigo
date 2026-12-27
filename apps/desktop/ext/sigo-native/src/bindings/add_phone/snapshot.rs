use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use sigo_types::id::DeviceId;

#[derive(Clone, PartialEq, JsObject)]
pub struct PhonePairingTarget {
    pub account: String,
    pub service: String,
    pub computer: String,
}

#[derive(Clone, Default, PartialEq, JsObject)]
#[prop(tag = "phase")]
pub enum PhonePairingSnapshot {
    #[default]
    Checking,
    SignedOut,
    SessionExpired,
    LinkRequired,
    AccountMismatch,
    HostUnavailable,
    Reconnecting {
        target: PhonePairingTarget,
        approval_pending: bool,
        retry_available: bool,
    },
    OutcomeUnavailable {
        target: PhonePairingTarget,
    },
    ServiceUnavailable,
    UpdateRequired,
    Failed,
    Expired {
        target: PhonePairingTarget,
    },
    Denied {
        target: PhonePairingTarget,
    },
    Cancelled {
        target: PhonePairingTarget,
    },
    Revoked {
        target: PhonePairingTarget,
    },
    Pending {
        target: PhonePairingTarget,
        device_id: JsId<DeviceId>,
        device_name: String,
        code: String,
        expires_at_ms: i64,
    },
    Ready {
        target: PhonePairingTarget,
    },
    Creating {
        target: PhonePairingTarget,
    },
    Waiting {
        target: PhonePairingTarget,
        modules: Vec<String>,
        expires_at_ms: i64,
    },
    Added {
        target: PhonePairingTarget,
        device_name: String,
    },
}

use sigo_environment_client::add_phone as client;

impl From<client::PhonePairingTarget> for PhonePairingTarget {
    fn from(target: client::PhonePairingTarget) -> Self {
        Self {
            account: target.account,
            computer: target.computer,
            service: target.service,
        }
    }
}

impl From<client::PhonePairingSnapshot> for PhonePairingSnapshot {
    fn from(snapshot: client::PhonePairingSnapshot) -> Self {
        use client::PhonePairingSnapshot as View;
        match snapshot {
            View::Checking => Self::Checking,
            View::SignedOut => Self::SignedOut,
            View::SessionExpired => Self::SessionExpired,
            View::LinkRequired => Self::LinkRequired,
            View::AccountMismatch => Self::AccountMismatch,
            View::HostUnavailable => Self::HostUnavailable,
            View::Reconnecting {
                target,
                approval_pending,
                retry_available,
            } => Self::Reconnecting {
                target: target.into(),
                approval_pending,
                retry_available,
            },
            View::OutcomeUnavailable { target } => Self::OutcomeUnavailable {
                target: target.into(),
            },
            View::ServiceUnavailable => Self::ServiceUnavailable,
            View::UpdateRequired => Self::UpdateRequired,
            View::Failed => Self::Failed,
            View::Expired { target } => Self::Expired {
                target: target.into(),
            },
            View::Denied { target } => Self::Denied {
                target: target.into(),
            },
            View::Cancelled { target } => Self::Cancelled {
                target: target.into(),
            },
            View::Revoked { target } => Self::Revoked {
                target: target.into(),
            },
            View::Pending {
                target,
                device_id,
                device_name,
                code,
                expires_at_ms,
            } => Self::Pending {
                target: target.into(),
                device_id: device_id.into(),
                device_name,
                code,
                expires_at_ms,
            },
            View::Ready { target } => Self::Ready {
                target: target.into(),
            },
            View::Creating { target } => Self::Creating {
                target: target.into(),
            },
            View::Waiting {
                target,
                modules,
                expires_at_ms,
            } => Self::Waiting {
                target: target.into(),
                modules,
                expires_at_ms,
            },
            View::Added {
                target,
                device_name,
            } => Self::Added {
                target: target.into(),
                device_name,
            },
        }
    }
}

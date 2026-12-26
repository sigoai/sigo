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

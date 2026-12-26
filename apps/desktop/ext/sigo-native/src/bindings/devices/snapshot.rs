use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::Serialize;
use sigo_types::id::DeviceId;

/// A device that can access this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OwnerDevice {
    pub id: JsId<DeviceId>,
    pub name: Option<String>,
    /// `phone`, `tablet`, `computer` or `browser`.
    pub kind: Option<String>,
    pub added_with_ticket: bool,
    pub added_at_ms: Option<i64>,
    pub last_active_at_ms: Option<i64>,
    pub online: bool,
    /// False until the owner answers the new-device notice.
    pub confirmed: bool,
}

/// A new device waiting for the owner to compare its code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OwnerDeviceApproval {
    pub device_id: JsId<DeviceId>,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub code: String,
    pub expires_at_ms: i64,
}

/// A revoked or denied device. Only its id outlives the revocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RevokedOwnerDevice {
    pub id: JsId<DeviceId>,
    pub revoked_at_ms: i64,
}

/// Device access on this computer.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OwnerDevices {
    /// Whether a new device waits for approval instead of connecting right away.
    pub ask_before_connecting: bool,
    pub approvals: Vec<OwnerDeviceApproval>,
    pub devices: Vec<OwnerDevice>,
    pub revoked: Vec<RevokedOwnerDevice>,
}

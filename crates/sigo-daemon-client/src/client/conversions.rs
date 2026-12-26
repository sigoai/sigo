use sigo_protocol::access::v1::PendingApproval;
use sigo_protocol::environment::v1::LinkedAccountInfo;
use sigo_types::id::{AccountId, DeviceId, EnvironmentId};

use super::LocalClientError;

pub struct LocalComputerIdentity {
    pub id: EnvironmentId,
    pub name: String,
}

pub struct LocalAccountLink {
    pub service: String,
    pub account_id: AccountId,
}

impl TryFrom<LinkedAccountInfo> for LocalAccountLink {
    type Error = LocalClientError;

    fn try_from(value: LinkedAccountInfo) -> Result<Self, Self::Error> {
        Ok(Self {
            service: value.service,
            account_id: value
                .account_id
                .parse()
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
        })
    }
}

pub struct IssuedAddDeviceCode {
    pub code: String,
    pub expires_at_ms: i64,
    pub environment_id: EnvironmentId,
    pub fingerprint: String,
    pub policy_enforced: bool,
}

pub struct PendingDeviceApproval {
    pub device_id: DeviceId,
    pub name: String,
    pub code: String,
    pub expires_at_ms: i64,
}

impl TryFrom<PendingApproval> for PendingDeviceApproval {
    type Error = LocalClientError;

    fn try_from(value: PendingApproval) -> Result<Self, Self::Error> {
        Ok(Self {
            device_id: value
                .device_id
                .parse()
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
            name: value.name,
            code: value.code,
            expires_at_ms: value.expires_at_ms,
        })
    }
}

pub enum OwnerAddDeviceStatus {
    Waiting,
    Redeemed { device_name: String },
    Pending(PendingDeviceApproval),
    Denied,
    Cancelled,
    Expired,
    Revoked,
}

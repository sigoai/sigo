use sigo_protocol::environment::v1::LinkedAccountInfo;
use sigo_types::id::{AccountId, EnvironmentId};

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

pub enum OwnerAddDeviceStatus {
    Waiting,
    Redeemed { device_name: String },
    Pending(sigo_protocol::access::v1::PendingApproval),
    Denied,
    Cancelled,
    Expired,
    Revoked,
}

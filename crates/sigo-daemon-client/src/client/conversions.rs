use sigo_protocol::access::v1::PendingApproval;
use sigo_protocol::environment::v1::{GetReportedEnvironmentOriginResponse, LinkedAccountInfo};
use sigo_service_client::environment_origin::{MAX_ORIGIN_LABEL, ReportedEnvironmentOrigin};
use sigo_types::id::{AccountId, DeviceId, EnvironmentId};

use super::LocalClientError;

pub struct LocalComputerIdentity {
    pub id: EnvironmentId,
    pub name: String,
}

pub struct LocalAccountLink {
    pub service: String,
    pub account_id: AccountId,
    pub account_name: Option<String>,
}

impl LocalAccountLink {
    pub(super) fn from_wire(value: LinkedAccountInfo) -> Result<Self, LocalClientError> {
        Ok(Self {
            service: value.service,
            account_name: value.account_name,
            account_id: value
                .account_id
                .parse()
                .map_err(|err: sigo_types::id::IdError| LocalClientError::Rpc(err.to_string()))?,
        })
    }
}

pub(super) fn reported_environment_origin(
    response: GetReportedEnvironmentOriginResponse,
) -> Result<ReportedEnvironmentOrigin, LocalClientError> {
    let host_key = response.host_key;
    if host_key.is_empty() {
        return Err(LocalClientError::Rpc("Missing host key.".into()));
    }
    match response.development_label {
        None => Ok(ReportedEnvironmentOrigin::Installed { host_key }),
        Some(label) if !label.is_empty() && label.encode_utf16().count() <= MAX_ORIGIN_LABEL => {
            Ok(ReportedEnvironmentOrigin::Development { host_key, label })
        }
        Some(_) => Err(LocalClientError::Rpc("Invalid development label.".into())),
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

impl PendingDeviceApproval {
    pub(super) fn from_wire(value: PendingApproval) -> Result<Self, LocalClientError> {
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

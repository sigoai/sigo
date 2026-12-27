//! Local device trust is owned by the Host. Each action is issued once.

use crate::{EnvironmentClient, EnvironmentClientError, EnvironmentDevicesInfo};
use sigo_types::{BoxFuture, id::DeviceId};

/// One decision of the owner about a device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnerDeviceAction {
    /// "That's me" on a new-device notice.
    Confirm {
        device_id: DeviceId,
    },
    /// `name` asks for confirmation first; `None` revokes at once ("Not me, revoke").
    Revoke {
        device_id: DeviceId,
        ask_as: Option<String>,
    },
    Restore {
        device_id: DeviceId,
    },
    /// Approves exactly the request whose code the owner compared.
    Approve {
        device_id: DeviceId,
        code: String,
        expires_at_ms: i64,
    },
    Deny {
        device_id: DeviceId,
    },
    AskBeforeConnecting(bool),
}

/// The account adapter renders platform confirmation sheets for these decisions.
pub enum OwnerPrompt {
    Revoke(String),
    SignOutOthers,
    RetrySignOut,
}

pub trait OwnerDevicePort: Sync {
    type Error: Send;
    fn confirm(&self, prompt: OwnerPrompt) -> BoxFuture<'_, Result<bool, Self::Error>>;
    fn decide(&self, action: OwnerDeviceAction) -> BoxFuture<'_, Result<bool, Self::Error>>;
    fn can_sign_out_others(&self) -> bool;
    fn sign_out_others(&self) -> BoxFuture<'_, Result<(), Self::Error>>;
}

impl OwnerDeviceAction {
    /// A failed sign-out can be retried without repeating a successful revocation.
    pub async fn apply<P: OwnerDevicePort>(self, port: &P) -> Result<bool, P::Error> {
        if let Self::Revoke {
            ask_as: Some(name), ..
        } = &self
            && !port.confirm(OwnerPrompt::Revoke(name.clone())).await?
        {
            return Ok(false);
        }
        let revokes = matches!(self, Self::Revoke { .. });
        let done = port.decide(self).await?;
        if done && revokes && port.can_sign_out_others() {
            let mut prompt = OwnerPrompt::SignOutOthers;
            while let Ok(true) = port.confirm(prompt).await {
                if port.sign_out_others().await.is_ok() {
                    break;
                }
                prompt = OwnerPrompt::RetrySignOut;
            }
        }
        Ok(done)
    }
}

impl EnvironmentClient {
    pub async fn decide_owner_device(
        &self,
        action: OwnerDeviceAction,
    ) -> Result<bool, EnvironmentClientError> {
        match action {
            OwnerDeviceAction::Confirm { device_id } => self.confirm_owner_device(&device_id).await,
            OwnerDeviceAction::Revoke { device_id, .. } => {
                self.revoke_owner_device(&device_id).await
            }
            OwnerDeviceAction::Restore { device_id } => self.restore_owner_device(&device_id).await,
            OwnerDeviceAction::Approve {
                device_id,
                code,
                expires_at_ms,
            } => {
                self.approve_device(&device_id, Some(&code), Some(expires_at_ms))
                    .await
            }
            OwnerDeviceAction::Deny { device_id } => self.deny_device(&device_id).await,
            OwnerDeviceAction::AskBeforeConnecting(ask) => self
                .set_owner_policy(if ask { "approve" } else { "trust" })
                .await
                .map(|_| true),
        }
    }
}

/// A device that can access this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnerDevice {
    pub id: DeviceId,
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnerDeviceApproval {
    pub device_id: DeviceId,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub code: String,
    pub expires_at_ms: i64,
}

/// A revoked or denied device. Only its id outlives the revocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RevokedOwnerDevice {
    pub id: DeviceId,
    pub revoked_at_ms: i64,
}

/// Device access on this computer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OwnerDevices {
    /// Whether a new device waits for approval instead of connecting right away.
    pub ask_before_connecting: bool,
    pub approvals: Vec<OwnerDeviceApproval>,
    pub devices: Vec<OwnerDevice>,
    pub revoked: Vec<RevokedOwnerDevice>,
}

impl From<EnvironmentDevicesInfo> for OwnerDevices {
    fn from(info: EnvironmentDevicesInfo) -> Self {
        Self {
            ask_before_connecting: info.policy == "approve",
            approvals: info
                .approvals
                .into_iter()
                .map(|approval| OwnerDeviceApproval {
                    device_id: approval.device_id,
                    name: present(approval.name),
                    kind: present(approval.kind),
                    code: approval.code,
                    expires_at_ms: approval.expires_at_ms,
                })
                .collect(),
            devices: info
                .devices
                .into_iter()
                .map(|device| OwnerDevice {
                    id: device.id,
                    name: present(device.name),
                    kind: present(device.kind),
                    added_with_ticket: device.added_via == "ticket",
                    added_at_ms: device.added_at_ms,
                    last_active_at_ms: device.last_active_at_ms,
                    online: device.online,
                    confirmed: device.confirmed,
                })
                .collect(),
            revoked: info
                .revoked
                .into_iter()
                .map(|device| RevokedOwnerDevice {
                    id: device.id,
                    revoked_at_ms: device.revoked_at_ms,
                })
                .collect(),
        }
    }
}

fn present(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests;

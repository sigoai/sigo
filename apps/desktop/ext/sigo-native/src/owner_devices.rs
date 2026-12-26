//! Devices that can access this computer, for native Settings (`DeskDevices` board).
//!
//! The Host daemon owns device trust; this module reads it and forwards the owner's decisions over
//! the local socket. Nothing is cached, so Settings never shows a decision that did not happen.

use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::Serialize;
use sigo_account_client::{ConfirmationDecision, ConfirmationPort, ConfirmationPrompt};
use sigo_environment_client::{EnvironmentClient, EnvironmentDevicesInfo};
use sigo_types::id::DeviceId;

use crate::account::AccountController;
use crate::computers::ComputersManager;
use crate::state::ShellError;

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

fn present(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

impl From<EnvironmentDevicesInfo> for OwnerDevices {
    fn from(info: EnvironmentDevicesInfo) -> Self {
        Self {
            ask_before_connecting: info.policy == "approve",
            approvals: info
                .approvals
                .into_iter()
                .map(|approval| OwnerDeviceApproval {
                    device_id: approval.device_id.into(),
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
                    id: device.id.into(),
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
                    id: device.id.into(),
                    revoked_at_ms: device.revoked_at_ms,
                })
                .collect(),
        }
    }
}

/// One decision of the owner about a device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum OwnerDeviceAction {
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

async fn local_client(computers: &ComputersManager) -> Result<EnvironmentClient, ShellError> {
    let (client, _) = computers.resolve_environment_client(None).await?;
    Ok(client)
}

pub(crate) async fn list(computers: &ComputersManager) -> Result<OwnerDevices, ShellError> {
    let info = local_client(computers)
        .await?
        .list_devices()
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))?;
    Ok(info.into())
}

/// Performs `action`. Returns `false` when it did not happen: the owner cancelled, or the device or
/// request changed since it was shown.
pub(crate) async fn apply(
    computers: &ComputersManager,
    account: &AccountController,
    action: OwnerDeviceAction,
) -> Result<bool, ShellError> {
    if let OwnerDeviceAction::Revoke {
        ask_as: Some(name), ..
    } = &action
    {
        let decision = account
            .confirmation()
            .confirm(revoke_prompt(name))
            .await
            .map_err(|err| ShellError::Account(err.to_string()))?;
        if decision != ConfirmationDecision::Confirmed {
            return Ok(false);
        }
    }
    let client = local_client(computers).await?;
    let revokes = matches!(action, OwnerDeviceAction::Revoke { .. });
    let done = match action {
        OwnerDeviceAction::Confirm { device_id } => client.confirm_owner_device(&device_id).await,
        OwnerDeviceAction::Revoke { device_id, .. } => client.revoke_owner_device(&device_id).await,
        OwnerDeviceAction::Restore { device_id } => client.restore_owner_device(&device_id).await,
        OwnerDeviceAction::Approve {
            device_id,
            code,
            expires_at_ms,
        } => {
            client
                .approve_device(&device_id, Some(&code), Some(expires_at_ms))
                .await
        }
        OwnerDeviceAction::Deny { device_id } => client.deny_device(&device_id).await,
        OwnerDeviceAction::AskBeforeConnecting(ask) => client
            .set_owner_policy(if ask { "approve" } else { "trust" })
            .await
            .map(|_| true),
    };
    let done = done.map_err(|err| ShellError::Workbench(err.to_string()))?;
    if done && revokes && account.can_sign_out_other_sessions() {
        offer_to_sign_out_others(account.confirmation(), || account.sign_out_other_sessions())
            .await;
    }
    Ok(done)
}

/// Offers to end the account sessions that a revoked device may still hold. The revocation is done
/// already, so a failure asks again here and is never reported as a failed revocation.
async fn offer_to_sign_out_others<F>(
    confirmation: &dyn ConfirmationPort,
    sign_out_others: impl Fn() -> F,
) where
    F: Future<Output = Result<(), ShellError>>,
{
    let mut prompt = sign_out_others_prompt();
    while let Ok(ConfirmationDecision::Confirmed) = confirmation.confirm(prompt).await {
        if sign_out_others().await.is_ok() {
            return;
        }
        prompt = ConfirmationPrompt {
            title: "Your other apps and browsers are still signed in".to_owned(),
            message: "Sigo could not sign them out. Check your connection, then try again."
                .to_owned(),
            confirm_label: "Try again".to_owned(),
            ..sign_out_others_prompt()
        };
    }
}

fn sign_out_others_prompt() -> ConfirmationPrompt {
    ConfirmationPrompt {
        action_kind: "owner_sign_out_others".to_owned(),
        title: "Sign out your other apps and browsers?".to_owned(),
        message: "The device you revoked may still be signed in to your account. This signs out every app and browser except this one. Personal access tokens keep working."
            .to_owned(),
        target: String::new(),
        confirm_label: "Sign out others".to_owned(),
        cancel_label: "Not now".to_owned(),
        destructive: true,
    }
}

fn revoke_prompt(name: &str) -> ConfirmationPrompt {
    ConfirmationPrompt {
        action_kind: "owner_revoke_device".to_owned(),
        title: format!("Revoke {name}?"),
        message: "It disconnects now and can't open this computer until you restore it from Revoked. From then on, a new device waits for your approval. The device stays signed in to your account."
            .to_owned(),
        target: name.to_owned(),
        confirm_label: "Revoke".to_owned(),
        cancel_label: "Cancel".to_owned(),
        destructive: true,
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::confirm_dialog::ConfirmationBroker;
    use sigo_environment_client::{DeviceAccessInfo, PendingDeviceApprovalInfo};

    #[tokio::test]
    async fn declining_to_sign_out_others_ends_nothing() {
        let confirmation = ConfirmationBroker::default();
        confirmation
            .set_auto_answer(Some(ConfirmationDecision::Cancelled))
            .unwrap();
        let calls = Cell::new(0);
        offer_to_sign_out_others(&confirmation, || {
            calls.set(calls.get() + 1);
            std::future::ready(Ok(()))
        })
        .await;
        assert_eq!(calls.get(), 0);
        assert_eq!(confirmation.records().len(), 1);
    }

    #[tokio::test]
    async fn a_failure_to_sign_out_others_asks_again() {
        let confirmation = ConfirmationBroker::default();
        confirmation
            .set_auto_answer(Some(ConfirmationDecision::Confirmed))
            .unwrap();
        let calls = Cell::new(0);
        offer_to_sign_out_others(&confirmation, || {
            calls.set(calls.get() + 1);
            std::future::ready(if calls.get() == 1 {
                Err(ShellError::Account("offline".into()))
            } else {
                Ok(())
            })
        })
        .await;
        assert_eq!(calls.get(), 2);
        let titles: Vec<_> = confirmation
            .records()
            .into_iter()
            .map(|record| record.title)
            .collect();
        assert_eq!(
            titles,
            [
                "Sign out your other apps and browsers?",
                "Your other apps and browsers are still signed in",
            ]
        );
    }

    #[test]
    fn maps_policy_and_treats_missing_names_as_absent() {
        let device = DeviceAccessInfo {
            id: "1".repeat(64).parse().unwrap(),
            name: Some(String::new()),
            kind: None,
            added_via: "ticket".into(),
            added_at_ms: Some(1),
            last_active_at_ms: None,
            online: true,
            confirmed: false,
        };
        let approval = PendingDeviceApprovalInfo {
            device_id: "2".repeat(64).parse().unwrap(),
            name: Some("Pixel 8".into()),
            kind: Some("phone".into()),
            code: "K7QM-2XFD".into(),
            expires_at_ms: 9,
        };
        let devices = OwnerDevices::from(EnvironmentDevicesInfo {
            policy: "approve".into(),
            devices: vec![device],
            approvals: vec![approval],
            ..EnvironmentDevicesInfo::default()
        });
        assert!(devices.ask_before_connecting);
        assert_eq!(devices.devices[0].name, None);
        assert_eq!(devices.devices[0].kind, None);
        assert!(devices.devices[0].added_with_ticket);
        assert_eq!(devices.approvals[0].name.as_deref(), Some("Pixel 8"));
        assert!(!OwnerDevices::from(EnvironmentDevicesInfo::default()).ask_before_connecting);
    }
}

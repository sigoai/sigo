use super::run;
use nsh_core::prelude::module;
pub(crate) mod snapshot;

use crate::binding_id::JsId;
use crate::owner_devices::OwnerDeviceAction;
use crate::{OwnerDevices, ShellError, owner_devices};
use sigo_types::id::{DeviceId, EnvironmentId};

/// Devices that can access this computer, exposed to native Settings.
///
/// Decisions return `false` when they did not happen: the owner cancelled, or the device or request
/// changed since it was shown.
#[module]
pub struct SigoDevices;

#[module]
impl SigoDevices {
    /// Reads the devices, pending requests, revoked devices and new-device policy.
    pub async fn list() -> Result<OwnerDevices, ShellError> {
        run(|active| async move { owner_devices::list(&active.computers).await }).await?
    }

    /// Answers a new-device notice with "That's me".
    pub async fn confirm(device_id: JsId<DeviceId>) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Confirm {
            device_id: device_id.into_inner(),
        })
        .await
    }

    /// Ends a device's access after the owner confirms.
    pub async fn revoke(device_id: JsId<DeviceId>, name: String) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Revoke {
            device_id: device_id.into_inner(),
            ask_as: Some(name),
        })
        .await
    }

    /// Ends an unrecognized device's access at once.
    pub async fn revoke_now(device_id: JsId<DeviceId>) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Revoke {
            device_id: device_id.into_inner(),
            ask_as: None,
        })
        .await
    }

    /// Lets a revoked or denied device connect again.
    pub async fn restore(device_id: JsId<DeviceId>) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Restore {
            device_id: device_id.into_inner(),
        })
        .await
    }

    /// Approves the request that showed `code` and `expires_at_ms`.
    pub async fn approve(
        device_id: JsId<DeviceId>,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Approve {
            device_id: device_id.into_inner(),
            code,
            expires_at_ms,
        })
        .await
    }

    /// Denies a pending request and blocks the device.
    pub async fn deny(device_id: JsId<DeviceId>) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::Deny {
            device_id: device_id.into_inner(),
        })
        .await
    }

    /// Approves the request that showed `code` and `expires_at_ms` on another computer, whose Host
    /// decides whether this one may.
    pub async fn approve_on(
        environment_id: JsId<EnvironmentId>,
        device_id: JsId<DeviceId>,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        run(|active| async move {
            let approved = active
                .computers
                .approve_device(
                    environment_id.as_ref(),
                    device_id.as_ref(),
                    Some(&code),
                    Some(expires_at_ms),
                )
                .await?;
            active
                .projection
                .workbench()
                .forget_device_request(environment_id.as_ref(), device_id.as_ref());
            Ok(approved)
        })
        .await?
    }

    /// Denies a pending request on another computer and blocks the device there.
    pub async fn deny_on(
        environment_id: JsId<EnvironmentId>,
        device_id: JsId<DeviceId>,
    ) -> Result<bool, ShellError> {
        run(|active| async move {
            let denied = active
                .computers
                .deny_device(environment_id.as_ref(), device_id.as_ref())
                .await?;
            active
                .projection
                .workbench()
                .forget_device_request(environment_id.as_ref(), device_id.as_ref());
            Ok(denied)
        })
        .await?
    }

    /// Sets whether a new device waits for approval.
    pub async fn set_ask_before_connecting(ask: bool) -> Result<bool, ShellError> {
        decide_device(OwnerDeviceAction::AskBeforeConnecting(ask)).await
    }
}

async fn decide_device(action: OwnerDeviceAction) -> Result<bool, ShellError> {
    run(|active| async move { owner_devices::apply(&active.computers, &active.account, action).await }).await?
}

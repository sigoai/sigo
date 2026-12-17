//! `sigo.access.v1.OwnerAccessService` implementation over the Access authority.

use std::sync::Arc;

use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse,
    CancelAddDeviceCodeRequest, CancelAddDeviceCodeResponse, ConfirmOwnerDeviceRequest,
    ConfirmOwnerDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
    GetAddDeviceCodeStatusRequest, GetAddDeviceCodeStatusResponse, IssueAddDeviceCodeRequest,
    IssueAddDeviceCodeResponse, ListOwnerDevicesRequest, ListOwnerDevicesResponse,
    OwnerAccessService, RestoreOwnerDeviceRequest, RestoreOwnerDeviceResponse,
    RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse, SetOwnerPolicyRequest,
    SetOwnerPolicyResponse,
};
use sigo_rpc::Trailer;
use sigo_types::error::codes;
use sigo_types::time::UnixMs;

use super::{
    internal, not_found, pending_approvals, require_device_id, require_policy, require_ticket,
    trusted_devices,
};
use crate::auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::manager::AccessManager;
use crate::model::{AccessError, AddDeviceCodePollStatus, PendingApprovalLink};
use crate::ports::{
    ApprovalDeferred, ApprovalExecutionOutcome, ApprovalFacts, ApprovalFuture, ApprovalGatePort,
};

/// One change to the Access store. `Ok(false)` means that its target does not exist.
type AccessChange = Arc<dyn Fn(&AccessManager) -> Result<bool, AccessError> + Send + Sync>;

/// Generated `OwnerAccessService` handler for the local owner.
pub struct OwnerAccess {
    access: AccessManager,
    approval_gate: Arc<dyn ApprovalGatePort>,
}

impl OwnerAccess {
    pub fn new(access: AccessManager, approval_gate: Arc<dyn ApprovalGatePort>) -> Self {
        Self {
            access,
            approval_gate,
        }
    }

    /// Applies `change` now, or after its Operation approval when an Agent asks for it.
    async fn admit(
        &self,
        caller: &LocalOwnerCtx,
        action: &str,
        target: String,
        change: AccessChange,
    ) -> Result<bool, Trailer> {
        let immediate_access = self.access.clone();
        let deferred_access = self.access.clone();
        let deferred_change = Arc::clone(&change);
        let immediate: ApprovalFuture<Result<bool, Trailer>> =
            Box::pin(async move { change(&immediate_access).map_err(internal) });
        let deferred: ApprovalDeferred = Box::new(move || {
            Box::pin(async move {
                match deferred_change(&deferred_access) {
                    Ok(true) => ApprovalExecutionOutcome::Succeeded,
                    _ => ApprovalExecutionOutcome::Unavailable,
                }
            })
        });
        self.approval_gate
            .admit(
                caller.peer().clone(),
                ApprovalFacts {
                    action: action.to_owned(),
                    target,
                },
                immediate,
                deferred,
            )
            .await
    }

    async fn change_device(
        &self,
        caller: &LocalOwnerCtx,
        action: &str,
        device_id: &str,
        missing: (&str, &str),
        change: AccessChange,
    ) -> Result<String, Trailer> {
        let device_id = require_device_id(device_id)?;
        let target = super::device_target_label(&self.access, &device_id);
        if !self.admit(caller, action, target, change).await? {
            return Err(not_found(missing.0, missing.1));
        }
        Ok(self.access.store().policy().as_str().to_owned())
    }
}

/// Approves a pending device. With an expected approval, only the request that the owner saw counts.
fn approve_pending(
    access: &AccessManager,
    device_id: &sigo_types::id::DeviceId,
    expected: Option<(&str, UnixMs)>,
) -> Result<bool, AccessError> {
    let store = access.store();
    let Some((expected_code, expected_expires_at)) = expected else {
        return store.approve(device_id, None);
    };
    match store.pending_approval_link(device_id) {
        Some(PendingApprovalLink {
            receipt_digest,
            code,
            expires_at,
            ..
        }) if code == expected_code && expires_at == expected_expires_at => {
            store.approve(device_id, Some(&receipt_digest))
        }
        _ => Ok(false),
    }
}

impl OwnerAccessService<DaemonAuthorizer> for OwnerAccess {
    async fn list_owner_devices(
        &self,
        _caller: LocalOwnerCtx,
        _request: ListOwnerDevicesRequest,
    ) -> Result<ListOwnerDevicesResponse, Trailer> {
        let access = &self.access;
        let revoked = access.store().revoked_devices();
        Ok(ListOwnerDevicesResponse {
            policy: access.store().policy().as_str().to_owned(),
            approvals: pending_approvals(access),
            devices: trusted_devices(access),
            revoked: revoked.into_iter().map(super::map_revoked).collect(),
        })
    }

    async fn set_owner_policy(
        &self,
        caller: LocalOwnerCtx,
        request: SetOwnerPolicyRequest,
    ) -> Result<SetOwnerPolicyResponse, Trailer> {
        let policy = require_policy(&request.policy)?;
        if policy == crate::model::AccessPolicy::Approve {
            self.access.store().set_policy(policy).map_err(internal)?;
            return Ok(SetOwnerPolicyResponse {
                policy: policy.as_str().to_owned(),
            });
        }
        let applied = policy;
        let target = self.access.environment().environment_name();
        self.admit(
            &caller,
            "Allow new devices automatically",
            target,
            Arc::new(move |access| access.store().set_policy(applied).map(|()| true)),
        )
        .await?;
        Ok(SetOwnerPolicyResponse {
            policy: policy.as_str().to_owned(),
        })
    }

    async fn approve_owner_device(
        &self,
        caller: LocalOwnerCtx,
        request: ApproveOwnerDeviceRequest,
    ) -> Result<ApproveOwnerDeviceResponse, Trailer> {
        let device_id = require_device_id(&request.device_id)?;
        let expected = request.has_expected_approval.then_some((
            request.expected_code,
            UnixMs(request.expected_expires_at_ms),
        ));
        let expected_for_change = expected.clone();
        let device_for_change = device_id.clone();
        let policy = self
            .change_device(
                &caller,
                "Approve new device",
                &request.device_id,
                (
                    codes::UNKNOWN_REQUEST,
                    "Pending approval request was not found or expired.",
                ),
                Arc::new(move |access| {
                    approve_pending(
                        access,
                        &device_for_change,
                        expected_for_change
                            .as_ref()
                            .map(|(code, expires)| (code.as_str(), *expires)),
                    )
                }),
            )
            .await?;
        Ok(ApproveOwnerDeviceResponse { done: true, policy })
    }

    async fn deny_owner_device(
        &self,
        caller: LocalOwnerCtx,
        DenyOwnerDeviceRequest { device_id }: DenyOwnerDeviceRequest,
    ) -> Result<DenyOwnerDeviceResponse, Trailer> {
        let denied = require_device_id(&device_id)?;
        let policy = self
            .change_device(
                &caller,
                "Decline new device",
                &device_id,
                (
                    codes::UNKNOWN_REQUEST,
                    "Pending approval request was not found.",
                ),
                Arc::new(move |access| access.store().deny(&denied)),
            )
            .await?;
        Ok(DenyOwnerDeviceResponse { done: true, policy })
    }

    async fn confirm_owner_device(
        &self,
        caller: LocalOwnerCtx,
        ConfirmOwnerDeviceRequest { device_id }: ConfirmOwnerDeviceRequest,
    ) -> Result<ConfirmOwnerDeviceResponse, Trailer> {
        let confirmed = require_device_id(&device_id)?;
        let policy = self
            .change_device(
                &caller,
                "Confirm device",
                &device_id,
                (codes::UNKNOWN_DEVICE, "Device was not found."),
                Arc::new(move |access| access.store().confirm_device(&confirmed)),
            )
            .await?;
        Ok(ConfirmOwnerDeviceResponse { done: true, policy })
    }

    async fn revoke_owner_device(
        &self,
        caller: LocalOwnerCtx,
        RevokeOwnerDeviceRequest { device_id }: RevokeOwnerDeviceRequest,
    ) -> Result<RevokeOwnerDeviceResponse, Trailer> {
        let revoked = require_device_id(&device_id)?;
        let policy = self
            .change_device(
                &caller,
                "Revoke device access",
                &device_id,
                (codes::UNKNOWN_DEVICE, "Device was not found."),
                Arc::new(move |access| access.revoke_known_device(&revoked)),
            )
            .await?;
        Ok(RevokeOwnerDeviceResponse { done: true, policy })
    }

    async fn restore_owner_device(
        &self,
        caller: LocalOwnerCtx,
        RestoreOwnerDeviceRequest { device_id }: RestoreOwnerDeviceRequest,
    ) -> Result<RestoreOwnerDeviceResponse, Trailer> {
        let restored = require_device_id(&device_id)?;
        let policy = self
            .change_device(
                &caller,
                "Restore device access",
                &device_id,
                (codes::UNKNOWN_DEVICE, "Revoked device was not found."),
                Arc::new(move |access| access.store().restore_device(&restored)),
            )
            .await?;
        Ok(RestoreOwnerDeviceResponse { done: true, policy })
    }

    async fn issue_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        _request: IssueAddDeviceCodeRequest,
    ) -> Result<IssueAddDeviceCodeResponse, Trailer> {
        let code = self.access.issue_add_device_code().map_err(internal)?;
        let environment_id = self.access.environment().environment_id();
        let environment_name = self.access.environment().environment_name();
        let fingerprint = self
            .access
            .environment_key_fingerprint_b64u(&environment_id);
        Ok(IssueAddDeviceCodeResponse {
            code: code.code,
            expires_at_ms: code.expires_at.0,
            fingerprint,
            environment_id,
            environment_name,
        })
    }

    async fn get_add_device_code_status(
        &self,
        _caller: LocalOwnerCtx,
        request: GetAddDeviceCodeStatusRequest,
    ) -> Result<GetAddDeviceCodeStatusResponse, Trailer> {
        require_ticket(&request.code)?;
        let state = self.access.store().ticket_status(&request.code);
        Ok(match state {
            AddDeviceCodePollStatus::Waiting { expires_at } => GetAddDeviceCodeStatusResponse {
                state: AddDeviceCodeState::Waiting as i32,
                expires_at_ms: expires_at.0,
                ..Default::default()
            },
            AddDeviceCodePollStatus::Redeemed {
                device_name,
                device_kind,
            } => GetAddDeviceCodeStatusResponse {
                state: AddDeviceCodeState::Redeemed as i32,
                expires_at_ms: 0,
                has_device_name: device_name.is_some(),
                device_name: device_name.unwrap_or_default(),
                has_device_kind: device_kind.is_some(),
                device_kind: device_kind.unwrap_or_default(),
            },
            AddDeviceCodePollStatus::Expired => GetAddDeviceCodeStatusResponse {
                state: AddDeviceCodeState::Expired as i32,
                ..Default::default()
            },
        })
    }

    async fn cancel_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        request: CancelAddDeviceCodeRequest,
    ) -> Result<CancelAddDeviceCodeResponse, Trailer> {
        require_ticket(&request.code)?;
        self.access
            .store()
            .cancel_ticket(&request.code)
            .map_err(internal)?;
        Ok(CancelAddDeviceCodeResponse { done: true })
    }
}

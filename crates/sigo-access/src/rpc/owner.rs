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
use sigo_types::BoxFuture;
use sigo_types::error::codes;

use super::{
    internal, map_pending, not_found, pending_approvals, require_device_id, require_policy,
    require_ticket, trusted_devices,
};
use crate::auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::manager::AccessManager;
use crate::model::{AccessError, AddDeviceCodePollStatus};
use crate::ports::{ApprovalDeferred, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort};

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
        let immediate: BoxFuture<'static, Result<bool, Trailer>> =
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

impl OwnerAccessService<DaemonAuthorizer> for OwnerAccess {
    fn list_owner_devices(
        &self,
        _caller: LocalOwnerCtx,
        _request: ListOwnerDevicesRequest,
    ) -> impl Future<Output = Result<ListOwnerDevicesResponse, Trailer>> + Send {
        let access = &self.access;
        std::future::ready(
            access
                .store()
                .require_readable()
                .map_err(internal)
                .map(|()| {
                    let revoked = access.store().revoked_devices();
                    ListOwnerDevicesResponse {
                        policy: access.store().policy().as_str().to_owned(),
                        approvals: pending_approvals(access),
                        devices: trusted_devices(access),
                        revoked: revoked.into_iter().map(super::map_revoked).collect(),
                    }
                }),
        )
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
        let missing = (
            codes::UNKNOWN_REQUEST,
            "Pending approval request was not found or expired.",
        );
        let Some(pending) = self.access.store().pending_approval_link(&device_id) else {
            return Err(not_found(missing.0, missing.1));
        };
        if request.has_expected_approval
            && (request.expected_code != pending.code
                || request.expected_expires_at_ms != pending.expires_at.0)
        {
            return Err(not_found(missing.0, missing.1));
        }
        let policy = self
            .change_device(
                &caller,
                "Approve new device",
                &request.device_id,
                missing,
                Arc::new(move |access| {
                    if pending.from_ticket
                        && !pending.link.as_ref().is_some_and(|link| {
                            access.matches_linked_account(&link.service, &link.account_id)
                        })
                    {
                        return Ok(false);
                    }
                    access
                        .store()
                        .approve(&device_id, Some(&pending.receipt_digest))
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

    fn issue_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        _request: IssueAddDeviceCodeRequest,
    ) -> impl Future<Output = Result<IssueAddDeviceCodeResponse, Trailer>> + Send {
        std::future::ready(self.issue_add_device_code_now())
    }

    fn get_add_device_code_status(
        &self,
        _caller: LocalOwnerCtx,
        request: GetAddDeviceCodeStatusRequest,
    ) -> impl Future<Output = Result<GetAddDeviceCodeStatusResponse, Trailer>> + Send {
        std::future::ready(self.get_add_device_code_status_now(&request))
    }

    fn cancel_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        request: CancelAddDeviceCodeRequest,
    ) -> impl Future<Output = Result<CancelAddDeviceCodeResponse, Trailer>> + Send {
        std::future::ready(self.cancel_add_device_code_now(&request))
    }
}

// Handlers that complete without awaiting; the trait methods return them as ready futures.
impl OwnerAccess {
    fn issue_add_device_code_now(&self) -> Result<IssueAddDeviceCodeResponse, Trailer> {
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
            policy_enforced: true,
        })
    }

    fn get_add_device_code_status_now(
        &self,
        request: &GetAddDeviceCodeStatusRequest,
    ) -> Result<GetAddDeviceCodeStatusResponse, Trailer> {
        require_ticket(&request.code)?;
        let state = self
            .access
            .store()
            .ticket_status(&request.code)
            .map_err(internal)?;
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
                ..Default::default()
            },
            AddDeviceCodePollStatus::Pending(approval) => GetAddDeviceCodeStatusResponse {
                state: AddDeviceCodeState::Pending as i32,
                expires_at_ms: approval.expires_at.0,
                approval: Some(map_pending(approval)),
                ..Default::default()
            },
            state => GetAddDeviceCodeStatusResponse {
                state: match state {
                    AddDeviceCodePollStatus::Denied => AddDeviceCodeState::Denied,
                    AddDeviceCodePollStatus::Cancelled => AddDeviceCodeState::Cancelled,
                    AddDeviceCodePollStatus::Revoked => AddDeviceCodeState::Revoked,
                    _ => AddDeviceCodeState::Expired,
                } as i32,
                ..Default::default()
            },
        })
    }

    fn cancel_add_device_code_now(
        &self,
        request: &CancelAddDeviceCodeRequest,
    ) -> Result<CancelAddDeviceCodeResponse, Trailer> {
        require_ticket(&request.code)?;
        self.access
            .store()
            .cancel_ticket(&request.code)
            .map_err(internal)?;
        Ok(CancelAddDeviceCodeResponse { done: true })
    }
}

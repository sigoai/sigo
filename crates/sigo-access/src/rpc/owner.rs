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
use sigo_store::store::run_sqlite_async;
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, codes};

use super::{
    internal, map_pending, not_found, pending_approvals, require_device_id, require_policy,
    require_ticket, trusted_devices,
};
use crate::auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::manager::AccessManager;
use crate::model::{AccessError, AddDeviceCodePollStatus};
use crate::ports::{ApprovalDeferred, ApprovalExecutionOutcome, ApprovalFacts, ApprovalGatePort};

/// One change to the Access store. `Ok(false)` means that its target does not exist.
type AccessChange =
    Arc<dyn Fn(AccessManager) -> BoxFuture<'static, Result<bool, AccessError>> + Send + Sync>;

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
        let immediate: BoxFuture<'static, Result<bool, DomainError>> =
            Box::pin(async move { change(immediate_access).await.map_err(Into::into) });
        let deferred: ApprovalDeferred = Box::new(move || {
            Box::pin(async move {
                match deferred_change(deferred_access).await {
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
            .map_err(Into::into)
    }

    async fn change_device(
        &self,
        caller: &LocalOwnerCtx,
        action: &str,
        device_id: sigo_types::id::DeviceId,
        missing: (&str, &str),
        change: AccessChange,
    ) -> Result<String, Trailer> {
        let access = self.access.clone();
        let target = run_sqlite_async(move || super::device_target_label(&access, &device_id))
            .await
            .map_err(|err| internal(err.into()))?;
        if !self.admit(caller, action, target, change).await? {
            return Err(not_found(missing.0, missing.1));
        }
        let access = self.access.clone();
        run_sqlite_async(move || access.store().policy().as_str().to_owned())
            .await
            .map_err(|err| internal(err.into()))
    }
}

impl OwnerAccessService<DaemonAuthorizer> for OwnerAccess {
    async fn list_owner_devices(
        &self,
        _caller: LocalOwnerCtx,
        _request: ListOwnerDevicesRequest,
    ) -> Result<ListOwnerDevicesResponse, Trailer> {
        let access = self.access.clone();
        run_sqlite_async(move || {
            access
                .store()
                .require_readable()
                .map_err(internal)
                .map(|()| {
                    let revoked = access.store().revoked_devices();
                    ListOwnerDevicesResponse {
                        policy: access.store().policy().as_str().to_owned(),
                        approvals: pending_approvals(&access),
                        devices: trusted_devices(&access),
                        revoked: revoked.into_iter().map(super::map_revoked).collect(),
                    }
                })
        })
        .await
        .map_err(|err| internal(err.into()))?
    }

    async fn set_owner_policy(
        &self,
        caller: LocalOwnerCtx,
        request: SetOwnerPolicyRequest,
    ) -> Result<SetOwnerPolicyResponse, Trailer> {
        let policy = require_policy(&request.policy)?;
        if policy == crate::model::AccessPolicy::Approve {
            let access = self.access.clone();
            run_sqlite_async(move || access.store().set_policy(policy))
                .await
                .map_err(|err| internal(err.into()))?
                .map_err(internal)?;
            return Ok(SetOwnerPolicyResponse {
                policy: policy.as_str().to_owned(),
            });
        }
        let applied = policy;
        let target = self.access.environment().environment_name().await;
        self.admit(
            &caller,
            "Allow new devices automatically",
            target,
            Arc::new(move |access| {
                Box::pin(async move {
                    run_sqlite_async(move || access.store().set_policy(applied).map(|()| true))
                        .await?
                })
            }),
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
        let access = self.access.clone();
        let target = device_id.clone();
        let Some(pending) = run_sqlite_async(move || access.store().pending_approval_link(&target))
            .await
            .map_err(|err| internal(err.into()))?
        else {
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
                device_id.clone(),
                missing,
                Arc::new(move |access| {
                    let pending = pending.clone();
                    let device_id = device_id.clone();
                    Box::pin(async move {
                        if pending.from_ticket {
                            let Some(link) = pending.link else {
                                return Ok(false);
                            };
                            if !access
                                .matches_linked_account(&link.service, &link.account_id)
                                .await
                            {
                                return Ok(false);
                            }
                        }
                        run_sqlite_async(move || {
                            access
                                .store()
                                .approve(&device_id, Some(&pending.receipt_digest))
                        })
                        .await?
                    })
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
                denied.clone(),
                (
                    codes::UNKNOWN_REQUEST,
                    "Pending approval request was not found.",
                ),
                Arc::new(move |access| {
                    let denied = denied.clone();
                    Box::pin(async move {
                        run_sqlite_async(move || access.store().deny(&denied)).await?
                    })
                }),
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
                confirmed.clone(),
                (codes::UNKNOWN_DEVICE, "Device was not found."),
                Arc::new(move |access| {
                    let confirmed = confirmed.clone();
                    Box::pin(async move {
                        run_sqlite_async(move || access.store().confirm_device(&confirmed)).await?
                    })
                }),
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
                revoked.clone(),
                (codes::UNKNOWN_DEVICE, "Device was not found."),
                Arc::new(move |access| {
                    let revoked = revoked.clone();
                    Box::pin(async move {
                        run_sqlite_async(move || access.revoke_known_device(&revoked)).await?
                    })
                }),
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
                restored.clone(),
                (codes::UNKNOWN_DEVICE, "Revoked device was not found."),
                Arc::new(move |access| {
                    let restored = restored.clone();
                    Box::pin(async move {
                        run_sqlite_async(move || access.store().restore_device(&restored)).await?
                    })
                }),
            )
            .await?;
        Ok(RestoreOwnerDeviceResponse { done: true, policy })
    }

    async fn issue_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        _request: IssueAddDeviceCodeRequest,
    ) -> Result<IssueAddDeviceCodeResponse, Trailer> {
        self.issue_add_device_code_now().await
    }

    async fn get_add_device_code_status(
        &self,
        _caller: LocalOwnerCtx,
        request: GetAddDeviceCodeStatusRequest,
    ) -> Result<GetAddDeviceCodeStatusResponse, Trailer> {
        let handler = Self::new(self.access.clone(), Arc::clone(&self.approval_gate));
        run_sqlite_async(move || handler.get_add_device_code_status_now(&request))
            .await
            .map_err(|err| internal(err.into()))?
    }

    async fn cancel_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        request: CancelAddDeviceCodeRequest,
    ) -> Result<CancelAddDeviceCodeResponse, Trailer> {
        let handler = Self::new(self.access.clone(), Arc::clone(&self.approval_gate));
        run_sqlite_async(move || handler.cancel_add_device_code_now(&request))
            .await
            .map_err(|err| internal(err.into()))?
    }
}

impl OwnerAccess {
    async fn issue_add_device_code_now(&self) -> Result<IssueAddDeviceCodeResponse, Trailer> {
        let code = self
            .access
            .issue_add_device_code()
            .await
            .map_err(internal)?;
        let environment_id = self.access.environment().environment_id().await;
        let environment_name = self.access.environment().environment_name().await;
        let fingerprint = self
            .access
            .environment_key_fingerprint_b64u(&environment_id)
            .await;
        Ok(IssueAddDeviceCodeResponse {
            code: code.code,
            expires_at_ms: code.expires_at.0,
            fingerprint,
            environment_id: environment_id.into_inner(),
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

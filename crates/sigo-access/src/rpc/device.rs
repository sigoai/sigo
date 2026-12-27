//! `sigo.access.v1.DeviceAccessService` implementation over the Access authority.

use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApprovalState, ApproveDeviceRequest, ApproveDeviceResponse,
    ConfirmDeviceRequest, ConfirmDeviceResponse, DenyDeviceRequest, DenyDeviceResponse,
    DeviceAccessService, GetApprovalStatusRequest, GetApprovalStatusResponse, ListDevicesRequest,
    ListDevicesResponse, LogoutRequest, LogoutResponse, RedeemAddDeviceCodeRequest,
    RedeemAddDeviceCodeResponse, RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse,
    RevokeDeviceRequest, RevokeDeviceResponse, SetPolicyRequest, SetPolicyResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::store::run_sqlite_async;
use sigo_types::error::codes;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;

use super::{
    device_revoked, internal, internal_for_untrusted, invalid_request, invalid_ticket, map_pending,
    not_found, parse_optional_label, pending_approvals, require_device_id, require_policy,
    require_ticket, trusted_devices,
};
use crate::auth::{DaemonAuthorizer, RelayDeviceCtx, TrustedRelayCtx};
use crate::grant::{MAX_GRANT_LEN, is_valid_token};
use crate::manager::{
    AccessManager, ApprovalDecision, ApprovalDecisionResult, ChannelGrantRedemption,
    ChannelGrantResult,
};
use crate::model::{ApprovalPollStatus, TicketRedemptionOutcome};

/// Generated `DeviceAccessService` handler backed only by the Access authority.
pub struct DeviceAccess {
    access: AccessManager,
}

impl DeviceAccess {
    pub fn new(access: AccessManager) -> Self {
        Self { access }
    }

    async fn decide(
        &self,
        caller: &TrustedRelayCtx,
        target_device_id: &sigo_types::id::DeviceId,
        decision: ApprovalDecision<'_>,
    ) -> Result<(), Trailer> {
        let acting = caller.device();
        match self
            .access
            .decide_channel_approval(&acting.device_id, target_device_id, decision)
            .await
        {
            ApprovalDecisionResult::Decided => Ok(()),
            ApprovalDecisionResult::ServiceUnavailable => Err(Trailer::error(
                StatusCode::Unavailable,
                codes::SERVICE_UNAVAILABLE,
                "Account Service is unavailable.",
            )),
            ApprovalDecisionResult::SessionRequired => Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Trusted device session required.",
            )),
            ApprovalDecisionResult::UnknownRequest => Err(not_found(
                codes::UNKNOWN_REQUEST,
                "Pending approval request was not found.",
            )),
        }
    }
}

impl DeviceAccessService<DaemonAuthorizer> for DeviceAccess {
    async fn redeem_grant(
        &self,
        caller: RelayDeviceCtx,
        request: RedeemGrantRequest,
    ) -> Result<RedeemGrantResponse, Trailer> {
        let relay = caller.device();
        let access = &self.access;
        if request.grant.is_empty()
            || request.grant.len() > MAX_GRANT_LEN
            || !is_valid_token(&request.nonce)
        {
            return Err(invalid_request("Invalid grant redemption payload."));
        }
        let label = parse_optional_label(request.device)?;
        let Some((challenge, commitment)) = relay.begin_grant_redemption() else {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::INVALID_GRANT,
                "Grant redemption is not available on this channel.",
            ));
        };

        let result = access
            .redeem_channel_grant(ChannelGrantRedemption {
                device_id: &relay.device_id,
                device_public_key: &relay.public_key,
                environment_key_b64u: &relay.environment_key_b64u,
                challenge: &challenge,
                commitment: &commitment,
                grant_jwt: &request.grant,
                nonce: &request.nonce,
                label: label.as_ref(),
            })
            .await;
        let (receipt, outcome) = match result {
            ChannelGrantResult::Pending {
                receipt,
                expires_at_ms,
            } => (Some(receipt), Ok(expires_at_ms)),
            ChannelGrantResult::Trusted => (None, Ok(0)),
            ChannelGrantResult::InvalidGrant => (
                None,
                Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::INVALID_GRANT,
                    "Bootstrap grant was rejected.",
                )),
            ),
            ChannelGrantResult::DeviceRevoked => (None, Err(device_revoked("Device is revoked."))),
            ChannelGrantResult::ServiceUnavailable => (
                None,
                Err(Trailer::error(
                    StatusCode::Unavailable,
                    codes::SERVICE_UNAVAILABLE,
                    "Account Service is unavailable.",
                )),
            ),
        };
        let pending = receipt.is_some();
        relay.finish_grant_redemption(receipt);
        let pending_expires_at_ms = outcome?;
        if !pending && !relay.upgrade_to_trusted(access) {
            return Err(device_revoked("Device was revoked during enrollment."));
        }
        let outcome = if pending {
            RedeemGrantOutcome::Pending
        } else {
            RedeemGrantOutcome::Trusted
        };
        Ok(RedeemGrantResponse {
            outcome: outcome as i32,
            pending_expires_at_ms,
        })
    }

    async fn redeem_add_device_code(
        &self,
        caller: RelayDeviceCtx,
        request: RedeemAddDeviceCodeRequest,
    ) -> Result<RedeemAddDeviceCodeResponse, Trailer> {
        self.redeem_add_device_code_now(&caller, request).await
    }

    async fn get_approval_status(
        &self,
        caller: RelayDeviceCtx,
        _request: GetApprovalStatusRequest,
    ) -> Result<GetApprovalStatusResponse, Trailer> {
        let access = self.access.clone();
        run_sqlite_async(move || {
            let (state, expires_at_ms) = match caller.device().poll_approval_status(&access) {
                ApprovalPollStatus::Pending { expires_at } => {
                    (ApprovalState::Pending, expires_at.0)
                }
                ApprovalPollStatus::Approved => (ApprovalState::Approved, 0),
                ApprovalPollStatus::Denied => (ApprovalState::Denied, 0),
                ApprovalPollStatus::Expired => (ApprovalState::Expired, 0),
                ApprovalPollStatus::Revoked => (ApprovalState::Revoked, 0),
            };
            Ok(GetApprovalStatusResponse {
                state: state as i32,
                expires_at_ms,
                supports_add_device_approval: true,
            })
        })
        .await
        .map_err(|err| internal(err.into()))?
    }

    async fn list_devices(
        &self,
        caller: TrustedRelayCtx,
        _request: ListDevicesRequest,
    ) -> Result<ListDevicesResponse, Trailer> {
        let access = self.access.clone();
        run_sqlite_async(move || {
            access
                .store()
                .require_readable()
                .map_err(internal)
                .map(|()| ListDevicesResponse {
                    current_device_id: caller.device().device_id.clone().into_inner(),
                    devices: trusted_devices(&access),
                    policy: access.store().policy().as_str().to_owned(),
                    approvals: pending_approvals(&access),
                })
        })
        .await
        .map_err(|err| internal(err.into()))?
    }

    async fn set_policy(
        &self,
        _caller: TrustedRelayCtx,
        request: SetPolicyRequest,
    ) -> Result<SetPolicyResponse, Trailer> {
        let handler = Self {
            access: self.access.clone(),
        };
        run_sqlite_async(move || handler.set_policy_now(&request))
            .await
            .map_err(|err| internal(err.into()))?
    }

    async fn approve_device(
        &self,
        caller: TrustedRelayCtx,
        request: ApproveDeviceRequest,
    ) -> Result<ApproveDeviceResponse, Trailer> {
        let decision = ApprovalDecision::Approve {
            code: &request.code,
            expires_at: UnixMs(request.expires_at_ms),
        };
        self.decide(&caller, &require_device_id(&request.device_id)?, decision)
            .await?;
        Ok(ApproveDeviceResponse { approved: true })
    }

    async fn deny_device(
        &self,
        caller: TrustedRelayCtx,
        request: DenyDeviceRequest,
    ) -> Result<DenyDeviceResponse, Trailer> {
        self.decide(
            &caller,
            &require_device_id(&request.device_id)?,
            ApprovalDecision::Deny,
        )
        .await?;
        Ok(DenyDeviceResponse { denied: true })
    }

    async fn confirm_device(
        &self,
        _caller: TrustedRelayCtx,
        request: ConfirmDeviceRequest,
    ) -> Result<ConfirmDeviceResponse, Trailer> {
        let handler = Self {
            access: self.access.clone(),
        };
        run_sqlite_async(move || handler.confirm_device_now(&request))
            .await
            .map_err(|err| internal(err.into()))?
    }

    async fn revoke_device(
        &self,
        caller: TrustedRelayCtx,
        request: RevokeDeviceRequest,
    ) -> Result<RevokeDeviceResponse, Trailer> {
        let handler = Self {
            access: self.access.clone(),
        };
        run_sqlite_async(move || handler.revoke_device_now(&caller, &request))
            .await
            .map_err(|err| internal(err.into()))?
    }

    async fn logout(
        &self,
        caller: RelayDeviceCtx,
        _request: LogoutRequest,
    ) -> Result<LogoutResponse, Trailer> {
        let handler = Self {
            access: self.access.clone(),
        };
        run_sqlite_async(move || handler.logout_now(&caller))
            .await
            .map_err(|err| internal(err.into()))?
    }
}

impl DeviceAccess {
    async fn redeem_add_device_code_now(
        &self,
        caller: &RelayDeviceCtx,
        request: RedeemAddDeviceCodeRequest,
    ) -> Result<RedeemAddDeviceCodeResponse, Trailer> {
        let relay = caller.device();
        let access = &self.access;
        require_ticket(&request.code)?;
        let label = parse_optional_label(request.device)?;
        if !relay.begin_ticket_redemption() {
            return Err(invalid_ticket(
                "Add-device code redemption is not available on this channel.",
            ));
        }
        let redeemed = if request.supports_approval {
            access
                .enroll_channel_ticket(
                    &relay.device_id,
                    &relay.public_key,
                    &relay.environment_key_b64u,
                    &request.code,
                    label.as_ref(),
                )
                .await
        } else {
            Ok(access
                .redeem_channel_ticket(&relay.device_id, &request.code, label.as_ref())
                .await)
        };
        let receipt = matches!(redeemed, Ok(TicketRedemptionOutcome::Pending { .. }))
            .then(|| SecretString::new(request.code));
        relay.finish_grant_redemption(receipt);
        let terminal_state = match redeemed.map_err(internal_for_untrusted)? {
            TicketRedemptionOutcome::Pending {
                request: approval, ..
            } => {
                return Ok(RedeemAddDeviceCodeResponse {
                    approval: Some(map_pending(approval)),
                    ..Default::default()
                });
            }
            TicketRedemptionOutcome::Trusted => {
                if !relay.is_active_trusted(access) && !relay.upgrade_to_trusted(access) {
                    return Err(device_revoked("Device is revoked."));
                }
                return Ok(RedeemAddDeviceCodeResponse {
                    trusted: true,
                    ..Default::default()
                });
            }
            TicketRedemptionOutcome::Invalid => {
                return Err(invalid_ticket("Add-device code is invalid or expired."));
            }
            TicketRedemptionOutcome::Revoked => return Err(device_revoked("Device is revoked.")),
            TicketRedemptionOutcome::UpdateRequired => {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::UPDATE_CLIENT,
                    "Update Sigo on this device to submit an approval request.",
                ));
            }
            TicketRedemptionOutcome::ApprovalExpired => AddDeviceCodeState::Expired,
            TicketRedemptionOutcome::ApprovalDenied => AddDeviceCodeState::Denied,
            TicketRedemptionOutcome::ApprovalCancelled => AddDeviceCodeState::Cancelled,
        };
        Ok(RedeemAddDeviceCodeResponse {
            terminal_state: terminal_state as i32,
            ..Default::default()
        })
    }

    fn set_policy_now(&self, request: &SetPolicyRequest) -> Result<SetPolicyResponse, Trailer> {
        let policy = require_policy(&request.policy)?;
        self.access.store().set_policy(policy).map_err(internal)?;
        Ok(SetPolicyResponse {
            policy: policy.as_str().to_owned(),
        })
    }

    fn confirm_device_now(
        &self,
        request: &ConfirmDeviceRequest,
    ) -> Result<ConfirmDeviceResponse, Trailer> {
        let device_id = require_device_id(&request.device_id)?;
        let confirmed = self
            .access
            .store()
            .confirm_device(&device_id)
            .map_err(internal)?;
        if !confirmed {
            return Err(not_found(codes::UNKNOWN_DEVICE, "Device was not found."));
        }
        Ok(ConfirmDeviceResponse { confirmed: true })
    }

    fn revoke_device_now(
        &self,
        caller: &TrustedRelayCtx,
        request: &RevokeDeviceRequest,
    ) -> Result<RevokeDeviceResponse, Trailer> {
        let device_id = require_device_id(&request.device_id)?;
        // A device may name itself: signing out ends its own trust (ADR-0098).
        if caller.device().device_id == device_id {
            caller
                .device()
                .preserve_sign_out_reply(caller.call().reply_receipt());
            self.access.sign_out_device(&device_id)
        } else {
            self.access.revoke_device(&device_id)
        }
        .map_err(internal)?;
        Ok(RevokeDeviceResponse { revoked: true })
    }

    fn logout_now(&self, caller: &RelayDeviceCtx) -> Result<LogoutResponse, Trailer> {
        if !caller
            .device()
            .logout(&self.access, Some(caller.call().reply_receipt()))
        {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Active session or pending approval required.",
            ));
        }
        Ok(LogoutResponse { disconnected: true })
    }
}

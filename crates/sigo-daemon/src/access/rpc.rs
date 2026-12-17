//! Protobuf RPC handlers for `sigo.access.v1.DeviceAccessService` and `sigo.access.v1.OwnerAccessService`.

use std::collections::HashSet;
use std::sync::Arc;

use prost::Message;
use sigo_protocol::access::v1::{
    ApprovalState, ApproveDeviceRequest, ApproveDeviceResponse, ApproveOwnerDeviceRequest,
    ApproveOwnerDeviceResponse, CancelTicketRequest, CancelTicketResponse, ConfirmDeviceRequest,
    ConfirmDeviceResponse, ConfirmOwnerDeviceRequest, ConfirmOwnerDeviceResponse,
    DenyDeviceRequest, DenyDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
    DeviceLabel, GetApprovalStatusRequest, GetApprovalStatusResponse, GetTicketStatusRequest,
    GetTicketStatusResponse, IssueTicketRequest, IssueTicketResponse, ListDevicesRequest,
    ListDevicesResponse, ListOwnerDevicesRequest, ListOwnerDevicesResponse, LogoutRequest,
    LogoutResponse, PendingApproval, RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse,
    RedeemTicketRequest, RedeemTicketResponse, RestoreOwnerDeviceRequest,
    RestoreOwnerDeviceResponse, RevokeDeviceRequest, RevokeDeviceResponse,
    RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse, RevokedDevice, SetOwnerPolicyRequest,
    SetOwnerPolicyResponse, SetPolicyRequest, SetPolicyResponse, TicketState, TrustedDevice,
};
use sigo_protocol::{
    DOMAIN_CODE_CURRENT_DEVICE, DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_INVALID_GRANT,
    DOMAIN_CODE_INVALID_PROOF, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_INVALID_TICKET,
    DOMAIN_CODE_SERVICE_UNAVAILABLE, DOMAIN_CODE_SESSION_REQUIRED, DOMAIN_CODE_UNKNOWN_DEVICE,
    DOMAIN_CODE_UNKNOWN_REQUEST, METHOD_DEVICE_ACCESS_APPROVE_DEVICE,
    METHOD_DEVICE_ACCESS_CONFIRM_DEVICE, METHOD_DEVICE_ACCESS_DENY_DEVICE,
    METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS, METHOD_DEVICE_ACCESS_LIST_DEVICES,
    METHOD_DEVICE_ACCESS_LOGOUT, METHOD_DEVICE_ACCESS_REDEEM_GRANT,
    METHOD_DEVICE_ACCESS_REDEEM_TICKET, METHOD_DEVICE_ACCESS_REVOKE_DEVICE,
    METHOD_DEVICE_ACCESS_SET_POLICY, METHOD_OWNER_ACCESS_APPROVE_DEVICE,
    METHOD_OWNER_ACCESS_CANCEL_TICKET, METHOD_OWNER_ACCESS_CONFIRM_DEVICE,
    METHOD_OWNER_ACCESS_DENY_DEVICE, METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
    METHOD_OWNER_ACCESS_ISSUE_TICKET, METHOD_OWNER_ACCESS_LIST_DEVICES,
    METHOD_OWNER_ACCESS_RESTORE_DEVICE, METHOD_OWNER_ACCESS_REVOKE_DEVICE,
    METHOD_OWNER_ACCESS_SET_POLICY,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};

use crate::access::grant::{
    MAX_GRANT_LEN, ValidatedDeviceLabel, is_valid_device_id, is_valid_policy, is_valid_token,
    validate_device_label,
};
use crate::access::store::{
    ApprovalPollStatus, StoredDevice, StoredPendingApproval, StoredRevokedDevice, TicketPollStatus,
    TicketRedemptionOutcome,
};
use crate::access::{AccessManager, ApprovalDecisionResult, ChannelGrantResult, SessionCaller};
use crate::account_link::resolve_environment_name;
use crate::operation_approvals::{ApprovalExecutionOutcome, OperationApprovalFacts};
use crate::rpc_server::DaemonRpcState;

fn device_target_label(access: &AccessManager, device_id: &str) -> String {
    let store = access.store();
    let name = store
        .list_devices()
        .into_iter()
        .find(|d| d.id == device_id)
        .and_then(|d| d.name)
        .or_else(|| {
            store
                .pending_approvals()
                .into_iter()
                .find(|p| p.device_id == device_id)
                .and_then(|p| p.name)
        });
    match name.filter(|n| !n.is_empty()) {
        Some(n) => format!("{n} ({})", &device_id[..device_id.len().min(8)]),
        None => device_id.to_owned(),
    }
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        message,
    )
}

fn map_device(device: StoredDevice, online: &HashSet<String>) -> TrustedDevice {
    let is_online = online.contains(&device.id);
    TrustedDevice {
        id: device.id,
        has_name: device.name.is_some(),
        name: device.name.unwrap_or_default(),
        has_kind: device.kind.is_some(),
        kind: device.kind.unwrap_or_default(),
        added_via: device.added_via,
        has_added_at: device.added_at_ms.is_some(),
        added_at_ms: device.added_at_ms.unwrap_or(0),
        has_last_active_at: device.last_active_at_ms.is_some(),
        last_active_at_ms: device.last_active_at_ms.unwrap_or(0),
        online: is_online,
        confirmed: device.confirmed,
    }
}

fn map_pending(approval: StoredPendingApproval) -> PendingApproval {
    PendingApproval {
        device_id: approval.device_id,
        has_name: approval.name.is_some(),
        name: approval.name.unwrap_or_default(),
        has_kind: approval.kind.is_some(),
        kind: approval.kind.unwrap_or_default(),
        code: approval.code,
        expires_at_ms: approval.expires_at_ms,
    }
}

fn map_revoked(revoked: StoredRevokedDevice) -> RevokedDevice {
    RevokedDevice {
        id: revoked.id,
        revoked_at_ms: revoked.revoked_at_ms,
    }
}

fn parse_optional_label(
    label: Option<DeviceLabel>,
) -> Result<Option<ValidatedDeviceLabel>, Trailer> {
    let Some(label) = label else {
        return Ok(None);
    };
    if label.name.is_empty() && label.kind.is_empty() {
        return Ok(None);
    }
    validate_device_label(&label.name, &label.kind)
        .map(Some)
        .ok_or_else(|| invalid_request("Invalid device label."))
}

/// Registers both `DeviceAccessService` and `OwnerAccessService` handlers on `server`.
///
/// Every handler enforces its exact caller boundary (`device_only` vs `owner_only` vs
/// `session_required`) via `caller`.
pub fn register_access_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    register_device_access_handlers(server, Arc::clone(&state), caller.clone());
    register_owner_access_handlers(server, state, caller);
}

fn register_device_access_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // DeviceAccessService/RedeemGrant
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_REDEEM_GRANT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_relay_device()?;
                let req = RedeemGrantRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid RedeemGrantRequest: {err}")))?;
                if req.grant.is_empty()
                    || req.grant.len() > MAX_GRANT_LEN
                    || !is_valid_token(&req.nonce)
                {
                    return Err(invalid_request("Invalid grant redemption payload."));
                }
                let label = parse_optional_label(req.device)?;
                let Some((challenge, commitment)) = relay.begin_grant_redemption() else {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_GRANT,
                        "Grant redemption is not available on this channel.",
                    ));
                };

                let result = state
                    .access
                    .redeem_channel_grant(super::ChannelGrantRedemption {
                        device_id: &relay.device_id,
                        device_public_key: &relay.public_key,
                        environment_key_b64u: &relay.environment_key_b64u,
                        challenge: &challenge,
                        commitment: &commitment,
                        grant_jwt: &req.grant,
                        nonce: &req.nonce,
                        label: label.as_ref(),
                    })
                    .await;

                match result {
                    ChannelGrantResult::Trusted => {
                        relay.finish_grant_redemption(None);
                        if !relay.upgrade_to_trusted(&state.access) {
                            return Err(Trailer::error(
                                StatusCode::PermissionDenied,
                                DOMAIN_CODE_DEVICE_REVOKED,
                                "Device was revoked during enrollment.",
                            ));
                        }
                        Ok(RedeemGrantResponse {
                            outcome: RedeemGrantOutcome::Trusted as i32,
                            pending_expires_at_ms: 0,
                        }
                        .encode_to_vec())
                    }
                    ChannelGrantResult::Pending {
                        receipt,
                        expires_at_ms,
                    } => {
                        relay.finish_grant_redemption(Some(receipt));
                        Ok(RedeemGrantResponse {
                            outcome: RedeemGrantOutcome::Pending as i32,
                            pending_expires_at_ms: expires_at_ms,
                        }
                        .encode_to_vec())
                    }
                    ChannelGrantResult::InvalidGrant => {
                        relay.finish_grant_redemption(None);
                        Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_INVALID_GRANT,
                            "Bootstrap grant was rejected.",
                        ))
                    }
                    ChannelGrantResult::DeviceRevoked => {
                        relay.finish_grant_redemption(None);
                        Err(Trailer::error(
                            StatusCode::PermissionDenied,
                            DOMAIN_CODE_DEVICE_REVOKED,
                            "Device is revoked.",
                        ))
                    }
                    ChannelGrantResult::ServiceUnavailable => {
                        relay.finish_grant_redemption(None);
                        Err(Trailer::error(
                            StatusCode::Unavailable,
                            DOMAIN_CODE_SERVICE_UNAVAILABLE,
                            "Account Service is unavailable.",
                        ))
                    }
                }
            }
        });
    }

    // DeviceAccessService/RedeemTicket
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_REDEEM_TICKET, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_relay_device()?;
                let req = RedeemTicketRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RedeemTicketRequest: {err}"))
                })?;
                if !is_valid_token(&req.ticket) {
                    return Err(invalid_request("Invalid AddDevice ticket."));
                }
                let label = parse_optional_label(req.device)?;
                if !relay.begin_ticket_redemption() {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_TICKET,
                        "Ticket redemption is not available on this channel.",
                    ));
                }
                let outcome = state.access.redeem_channel_ticket(
                    &relay.device_id,
                    &req.ticket,
                    label.as_ref(),
                );
                relay.finish_ticket_redemption();
                match outcome {
                    TicketRedemptionOutcome::Trusted => {
                        if !relay.is_active_trusted(&state.access)
                            && !relay.upgrade_to_trusted(&state.access)
                        {
                            return Err(Trailer::error(
                                StatusCode::PermissionDenied,
                                DOMAIN_CODE_DEVICE_REVOKED,
                                "Device is revoked.",
                            ));
                        }
                        Ok(RedeemTicketResponse { trusted: true }.encode_to_vec())
                    }
                    TicketRedemptionOutcome::Invalid => Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_TICKET,
                        "Ticket is invalid or expired.",
                    )),
                    TicketRedemptionOutcome::Revoked => Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_DEVICE_REVOKED,
                        "Device is revoked.",
                    )),
                }
            }
        });
    }

    // DeviceAccessService/GetApprovalStatus
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    let relay = caller.require_relay_device()?;
                    let _req =
                        GetApprovalStatusRequest::decode(body.as_slice()).map_err(|err| {
                            invalid_request(format!("Invalid GetApprovalStatusRequest: {err}"))
                        })?;
                    let resp = match relay.poll_approval_status(&state.access) {
                        ApprovalPollStatus::Pending { expires_at_ms } => {
                            GetApprovalStatusResponse {
                                state: ApprovalState::Pending as i32,
                                expires_at_ms,
                            }
                        }
                        ApprovalPollStatus::Approved => GetApprovalStatusResponse {
                            state: ApprovalState::Approved as i32,
                            expires_at_ms: 0,
                        },
                        ApprovalPollStatus::Denied => GetApprovalStatusResponse {
                            state: ApprovalState::Denied as i32,
                            expires_at_ms: 0,
                        },
                        ApprovalPollStatus::Expired => GetApprovalStatusResponse {
                            state: ApprovalState::Expired as i32,
                            expires_at_ms: 0,
                        },
                    };
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    // DeviceAccessService/ListDevices
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_LIST_DEVICES, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let _req = ListDevicesRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid ListDevicesRequest: {err}")))?;
                if !state.access.store().is_trusted(&relay.device_id) {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    ));
                }
                let online = state.access.watch().online_device_ids();
                let devices = state
                    .access
                    .store()
                    .list_devices()
                    .into_iter()
                    .map(|d| map_device(d, &online))
                    .collect();
                let approvals = state
                    .access
                    .store()
                    .pending_approvals()
                    .into_iter()
                    .map(map_pending)
                    .collect();
                let policy = state.access.store().policy();
                Ok(ListDevicesResponse {
                    current_device_id: relay.device_id.clone(),
                    devices,
                    policy,
                    approvals,
                }
                .encode_to_vec())
            }
        });
    }

    // DeviceAccessService/SetPolicy
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_SET_POLICY, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let req = SetPolicyRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid SetPolicyRequest: {err}")))?;
                if !is_valid_policy(&req.policy) {
                    return Err(invalid_request("Policy must be 'trust' or 'approve'."));
                }
                if !relay.is_active_trusted(&state.access)
                    || !state.access.store().is_trusted(&relay.device_id)
                {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    ));
                }
                state
                    .access
                    .store()
                    .set_policy(&req.policy)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                Ok(SetPolicyResponse { policy: req.policy }.encode_to_vec())
            }
        });
    }

    // DeviceAccessService/ApproveDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_APPROVE_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let req = ApproveDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ApproveDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                if !relay.is_active_trusted(&state.access) {
                    return Err(Trailer::error(
                        StatusCode::Unauthenticated,
                        DOMAIN_CODE_SESSION_REQUIRED,
                        "Trusted device session required.",
                    ));
                }
                match state
                    .access
                    .decide_channel_approval(&relay.device_id, &req.device_id, true)
                    .await
                {
                    ApprovalDecisionResult::Decided => {
                        Ok(ApproveDeviceResponse { approved: true }.encode_to_vec())
                    }
                    ApprovalDecisionResult::ServiceUnavailable => Err(Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_SERVICE_UNAVAILABLE,
                        "Account Service is unavailable.",
                    )),
                    ApprovalDecisionResult::InvalidProof => Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    )),
                    ApprovalDecisionResult::UnknownRequest => Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_REQUEST,
                        "Pending approval request was not found.",
                    )),
                }
            }
        });
    }

    // DeviceAccessService/DenyDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_DENY_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let req = DenyDeviceRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid DenyDeviceRequest: {err}")))?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                if !relay.is_active_trusted(&state.access) {
                    return Err(Trailer::error(
                        StatusCode::Unauthenticated,
                        DOMAIN_CODE_SESSION_REQUIRED,
                        "Trusted device session required.",
                    ));
                }
                match state
                    .access
                    .decide_channel_approval(&relay.device_id, &req.device_id, false)
                    .await
                {
                    ApprovalDecisionResult::Decided => {
                        Ok(DenyDeviceResponse { denied: true }.encode_to_vec())
                    }
                    ApprovalDecisionResult::ServiceUnavailable => Err(Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_SERVICE_UNAVAILABLE,
                        "Account Service is unavailable.",
                    )),
                    ApprovalDecisionResult::InvalidProof => Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    )),
                    ApprovalDecisionResult::UnknownRequest => Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_REQUEST,
                        "Pending approval request was not found.",
                    )),
                }
            }
        });
    }

    // DeviceAccessService/ConfirmDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_CONFIRM_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let req = ConfirmDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ConfirmDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                if !state.access.store().is_trusted(&relay.device_id) {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    ));
                }
                let confirmed = state
                    .access
                    .store()
                    .confirm_device(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                if !confirmed {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_DEVICE,
                        "Device was not found.",
                    ));
                }
                Ok(ConfirmDeviceResponse { confirmed: true }.encode_to_vec())
            }
        });
    }

    // DeviceAccessService/RevokeDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_REVOKE_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_trusted_relay_device(&state.access)?;
                let req = RevokeDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RevokeDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                if !state.access.store().is_trusted(&relay.device_id) {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_INVALID_PROOF,
                        "Device is not trusted.",
                    ));
                }
                if req.device_id == relay.device_id {
                    return Err(Trailer::error(
                        StatusCode::FailedPrecondition,
                        DOMAIN_CODE_CURRENT_DEVICE,
                        "A device cannot revoke itself; use Logout instead.",
                    ));
                }
                state
                    .access
                    .revoke_device(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                Ok(RevokeDeviceResponse { revoked: true }.encode_to_vec())
            }
        });
    }

    // DeviceAccessService/Logout
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_DEVICE_ACCESS_LOGOUT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let relay = caller.require_relay_device()?;
                let _req = LogoutRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid LogoutRequest: {err}")))?;
                if !relay.logout(&state.access) {
                    return Err(Trailer::error(
                        StatusCode::Unauthenticated,
                        DOMAIN_CODE_SESSION_REQUIRED,
                        "Active session or pending approval required.",
                    ));
                }
                Ok(LogoutResponse { disconnected: true }.encode_to_vec())
            }
        });
    }
}

fn register_owner_access_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    // OwnerAccessService/ListOwnerDevices
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_LIST_DEVICES, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let _req = ListOwnerDevicesRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ListOwnerDevicesRequest: {err}"))
                })?;
                let online = state.access.watch().online_device_ids();
                let devices = state
                    .access
                    .store()
                    .list_devices()
                    .into_iter()
                    .map(|d| map_device(d, &online))
                    .collect();
                let approvals = state
                    .access
                    .store()
                    .pending_approvals()
                    .into_iter()
                    .map(map_pending)
                    .collect();
                let revoked = state
                    .access
                    .store()
                    .revoked_devices()
                    .into_iter()
                    .map(map_revoked)
                    .collect();
                let policy = state.access.store().policy();
                Ok(ListOwnerDevicesResponse {
                    policy,
                    approvals,
                    devices,
                    revoked,
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/SetOwnerPolicy
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_SET_POLICY, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = SetOwnerPolicyRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid SetOwnerPolicyRequest: {err}"))
                })?;
                if !is_valid_policy(&req.policy) {
                    return Err(invalid_request("Policy must be 'trust' or 'approve'."));
                }
                if req.policy == "approve" {
                    state
                        .access
                        .store()
                        .set_policy(&req.policy)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                    return Ok(SetOwnerPolicyResponse { policy: req.policy }.encode_to_vec());
                }
                let policy_imm = req.policy.clone();
                let policy_def = req.policy.clone();
                let state_imm = Arc::clone(&state);
                let state_def = Arc::clone(&state);
                state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Allow new devices automatically".to_owned(),
                            target: resolve_environment_name(),
                        },
                        move || async move {
                            state_imm
                                .access
                                .store()
                                .set_policy(&policy_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match state_def.access.store().set_policy(&policy_def) {
                                Ok(()) => ApprovalExecutionOutcome::Succeeded,
                                Err(_) => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                Ok(SetOwnerPolicyResponse { policy: req.policy }.encode_to_vec())
            }
        });
    }

    // OwnerAccessService/ApproveOwnerDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_APPROVE_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = ApproveOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ApproveOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let target = device_target_label(&state.access, &req.device_id);
                let apply_approve = |access: &AccessManager, r: &ApproveOwnerDeviceRequest| {
                    if r.has_expected_approval {
                        match access.store().pending_approval_link(&r.device_id) {
                            Some(pending)
                                if pending.code == r.expected_code
                                    && pending.expires_at_ms == r.expected_expires_at_ms =>
                            {
                                access
                                    .store()
                                    .approve(&r.device_id, Some(&pending.receipt_digest))
                            }
                            _ => Ok(false),
                        }
                    } else {
                        access.store().approve(&r.device_id, None)
                    }
                };
                let state_imm = Arc::clone(&state);
                let req_imm = req.clone();
                let state_def = Arc::clone(&state);
                let req_def = req;
                let applied = state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Approve new device".to_owned(),
                            target,
                        },
                        move || async move {
                            apply_approve(&state_imm.access, &req_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match apply_approve(&state_def.access, &req_def) {
                                Ok(true) => ApprovalExecutionOutcome::Succeeded,
                                _ => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                if !applied {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_REQUEST,
                        "Pending approval request was not found or expired.",
                    ));
                }
                Ok(ApproveOwnerDeviceResponse {
                    done: true,
                    policy: state.access.store().policy(),
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/DenyOwnerDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_DENY_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = DenyOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid DenyOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let target = device_target_label(&state.access, &req.device_id);
                let state_imm = Arc::clone(&state);
                let id_imm = req.device_id.clone();
                let state_def = Arc::clone(&state);
                let id_def = req.device_id;
                let applied = state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Decline new device".to_owned(),
                            target,
                        },
                        move || async move {
                            state_imm
                                .access
                                .store()
                                .deny(&id_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match state_def.access.store().deny(&id_def) {
                                Ok(true) => ApprovalExecutionOutcome::Succeeded,
                                _ => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                if !applied {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_REQUEST,
                        "Pending approval request was not found.",
                    ));
                }
                Ok(DenyOwnerDeviceResponse {
                    done: true,
                    policy: state.access.store().policy(),
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/ConfirmOwnerDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_CONFIRM_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = ConfirmOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ConfirmOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let target = device_target_label(&state.access, &req.device_id);
                let state_imm = Arc::clone(&state);
                let id_imm = req.device_id.clone();
                let state_def = Arc::clone(&state);
                let id_def = req.device_id;
                let applied = state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Confirm device".to_owned(),
                            target,
                        },
                        move || async move {
                            state_imm
                                .access
                                .store()
                                .confirm_device(&id_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match state_def.access.store().confirm_device(&id_def) {
                                Ok(true) => ApprovalExecutionOutcome::Succeeded,
                                _ => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                if !applied {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_DEVICE,
                        "Device was not found.",
                    ));
                }
                Ok(ConfirmOwnerDeviceResponse {
                    done: true,
                    policy: state.access.store().policy(),
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/RevokeOwnerDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_REVOKE_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = RevokeOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RevokeOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let target = device_target_label(&state.access, &req.device_id);
                let state_imm = Arc::clone(&state);
                let id_imm = req.device_id.clone();
                let state_def = Arc::clone(&state);
                let id_def = req.device_id;
                let applied = state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Revoke device access".to_owned(),
                            target,
                        },
                        move || async move {
                            state_imm
                                .access
                                .revoke_known_device(&id_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match state_def.access.revoke_known_device(&id_def) {
                                Ok(true) => ApprovalExecutionOutcome::Succeeded,
                                _ => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                if !applied {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_DEVICE,
                        "Device was not found.",
                    ));
                }
                Ok(RevokeOwnerDeviceResponse {
                    done: true,
                    policy: state.access.store().policy(),
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/RestoreOwnerDevice
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_RESTORE_DEVICE, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                let peer = caller.require_owner_peer()?;
                let req = RestoreOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RestoreOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let target = device_target_label(&state.access, &req.device_id);
                let state_imm = Arc::clone(&state);
                let id_imm = req.device_id.clone();
                let state_def = Arc::clone(&state);
                let id_def = req.device_id;
                let applied = state
                    .operation_approvals
                    .admit(
                        peer,
                        OperationApprovalFacts {
                            action: "Restore device access".to_owned(),
                            target,
                        },
                        move || async move {
                            state_imm
                                .access
                                .store()
                                .restore_device(&id_imm)
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))
                        },
                        move || async move {
                            match state_def.access.store().restore_device(&id_def) {
                                Ok(true) => ApprovalExecutionOutcome::Succeeded,
                                _ => ApprovalExecutionOutcome::Unavailable,
                            }
                        },
                    )
                    .await
                    .map_err(|adm| adm.into_trailer())??;
                if !applied {
                    return Err(Trailer::error(
                        StatusCode::NotFound,
                        DOMAIN_CODE_UNKNOWN_DEVICE,
                        "Revoked device was not found.",
                    ));
                }
                Ok(RestoreOwnerDeviceResponse {
                    done: true,
                    policy: state.access.store().policy(),
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/IssueTicket
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_ISSUE_TICKET, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let _req = IssueTicketRequest::decode(body.as_slice())
                    .map_err(|err| invalid_request(format!("Invalid IssueTicketRequest: {err}")))?;
                let (ticket, expires_at_ms) = state
                    .access
                    .store()
                    .issue_ticket()
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                let environment_id = state.environment_id();
                let fingerprint = state
                    .access
                    .environment_key_fingerprint_b64u(&environment_id);
                let computer = resolve_environment_name();
                Ok(IssueTicketResponse {
                    ticket,
                    expires_at_ms,
                    environment_id,
                    fingerprint,
                    computer,
                }
                .encode_to_vec())
            }
        });
    }

    // OwnerAccessService/GetTicketStatus
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_GET_TICKET_STATUS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = GetTicketStatusRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid GetTicketStatusRequest: {err}"))
                })?;
                if !is_valid_token(&req.ticket) {
                    return Err(invalid_request("Invalid AddDevice ticket."));
                }
                let resp = match state.access.store().ticket_status(&req.ticket) {
                    TicketPollStatus::Waiting { expires_at_ms } => GetTicketStatusResponse {
                        state: TicketState::Waiting as i32,
                        expires_at_ms,
                        device_name: String::new(),
                        has_device_name: false,
                        device_kind: String::new(),
                        has_device_kind: false,
                    },
                    TicketPollStatus::Redeemed {
                        device_name,
                        device_kind,
                    } => GetTicketStatusResponse {
                        state: TicketState::Redeemed as i32,
                        expires_at_ms: 0,
                        has_device_name: device_name.is_some(),
                        device_name: device_name.unwrap_or_default(),
                        has_device_kind: device_kind.is_some(),
                        device_kind: device_kind.unwrap_or_default(),
                    },
                    TicketPollStatus::Expired => GetTicketStatusResponse {
                        state: TicketState::Expired as i32,
                        expires_at_ms: 0,
                        device_name: String::new(),
                        has_device_name: false,
                        device_kind: String::new(),
                        has_device_kind: false,
                    },
                };
                Ok(resp.encode_to_vec())
            }
        });
    }

    // OwnerAccessService/CancelTicket
    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(METHOD_OWNER_ACCESS_CANCEL_TICKET, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_owner_access()?;
                let req = CancelTicketRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid CancelTicketRequest: {err}"))
                })?;
                if !is_valid_token(&req.ticket) {
                    return Err(invalid_request("Invalid AddDevice ticket."));
                }
                state
                    .access
                    .store()
                    .cancel_ticket(&req.ticket)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
                Ok(CancelTicketResponse { done: true }.encode_to_vec())
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};
    use sigo_channel::carrier::memory_carrier_pair;
    use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner};
    use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_protocol::access::v1::{
        CancelTicketRequest, CancelTicketResponse, DeviceLabel, GetTicketStatusRequest,
        GetTicketStatusResponse, IssueTicketRequest, IssueTicketResponse, ListDevicesRequest,
        ListDevicesResponse, RedeemTicketRequest, RedeemTicketResponse, TicketState,
    };
    use sigo_protocol::{
        DOMAIN_CODE_DEVICE_ONLY, DOMAIN_CODE_DEVICE_REVOKED, DOMAIN_CODE_INVALID_REQUEST,
        DOMAIN_CODE_INVALID_TICKET, DOMAIN_CODE_OWNER_ONLY, METHOD_DEVICE_ACCESS_LIST_DEVICES,
        METHOD_DEVICE_ACCESS_REDEEM_TICKET, METHOD_OWNER_ACCESS_CANCEL_TICKET,
        METHOD_OWNER_ACCESS_GET_TICKET_STATUS, METHOD_OWNER_ACCESS_ISSUE_TICKET,
    };
    use sigo_rpc::{RpcClient, RpcError, StatusCode};
    use sigo_service_client::relay::RELAY_V2_MAX_FRAME;
    use sigo_service_client::signing::EnvironmentSigner;
    use tokio::sync::watch;
    use uuid::Uuid;

    use crate::access::AccessManager;
    use crate::core_probe::CoreConfig;
    use crate::paths::ensure_private_socket_dir;
    use crate::peer::PeerCredentials;
    use crate::relay_link::RelayState;
    use crate::relay_responder::{
        LOCAL_CHANNEL_FRAME_BYTES, accept_relay_channel, identify_channel_device,
        load_or_rotate_channel_keys, serve_mux_session,
    };
    use crate::rpc_server::DaemonRpcState;
    use crate::streams::TerminalStreamManager;
    use crate::supervisor::SupervisionRegistry;

    fn make_rpc_state(state_dir: &Path, env_id: &str) -> Arc<DaemonRpcState> {
        let core_config = CoreConfig {
            source: sigo_protocol::environment::v1::CoreSourceKind::Scanned,
            sockets: vec![],
        };
        let streams = TerminalStreamManager::new(state_dir.to_path_buf(), core_config.clone());
        let agents = crate::agents::projection::AgentProjectionManager::new(
            state_dir.to_path_buf(),
            core_config.clone(),
            streams.clone(),
        );
        let marks = crate::agents::inbox_store::InboxMarksStore::new(
            state_dir,
            env_id.to_owned(),
            SupervisionRegistry::new(),
        );
        let inbox = crate::agents::inbox_service::InboxService::new(agents.clone(), marks.clone());
        let access = AccessManager::new(state_dir.to_path_buf());
        let notifications = crate::notifications::NotificationsManager::new(
            state_dir.to_path_buf(),
            agents.clone(),
            marks,
            access.clone(),
            streams.clone(),
            crate::notifications::handoff::DesktopHandoffTracker::new(
                env_id.to_owned(),
                agents.clone(),
                streams.clone(),
            ),
        );
        let layout = crate::layout::LayoutManager::new(streams.clone(), agents.clone());
        let terminal_directory = crate::terminal_directory::TerminalDirectoryManager::new(
            streams.clone(),
            layout.clone(),
        );
        let worktree = crate::worktree::WorktreeManager::new(
            state_dir.to_path_buf(),
            streams.clone(),
            agents.clone(),
            layout.clone(),
        );
        Arc::new(DaemonRpcState {
            state_dir: state_dir.to_path_buf(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            pid: 1,
            started_at_ms: 1000,
            features: vec!["access".to_owned()],
            workbench_origin: "http://127.0.0.1:1".to_owned(),
            core_config,
            relay_state: RelayState::new(),
            supervision: SupervisionRegistry::new(),
            access,
            files: crate::files::FilesManager::new(),
            streams: streams.clone(),
            agents,
            inbox,
            operation_approvals: crate::operation_approvals::OperationApprovals::new(
                state_dir.to_path_buf(),
                streams,
                tokio::sync::watch::channel(false).1,
            ),
            notifications,
            layout,
            terminal_directory,
            worktree,
            workspace_replica: crate::workspace_replica::WorkspaceReplicaManager::new(
                state_dir.to_path_buf(),
                None,
            ),
            runtime: crate::runtime_supervisor::RuntimeSupervisor::new(
                crate::runtime_supervisor::RuntimeSupervisorConfig::from_env(
                    state_dir.to_path_buf(),
                    env_id.to_owned(),
                ),
                SupervisionRegistry::new(),
            ),
            restart_tx: None,
            allow_remote_writes: false,
            claude_home: crate::conversations::rpc::resolve_claude_home(),
        })
    }

    #[tokio::test]
    async fn owner_ticket_issue_status_cancel_and_relay_redemption_end_to_end() {
        let state_dir = PathBuf::from("/tmp").join(format!(
            "sigo-ticket-rpc-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&state_dir).unwrap();
        let env_id = Uuid::new_v4().to_string();
        let identity = Arc::new(EnvironmentSigner::generate().unwrap());
        let expected_fp = URL_SAFE_NO_PAD.encode(Sha256::digest(identity.public_key_bytes()));

        // Persist environment.id and relay_identity to verify QR payload field parity.
        {
            let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
            conn.execute_batch(
                "CREATE TABLE environment (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL);
                 CREATE TABLE relay_identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), secret BLOB NOT NULL, public TEXT NOT NULL);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO environment (singleton, id) VALUES (1, ?1)",
                params![env_id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
                params![
                    identity.pkcs8_der().expose_secret(),
                    identity.public_key_b64u()
                ],
            )
            .unwrap();
        }
        let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &identity).unwrap();
        let rpc_state = make_rpc_state(&state_dir, &env_id);

        // 1. Open Local owner mux session.
        let (owner_client_carrier, owner_server_carrier) =
            memory_carrier_pair(LOCAL_CHANNEL_FRAME_BYTES);
        let (owner_disc_tx, owner_disc_rx) = watch::channel(false);
        let owner_server_task = tokio::spawn(serve_mux_session(
            MuxSession::open_local(
                owner_server_carrier,
                SessionRole::Responder,
                SessionOptions::default(),
            ),
            Arc::clone(&rpc_state),
            PeerCredentials::loopback_owner(0),
            owner_disc_rx,
        ));
        let owner_session = MuxSession::open_local(
            owner_client_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let owner_rpc = RpcClient::new(owner_session.clone());

        // Local owner cannot call DeviceAccessService/RedeemTicket (`device_only`).
        let device_only_err = owner_rpc
            .unary::<RedeemTicketRequest, RedeemTicketResponse>(
                METHOD_DEVICE_ACCESS_REDEEM_TICKET,
                &RedeemTicketRequest {
                    ticket: "A".repeat(43),
                    device: None,
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            device_only_err,
            RpcError::Status { status, domain_code, .. }
                if status == StatusCode::PermissionDenied as i32
                    && domain_code == DOMAIN_CODE_DEVICE_ONLY
        ));

        // Issue -> Waiting -> Cancel -> Expired, plus invalid ticket -> InvalidArgument.
        let cancelled_ticket: IssueTicketResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_ISSUE_TICKET,
                &IssueTicketRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(cancelled_ticket.ticket.len(), 43);
        assert_eq!(cancelled_ticket.environment_id, env_id);
        assert_eq!(cancelled_ticket.fingerprint, expected_fp);
        assert!(!cancelled_ticket.computer.is_empty());
        assert!(cancelled_ticket.computer.chars().count() <= 64);

        let waiting: GetTicketStatusResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
                &GetTicketStatusRequest {
                    ticket: cancelled_ticket.ticket.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(waiting.state, TicketState::Waiting as i32);
        assert_eq!(waiting.expires_at_ms, cancelled_ticket.expires_at_ms);

        let cancelled: CancelTicketResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_CANCEL_TICKET,
                &CancelTicketRequest {
                    ticket: cancelled_ticket.ticket.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert!(cancelled.done);

        let expired: GetTicketStatusResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
                &GetTicketStatusRequest {
                    ticket: cancelled_ticket.ticket.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(expired.state, TicketState::Expired as i32);

        let bad_ticket_err = owner_rpc
            .unary::<GetTicketStatusRequest, GetTicketStatusResponse>(
                METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
                &GetTicketStatusRequest {
                    ticket: "x".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            bad_ticket_err,
            RpcError::Status { status, domain_code, .. }
                if status == StatusCode::InvalidArgument as i32
                    && domain_code == DOMAIN_CODE_INVALID_REQUEST
        ));

        // 2. Issue a fresh ticket; untrusted Relay device redeems it over Noise NK mux.
        let issued: IssueTicketResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_ISSUE_TICKET,
                &IssueTicketRequest {},
                Default::default(),
            )
            .await
            .unwrap();

        let (phone1_client, phone1_server) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (relay_disc_tx, relay_disc_rx) = watch::channel(false);
        let phone1_task = tokio::spawn(accept_relay_channel(
            phone1_server,
            Arc::clone(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            relay_disc_rx.clone(),
        ));
        let phone1_signer = AwsLcDeviceSigner::generate().unwrap();
        let phone1_id = identify_channel_device(&phone1_signer.public_key());
        let mut init_cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            phone1_signer,
        );
        init_cfg.request_certificate_refresh = true;
        let phone1_session =
            MuxSession::open_initiator(phone1_client, init_cfg, SessionOptions::default())
                .await
                .unwrap();
        assert_eq!(phone1_session.reply(), br#"{"status":"untrusted"}"#);
        let phone1_rpc = RpcClient::new(phone1_session.clone());

        // Remote Relay device cannot call OwnerAccessService/{Issue,GetTicketStatus,Cancel}.
        for method in [
            METHOD_OWNER_ACCESS_ISSUE_TICKET,
            METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
            METHOD_OWNER_ACCESS_CANCEL_TICKET,
        ] {
            let owner_only = phone1_rpc
                .unary::<IssueTicketRequest, IssueTicketResponse>(
                    method,
                    &IssueTicketRequest {},
                    Default::default(),
                )
                .await
                .unwrap_err();
            assert!(matches!(
                owner_only,
                RpcError::Status { status, domain_code, .. }
                    if status == StatusCode::PermissionDenied as i32
                        && domain_code == DOMAIN_CODE_OWNER_ONLY
            ));
        }

        // Redeem ticket on live untrusted channel -> immediately upgrades channel to Trusted!
        let cjk_phone_name = "\u{5C0F}\u{660E}\u{7684} iPhone";
        let redeemed: RedeemTicketResponse = phone1_rpc
            .unary(
                METHOD_DEVICE_ACCESS_REDEEM_TICKET,
                &RedeemTicketRequest {
                    ticket: issued.ticket.clone(),
                    device: Some(DeviceLabel {
                        name: cjk_phone_name.to_owned(),
                        kind: "phone".to_owned(),
                    }),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert!(redeemed.trusted);

        // Immediately usable as a Trusted device on the SAME live channel without reconnecting!
        let devices: ListDevicesResponse = phone1_rpc
            .unary(
                METHOD_DEVICE_ACCESS_LIST_DEVICES,
                &ListDevicesRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(devices.current_device_id, phone1_id);
        assert_eq!(devices.devices.len(), 1);
        assert_eq!(devices.devices[0].name, cjk_phone_name);
        assert_eq!(devices.devices[0].added_via, "ticket");
        assert!(devices.devices[0].confirmed);
        assert!(devices.devices[0].online);

        // Owner polls ticket status -> Redeemed with CJK name and kind.
        let status: GetTicketStatusResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
                &GetTicketStatusRequest {
                    ticket: issued.ticket.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(status.state, TicketState::Redeemed as i32);
        assert!(status.has_device_name);
        assert_eq!(status.device_name, cjk_phone_name);
        assert!(status.has_device_kind);
        assert_eq!(status.device_kind, "phone");

        // 3. Second device redeeming the same spent ticket -> PERMISSION_DENIED + invalid_ticket;
        //    and if revoked mid-session before redeeming a fresh ticket -> device_revoked without consuming it!
        let fresh: IssueTicketResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_ISSUE_TICKET,
                &IssueTicketRequest {},
                Default::default(),
            )
            .await
            .unwrap();

        let (phone2_client, phone2_server) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let phone2_task = tokio::spawn(accept_relay_channel(
            phone2_server,
            Arc::clone(&rpc_state),
            env_id.clone(),
            Arc::clone(&identity),
            relay_disc_rx.clone(),
        ));
        let phone2_signer = AwsLcDeviceSigner::generate().unwrap();
        let phone2_id = identify_channel_device(&phone2_signer.public_key());
        let mut init_cfg2 = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            phone2_signer,
        );
        init_cfg2.request_certificate_refresh = true;
        let phone2_session =
            MuxSession::open_initiator(phone2_client, init_cfg2, SessionOptions::default())
                .await
                .unwrap();
        let phone2_rpc = RpcClient::new(phone2_session.clone());

        let replay_err = phone2_rpc
            .unary::<RedeemTicketRequest, RedeemTicketResponse>(
                METHOD_DEVICE_ACCESS_REDEEM_TICKET,
                &RedeemTicketRequest {
                    ticket: issued.ticket.clone(),
                    device: None,
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            replay_err,
            RpcError::Status { status, domain_code, .. }
                if status == StatusCode::PermissionDenied as i32
                    && domain_code == DOMAIN_CODE_INVALID_TICKET
        ));

        // Revoke phone2 after handshake and try redeeming fresh ticket -> device_revoked, ticket stays waiting!
        rpc_state.access.revoke_device(&phone2_id).unwrap();
        let revoked_err = phone2_rpc
            .unary::<RedeemTicketRequest, RedeemTicketResponse>(
                METHOD_DEVICE_ACCESS_REDEEM_TICKET,
                &RedeemTicketRequest {
                    ticket: fresh.ticket.clone(),
                    device: None,
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            revoked_err,
            RpcError::Status { status, domain_code, .. }
                if status == StatusCode::PermissionDenied as i32
                    && domain_code == DOMAIN_CODE_DEVICE_REVOKED
        ));
        let still_waiting: GetTicketStatusResponse = owner_rpc
            .unary(
                METHOD_OWNER_ACCESS_GET_TICKET_STATUS,
                &GetTicketStatusRequest {
                    ticket: fresh.ticket,
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(still_waiting.state, TicketState::Waiting as i32);

        // Revoking phone1 immediately tears down its ticket-upgraded live Relay session.
        assert!(rpc_state.access.revoke_known_device(&phone1_id).unwrap());
        tokio::time::timeout(Duration::from_secs(1), phone1_session.closed())
            .await
            .expect("ticket-upgraded session must close immediately on revocation");
        let _ = tokio::time::timeout(Duration::from_secs(1), phone1_task)
            .await
            .unwrap();

        let _ = relay_disc_tx.send(true);
        let _ = owner_disc_tx.send(true);
        let _ = phone2_task.await;
        let _ = owner_server_task.await;
        let _ = fs::remove_dir_all(&state_dir);
    }
}

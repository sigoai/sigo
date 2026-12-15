//! Protobuf RPC handlers for `sigo.access.v1.DeviceAccessService` and `sigo.access.v1.OwnerAccessService`.

use std::collections::HashSet;
use std::sync::Arc;

use prost::Message;
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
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

use crate::access::grant::{
    MAX_GRANT_LEN, ValidatedDeviceLabel, is_valid_device_id, is_valid_policy, is_valid_token,
    validate_device_label,
};
use crate::access::store::{
    ApprovalPollStatus, StoredDevice, StoredPendingApproval, StoredRevokedDevice, TicketPollStatus,
    TicketRedemptionOutcome,
};
use crate::access::{ApprovalDecisionResult, ChannelGrantResult, SessionCaller};
use crate::rpc_server::DaemonRpcState;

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

fn local_computer_name() -> String {
    if let Ok(name) = std::env::var("SIGO_COMPUTER_NAME")
        && !name.trim().is_empty()
    {
        return name.trim().to_owned();
    }
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: `buf` is valid writable memory of length `buf.len()`.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            if let Ok(host) = std::str::from_utf8(&buf[..end]) {
                let trimmed = host.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_owned();
                }
            }
        }
    }
    "This computer".to_owned()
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
                caller.require_owner_access()?;
                let req = SetOwnerPolicyRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid SetOwnerPolicyRequest: {err}"))
                })?;
                if !is_valid_policy(&req.policy) {
                    return Err(invalid_request("Policy must be 'trust' or 'approve'."));
                }
                state
                    .access
                    .store()
                    .set_policy(&req.policy)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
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
                caller.require_owner_access()?;
                let req = ApproveOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ApproveOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let applied = if req.has_expected_approval {
                    match state.access.store().pending_approval_link(&req.device_id) {
                        Some(pending)
                            if pending.code == req.expected_code
                                && pending.expires_at_ms == req.expected_expires_at_ms =>
                        {
                            state
                                .access
                                .store()
                                .approve(&req.device_id, Some(&pending.receipt_digest))
                                .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?
                        }
                        _ => false,
                    }
                } else {
                    state
                        .access
                        .store()
                        .approve(&req.device_id, None)
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?
                };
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
                caller.require_owner_access()?;
                let req = DenyOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid DenyOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let applied = state
                    .access
                    .store()
                    .deny(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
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
                caller.require_owner_access()?;
                let req = ConfirmOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid ConfirmOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let applied = state
                    .access
                    .store()
                    .confirm_device(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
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
                caller.require_owner_access()?;
                let req = RevokeOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RevokeOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let applied = state
                    .access
                    .revoke_known_device(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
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
                caller.require_owner_access()?;
                let req = RestoreOwnerDeviceRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request(format!("Invalid RestoreOwnerDeviceRequest: {err}"))
                })?;
                if !is_valid_device_id(&req.device_id) {
                    return Err(invalid_request("Invalid device ID."));
                }
                let applied = state
                    .access
                    .store()
                    .restore_device(&req.device_id)
                    .map_err(|err| Trailer::error(StatusCode::Internal, "", err))?;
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
                let computer = local_computer_name();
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

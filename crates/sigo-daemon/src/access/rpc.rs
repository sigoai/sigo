//! `sigo.access.v1.DeviceAccessService` and `sigo.access.v1.OwnerAccessService`.

use std::collections::HashSet;
use std::sync::Arc;

use sigo_protocol::access::v1::{
    AddDeviceCodeState, ApprovalState, ApproveDeviceRequest, ApproveDeviceResponse,
    ApproveOwnerDeviceRequest, ApproveOwnerDeviceResponse, CancelAddDeviceCodeRequest,
    CancelAddDeviceCodeResponse, ConfirmDeviceRequest, ConfirmDeviceResponse,
    ConfirmOwnerDeviceRequest, ConfirmOwnerDeviceResponse, DenyDeviceRequest, DenyDeviceResponse,
    DenyOwnerDeviceRequest, DenyOwnerDeviceResponse, DeviceAccessService, DeviceLabel,
    GetAddDeviceCodeStatusRequest, GetAddDeviceCodeStatusResponse, GetApprovalStatusRequest,
    GetApprovalStatusResponse, IssueAddDeviceCodeRequest, IssueAddDeviceCodeResponse,
    ListDevicesRequest, ListDevicesResponse, ListOwnerDevicesRequest, ListOwnerDevicesResponse,
    LogoutRequest, LogoutResponse, OwnerAccessService, PendingApproval, RedeemAddDeviceCodeRequest,
    RedeemAddDeviceCodeResponse, RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse,
    RestoreOwnerDeviceRequest, RestoreOwnerDeviceResponse, RevokeDeviceRequest,
    RevokeDeviceResponse, RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse, RevokedDevice,
    SetOwnerPolicyRequest, SetOwnerPolicyResponse, SetPolicyRequest, SetPolicyResponse,
    TrustedDevice,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::DomainError;
use sigo_types::error::codes;

use crate::access::grant::{
    MAX_GRANT_LEN, ValidatedDeviceLabel, is_valid_device_id, is_valid_policy, is_valid_token,
    validate_device_label,
};
use crate::access::store::{
    AccessStoreError, ApprovalPollStatus, StoredDevice, StoredPendingApproval, StoredRevokedDevice,
    TicketPollStatus, TicketRedemptionOutcome,
};
use crate::access::{AccessManager, ApprovalDecisionResult, ChannelGrantResult};
use crate::account_link::resolve_environment_name;
use crate::operation_approvals::{ApprovalExecutionOutcome, OperationApprovalFacts};
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, RelayDeviceCtx, TrustedRelayCtx};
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
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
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

fn trusted_devices(access: &AccessManager) -> Vec<TrustedDevice> {
    let online = access.watch().online_device_ids();
    let devices = access.store().list_devices();
    devices
        .into_iter()
        .map(|device| map_device(device, &online))
        .collect()
}

fn pending_approvals(access: &AccessManager) -> Vec<PendingApproval> {
    let approvals = access.store().pending_approvals();
    approvals.into_iter().map(map_pending).collect()
}

fn require_device_id(device_id: &str) -> Result<(), Trailer> {
    if is_valid_device_id(device_id) {
        Ok(())
    } else {
        Err(invalid_request("Invalid device ID."))
    }
}

fn require_policy(policy: &str) -> Result<(), Trailer> {
    if is_valid_policy(policy) {
        Ok(())
    } else {
        Err(invalid_request("Policy must be 'trust' or 'approve'."))
    }
}

fn require_ticket(ticket: &str) -> Result<(), Trailer> {
    if is_valid_token(ticket) {
        Ok(())
    } else {
        Err(invalid_request("Invalid AddDevice ticket."))
    }
}

fn internal(error: AccessStoreError) -> Trailer {
    DomainError::from(error).into()
}

fn device_revoked(message: &str) -> Trailer {
    Trailer::error(StatusCode::PermissionDenied, codes::DEVICE_REVOKED, message)
}

fn invalid_ticket(message: &str) -> Trailer {
    Trailer::error(StatusCode::PermissionDenied, codes::INVALID_TICKET, message)
}

fn not_found(domain_code: &str, message: &str) -> Trailer {
    Trailer::error(StatusCode::NotFound, domain_code, message)
}

/// What a trusted or enrolling device may do over its Relay channel.
pub struct DeviceAccess {
    state: Arc<DaemonRpcState>,
}

impl DeviceAccess {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }

    /// Approves or denies a pending request on behalf of the calling device.
    async fn decide(
        &self,
        caller: &TrustedRelayCtx,
        device_id: &str,
        approve: bool,
    ) -> Result<(), Trailer> {
        require_device_id(device_id)?;
        match self
            .state
            .access
            .decide_channel_approval(&caller.device().device_id, device_id, approve)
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
        let access = &self.state.access;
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
            .redeem_channel_grant(super::ChannelGrantRedemption {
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
        let relay = caller.device();
        let access = &self.state.access;
        require_ticket(&request.code)?;
        let label = parse_optional_label(request.device)?;
        if !relay.begin_ticket_redemption() {
            return Err(invalid_ticket(
                "Add-device code redemption is not available on this channel.",
            ));
        }
        let outcome = access.redeem_channel_ticket(&relay.device_id, &request.code, label.as_ref());
        relay.finish_ticket_redemption();
        match outcome {
            TicketRedemptionOutcome::Trusted => {
                if !relay.is_active_trusted(access) && !relay.upgrade_to_trusted(access) {
                    return Err(device_revoked("Device is revoked."));
                }
                Ok(RedeemAddDeviceCodeResponse { trusted: true })
            }
            TicketRedemptionOutcome::Invalid => {
                Err(invalid_ticket("Add-device code is invalid or expired."))
            }
            TicketRedemptionOutcome::Revoked => Err(device_revoked("Device is revoked.")),
        }
    }

    async fn get_approval_status(
        &self,
        caller: RelayDeviceCtx,
        _request: GetApprovalStatusRequest,
    ) -> Result<GetApprovalStatusResponse, Trailer> {
        let (state, expires_at_ms) = match caller.device().poll_approval_status(&self.state.access)
        {
            ApprovalPollStatus::Pending { expires_at_ms } => {
                (ApprovalState::Pending, expires_at_ms)
            }
            ApprovalPollStatus::Approved => (ApprovalState::Approved, 0),
            ApprovalPollStatus::Denied => (ApprovalState::Denied, 0),
            ApprovalPollStatus::Expired => (ApprovalState::Expired, 0),
        };
        Ok(GetApprovalStatusResponse {
            state: state as i32,
            expires_at_ms,
        })
    }

    async fn list_devices(
        &self,
        caller: TrustedRelayCtx,
        _request: ListDevicesRequest,
    ) -> Result<ListDevicesResponse, Trailer> {
        let access = &self.state.access;
        Ok(ListDevicesResponse {
            current_device_id: caller.device().device_id.clone(),
            devices: trusted_devices(access),
            policy: access.store().policy(),
            approvals: pending_approvals(access),
        })
    }

    async fn set_policy(
        &self,
        _caller: TrustedRelayCtx,
        request: SetPolicyRequest,
    ) -> Result<SetPolicyResponse, Trailer> {
        require_policy(&request.policy)?;
        self.state
            .access
            .store()
            .set_policy(&request.policy)
            .map_err(internal)?;
        Ok(SetPolicyResponse {
            policy: request.policy,
        })
    }

    async fn approve_device(
        &self,
        caller: TrustedRelayCtx,
        request: ApproveDeviceRequest,
    ) -> Result<ApproveDeviceResponse, Trailer> {
        self.decide(&caller, &request.device_id, true).await?;
        Ok(ApproveDeviceResponse { approved: true })
    }

    async fn deny_device(
        &self,
        caller: TrustedRelayCtx,
        request: DenyDeviceRequest,
    ) -> Result<DenyDeviceResponse, Trailer> {
        self.decide(&caller, &request.device_id, false).await?;
        Ok(DenyDeviceResponse { denied: true })
    }

    async fn confirm_device(
        &self,
        _caller: TrustedRelayCtx,
        request: ConfirmDeviceRequest,
    ) -> Result<ConfirmDeviceResponse, Trailer> {
        require_device_id(&request.device_id)?;
        let confirmed = self
            .state
            .access
            .store()
            .confirm_device(&request.device_id)
            .map_err(internal)?;
        if !confirmed {
            return Err(not_found(codes::UNKNOWN_DEVICE, "Device was not found."));
        }
        Ok(ConfirmDeviceResponse { confirmed: true })
    }

    async fn revoke_device(
        &self,
        caller: TrustedRelayCtx,
        request: RevokeDeviceRequest,
    ) -> Result<RevokeDeviceResponse, Trailer> {
        require_device_id(&request.device_id)?;
        if request.device_id == caller.device().device_id {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::CURRENT_DEVICE,
                "A device cannot revoke itself; use Logout instead.",
            ));
        }
        self.state
            .access
            .revoke_device(&request.device_id)
            .map_err(internal)?;
        Ok(RevokeDeviceResponse { revoked: true })
    }

    async fn logout(
        &self,
        caller: RelayDeviceCtx,
        _request: LogoutRequest,
    ) -> Result<LogoutResponse, Trailer> {
        if !caller.device().logout(&self.state.access) {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                codes::SESSION_REQUIRED,
                "Active session or pending approval required.",
            ));
        }
        Ok(LogoutResponse { disconnected: true })
    }
}

/// One change to the Access store. `Ok(false)` means that its target does not exist.
type AccessChange = Arc<dyn Fn(&AccessManager) -> Result<bool, AccessStoreError> + Send + Sync>;

/// What the local owner may do from the CLI, Desktop, or the Local workbench.
pub struct OwnerAccess {
    state: Arc<DaemonRpcState>,
}

impl OwnerAccess {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }

    /// Applies `change` now, or after its Operation approval when an Agent asks for it.
    async fn admit(
        &self,
        caller: &LocalOwnerCtx,
        action: &str,
        target: String,
        change: AccessChange,
    ) -> Result<bool, Trailer> {
        let now = Arc::clone(&self.state);
        let later = Arc::clone(&self.state);
        let deferred = Arc::clone(&change);
        self.state
            .operation_approvals
            .admit(
                caller.peer(),
                OperationApprovalFacts {
                    action: action.to_owned(),
                    target,
                },
                move || async move { change(&now.access).map_err(internal) },
                move || async move {
                    match deferred(&later.access) {
                        Ok(true) => ApprovalExecutionOutcome::Succeeded,
                        _ => ApprovalExecutionOutcome::Unavailable,
                    }
                },
            )
            .await
            .map_err(|admission| admission.into_trailer())?
    }

    /// Admits a change to one device and returns the policy to report. `missing` is the error when
    /// the device does not exist.
    async fn change_device(
        &self,
        caller: &LocalOwnerCtx,
        action: &str,
        device_id: &str,
        missing: (&str, &str),
        change: AccessChange,
    ) -> Result<String, Trailer> {
        require_device_id(device_id)?;
        let target = device_target_label(&self.state.access, device_id);
        if !self.admit(caller, action, target, change).await? {
            return Err(not_found(missing.0, missing.1));
        }
        Ok(self.state.access.store().policy())
    }
}

/// Approves a pending device. With an expected approval, only the request that the owner saw counts.
fn approve_pending(
    access: &AccessManager,
    request: &ApproveOwnerDeviceRequest,
) -> Result<bool, AccessStoreError> {
    let store = access.store();
    if !request.has_expected_approval {
        return store.approve(&request.device_id, None);
    }
    match store.pending_approval_link(&request.device_id) {
        Some(pending)
            if pending.code == request.expected_code
                && pending.expires_at_ms == request.expected_expires_at_ms =>
        {
            store.approve(&request.device_id, Some(&pending.receipt_digest))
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
        let access = &self.state.access;
        let revoked = access.store().revoked_devices();
        Ok(ListOwnerDevicesResponse {
            policy: access.store().policy(),
            approvals: pending_approvals(access),
            devices: trusted_devices(access),
            revoked: revoked.into_iter().map(map_revoked).collect(),
        })
    }

    async fn set_owner_policy(
        &self,
        caller: LocalOwnerCtx,
        request: SetOwnerPolicyRequest,
    ) -> Result<SetOwnerPolicyResponse, Trailer> {
        let policy = request.policy;
        require_policy(&policy)?;
        if policy == "approve" {
            // The stricter policy needs no approval.
            self.state
                .access
                .store()
                .set_policy(&policy)
                .map_err(internal)?;
            return Ok(SetOwnerPolicyResponse { policy });
        }
        let applied = policy.clone();
        self.admit(
            &caller,
            "Allow new devices automatically",
            resolve_environment_name(),
            Arc::new(move |access| access.store().set_policy(&applied).map(|()| true)),
        )
        .await?;
        Ok(SetOwnerPolicyResponse { policy })
    }

    async fn approve_owner_device(
        &self,
        caller: LocalOwnerCtx,
        request: ApproveOwnerDeviceRequest,
    ) -> Result<ApproveOwnerDeviceResponse, Trailer> {
        let device_id = request.device_id.clone();
        let policy = self
            .change_device(
                &caller,
                "Approve new device",
                &device_id,
                (
                    codes::UNKNOWN_REQUEST,
                    "Pending approval request was not found or expired.",
                ),
                Arc::new(move |access| approve_pending(access, &request)),
            )
            .await?;
        Ok(ApproveOwnerDeviceResponse { done: true, policy })
    }

    async fn deny_owner_device(
        &self,
        caller: LocalOwnerCtx,
        DenyOwnerDeviceRequest { device_id }: DenyOwnerDeviceRequest,
    ) -> Result<DenyOwnerDeviceResponse, Trailer> {
        let denied = device_id.clone();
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
        let confirmed = device_id.clone();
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
        let revoked = device_id.clone();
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
        let restored = device_id.clone();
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
        let access = &self.state.access;
        let (code, expires_at_ms) = access.store().issue_ticket().map_err(internal)?;
        let environment_id = self.state.environment_id();
        Ok(IssueAddDeviceCodeResponse {
            code,
            expires_at_ms,
            fingerprint: access.environment_key_fingerprint_b64u(&environment_id),
            environment_id,
            environment_name: resolve_environment_name(),
        })
    }

    async fn get_add_device_code_status(
        &self,
        _caller: LocalOwnerCtx,
        request: GetAddDeviceCodeStatusRequest,
    ) -> Result<GetAddDeviceCodeStatusResponse, Trailer> {
        require_ticket(&request.code)?;
        Ok(
            match self.state.access.store().ticket_status(&request.code) {
                TicketPollStatus::Waiting { expires_at_ms } => GetAddDeviceCodeStatusResponse {
                    state: AddDeviceCodeState::Waiting as i32,
                    expires_at_ms,
                    ..Default::default()
                },
                TicketPollStatus::Redeemed {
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
                TicketPollStatus::Expired => GetAddDeviceCodeStatusResponse {
                    state: AddDeviceCodeState::Expired as i32,
                    ..Default::default()
                },
            },
        )
    }

    async fn cancel_add_device_code(
        &self,
        _caller: LocalOwnerCtx,
        request: CancelAddDeviceCodeRequest,
    ) -> Result<CancelAddDeviceCodeResponse, Trailer> {
        require_ticket(&request.code)?;
        self.state
            .access
            .store()
            .cancel_ticket(&request.code)
            .map_err(internal)?;
        Ok(CancelAddDeviceCodeResponse { done: true })
    }
}

#[cfg(test)]
pub(crate) mod tests {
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
        AddDeviceCodeState, CancelAddDeviceCodeRequest, CancelAddDeviceCodeResponse, DeviceLabel,
        GetAddDeviceCodeStatusRequest, GetAddDeviceCodeStatusResponse, IssueAddDeviceCodeRequest,
        IssueAddDeviceCodeResponse, ListDevicesRequest, ListDevicesResponse,
        RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse, device_access_service,
        owner_access_service,
    };
    use sigo_rpc::{RpcClient, RpcError, StatusCode};
    use sigo_service_client::relay::RELAY_V2_MAX_FRAME;
    use sigo_service_client::signing::EnvironmentSigner;
    use sigo_types::error::codes;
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
    use crate::rpc_router::DaemonRouter;
    use crate::rpc_server::DaemonRpcState;
    use crate::streams::TerminalStreamManager;
    use crate::supervisor::SupervisionRegistry;

    pub(crate) fn make_rpc_state(state_dir: &Path, env_id: &str) -> Arc<DaemonRpcState> {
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
        let router = DaemonRouter::new(make_rpc_state(&state_dir, &env_id));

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
            Arc::clone(&router),
            PeerCredentials::loopback_owner(0),
            owner_disc_rx,
        ));
        let owner_session = MuxSession::open_local(
            owner_client_carrier,
            SessionRole::Initiator,
            SessionOptions::default(),
        );
        let owner_rpc = RpcClient::new(owner_session.clone());

        // Local owner cannot call DeviceAccessService/RedeemAddDeviceCode (`device_only`).
        let device_only_err = owner_rpc
            .unary::<RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse>(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: "A".repeat(43),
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
                    && domain_code == codes::DEVICE_ONLY
        ));

        // Issue -> Waiting -> Cancel -> Expired, plus invalid code -> InvalidArgument.
        let cancelled_ticket: IssueAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
                &IssueAddDeviceCodeRequest {},
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(cancelled_ticket.code.len(), 43);
        assert_eq!(cancelled_ticket.environment_id, env_id);
        assert_eq!(cancelled_ticket.fingerprint, expected_fp);
        assert!(!cancelled_ticket.environment_name.is_empty());
        assert!(cancelled_ticket.environment_name.chars().count() <= 64);

        let waiting: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest {
                    code: cancelled_ticket.code.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(waiting.state, AddDeviceCodeState::Waiting as i32);
        assert_eq!(waiting.expires_at_ms, cancelled_ticket.expires_at_ms);

        let cancelled: CancelAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::CANCEL_ADD_DEVICE_CODE,
                &CancelAddDeviceCodeRequest {
                    code: cancelled_ticket.code.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert!(cancelled.done);

        let expired: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest {
                    code: cancelled_ticket.code.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(expired.state, AddDeviceCodeState::Expired as i32);

        let bad_ticket_err = owner_rpc
            .unary::<GetAddDeviceCodeStatusRequest, GetAddDeviceCodeStatusResponse>(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest {
                    code: "x".to_owned(),
                },
                Default::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            bad_ticket_err,
            RpcError::Status { status, domain_code, .. }
                if status == StatusCode::InvalidArgument as i32
                    && domain_code == codes::INVALID_REQUEST
        ));

        // 2. Issue a fresh add-device code; untrusted Relay device redeems it over Noise NK mux.
        let issued: IssueAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
                &IssueAddDeviceCodeRequest {},
                Default::default(),
            )
            .await
            .unwrap();

        let (phone1_client, phone1_server) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let (relay_disc_tx, relay_disc_rx) = watch::channel(false);
        let phone1_task = tokio::spawn(accept_relay_channel(
            phone1_server,
            Arc::clone(&router),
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

        // Remote Relay device cannot call OwnerAccessService/{Issue,GetStatus,Cancel}AddDeviceCode.
        for method in [
            owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
            owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
            owner_access_service::methods::CANCEL_ADD_DEVICE_CODE,
        ] {
            let owner_only = phone1_rpc
                .unary::<IssueAddDeviceCodeRequest, IssueAddDeviceCodeResponse>(
                    method,
                    &IssueAddDeviceCodeRequest {},
                    Default::default(),
                )
                .await
                .unwrap_err();
            assert!(matches!(
                owner_only,
                RpcError::Status { status, domain_code, .. }
                    if status == StatusCode::PermissionDenied as i32
                        && domain_code == codes::OWNER_ONLY
            ));
        }

        // Redeem add-device code on live untrusted channel -> immediately upgrades channel to Trusted!
        let cjk_phone_name = "\u{5C0F}\u{660E}\u{7684} iPhone";
        let redeemed: RedeemAddDeviceCodeResponse = phone1_rpc
            .unary(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: issued.code.clone(),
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
                device_access_service::methods::LIST_DEVICES,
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

        // Owner polls add-device code status -> Redeemed with CJK name and kind.
        let status: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest {
                    code: issued.code.clone(),
                },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(status.state, AddDeviceCodeState::Redeemed as i32);
        assert!(status.has_device_name);
        assert_eq!(status.device_name, cjk_phone_name);
        assert!(status.has_device_kind);
        assert_eq!(status.device_kind, "phone");

        // 3. Second device redeeming the same spent code -> PERMISSION_DENIED + invalid_ticket;
        //    and if revoked mid-session before redeeming a fresh code -> device_revoked without consuming it!
        let fresh: IssueAddDeviceCodeResponse = owner_rpc
            .unary(
                owner_access_service::methods::ISSUE_ADD_DEVICE_CODE,
                &IssueAddDeviceCodeRequest {},
                Default::default(),
            )
            .await
            .unwrap();

        let (phone2_client, phone2_server) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
        let phone2_task = tokio::spawn(accept_relay_channel(
            phone2_server,
            Arc::clone(&router),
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
            .unary::<RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse>(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: issued.code.clone(),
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
                    && domain_code == codes::INVALID_TICKET
        ));

        // Revoke phone2 after handshake and try redeeming fresh code -> device_revoked, code stays waiting!
        router.state().access.revoke_device(&phone2_id).unwrap();
        let revoked_err = phone2_rpc
            .unary::<RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse>(
                device_access_service::methods::REDEEM_ADD_DEVICE_CODE,
                &RedeemAddDeviceCodeRequest {
                    code: fresh.code.clone(),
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
                    && domain_code == codes::DEVICE_REVOKED
        ));
        let still_waiting: GetAddDeviceCodeStatusResponse = owner_rpc
            .unary(
                owner_access_service::methods::GET_ADD_DEVICE_CODE_STATUS,
                &GetAddDeviceCodeStatusRequest { code: fresh.code },
                Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(still_waiting.state, AddDeviceCodeState::Waiting as i32);

        // Revoking phone1 immediately tears down its ticket-upgraded live Relay session.
        assert!(
            router
                .state()
                .access
                .revoke_known_device(&phone1_id)
                .unwrap()
        );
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

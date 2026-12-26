//! Composition-root Environment carrier bridge and native-confirmed OwnerAccess dispatcher
//! (`ADR-0087 §5`, `SIGO-1060`).
//!
//! Kept 100% safe Rust and free of `sigo_protocol` imports: protobuf frame encoding/decoding is
//! delegated to `sigo-account-client`, while default-deny RPC policy enforcement and raw mux
//! forwarding live in `sigo-environment-client::CarrierProxy`.

use std::sync::Arc;
use tokio::sync::watch;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sigo_account_client::{
    AccountError, BridgeOutgoing, BridgeOwnerAccessAction, BridgeSensitiveErrorCode,
    ConfirmationDecision, ConfirmationPrompt, encode_bridge_outgoing,
};
use sigo_environment_client::{
    CarrierEvent, CarrierEventSink, CarrierOpenOutcome, CarrierOpenRequest, CarrierProxy,
    CarrierStreamPriority, ChannelError, EnvironmentClient, EnvironmentClientError,
    EnvironmentDevicesInfo, classify_open_header,
};

use sigo_types::BoxFuture;
use sigo_types::id::{DeviceId, EnvironmentId, OperationId};

/// Acyclic snapshot of Environment carrier & OwnerAccess activity exposed to test automation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarrierBridgeSnapshot {
    pub opened_streams: u64,
    pub denied_streams: u64,
    pub active_streams: u32,
    pub last_denied_service: String,
    pub last_denied_code: String,
    pub owner_actions_confirmed: u64,
    pub owner_actions_cancelled: u64,
}

#[derive(Debug, thiserror::Error)]
#[error(transparent)]
pub struct ResolveError(pub Box<dyn std::error::Error + Send + Sync>);

/// Resolve only the requested computer and require native confirmation for mutations.
pub trait CarrierPort: Send + Sync {
    fn resolve<'a>(
        &'a self,
        environment: &'a EnvironmentId,
    ) -> BoxFuture<'a, Result<(EnvironmentClient, bool), ResolveError>>;
    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>>;
}

type FrameDeliverFn = Arc<dyn Fn(String) + Send + Sync>;

struct WebViewCarrierSink {
    deliver: FrameDeliverFn,
}

impl CarrierEventSink for WebViewCarrierSink {
    fn emit(&self, event: CarrierEvent) {
        let outgoing = match event {
            CarrierEvent::StreamOpened { stream_id } => {
                BridgeOutgoing::CarrierStreamOpened { stream_id }
            }
            CarrierEvent::StreamData { stream_id, data } => {
                BridgeOutgoing::CarrierStreamData { stream_id, data }
            }
            CarrierEvent::StreamClosed { stream_id } => {
                BridgeOutgoing::CarrierStreamClosed { stream_id }
            }
            CarrierEvent::StreamReset {
                stream_id,
                status_code,
                domain_code,
                message,
            } => BridgeOutgoing::CarrierStreamReset {
                stream_id,
                status_code,
                domain_code,
                message,
            },
        };
        let bytes = encode_bridge_outgoing(&outgoing);
        (self.deliver)(BASE64_STD.encode(bytes));
    }
}

/// Bridges Web surface `Carrier*` and `OwnerAccessAction` protobuf envelopes to
/// `sigo-environment-client::CarrierProxy` and `ConfirmationBroker`.
#[derive(Clone)]
pub struct CarrierBridge {
    proxy: CarrierProxy,
    port: Arc<dyn CarrierPort>,
    deliver: FrameDeliverFn,
    stats: watch::Sender<CarrierBridgeSnapshot>,
}

impl CarrierBridge {
    /// Creates a new `CarrierBridge` delivering outgoing base64 `NativeToWeb` frames via `deliver`.
    #[must_use]
    pub fn new(port: Arc<dyn CarrierPort>, deliver: FrameDeliverFn) -> Self {
        let sink = Arc::new(WebViewCarrierSink {
            deliver: Arc::clone(&deliver),
        });
        Self {
            proxy: CarrierProxy::new(sink),
            port,
            deliver,
            stats: watch::Sender::new(CarrierBridgeSnapshot::default()),
        }
    }

    /// Returns a point-in-time snapshot of carrier & OwnerAccess counters.
    #[must_use]
    pub fn snapshot(&self) -> CarrierBridgeSnapshot {
        CarrierBridgeSnapshot {
            active_streams: u32::try_from(self.proxy.active_stream_count()).unwrap_or(u32::MAX),
            ..self.stats.borrow().clone()
        }
    }

    /// Opens a Web surface carrier stream after synchronous default-deny policy inspection.
    ///
    /// Returns `Some(frame_b64)` when a synchronous rejection/reset was generated (useful for
    /// unit/automation callers) while always delivering frames through `self.deliver`.
    pub async fn handle_open_stream(
        &self,
        stream_id: u32,
        environment_id: EnvironmentId,
        priority: u32,
        compressible: bool,
        open_header: Vec<u8>,
    ) -> Option<String> {
        // Check default-deny policy synchronously BEFORE resolving any EnvironmentClient so
        // denied/native-confirm services never trigger a connection or send a single daemon byte.
        if let Err(denial) = classify_open_header(&open_header) {
            {
                self.stats.send_modify(|stats| {
                    stats.denied_streams = stats.denied_streams.saturating_add(1);
                    stats.last_denied_service = denial.service;
                    stats.last_denied_code.clone_from(&denial.domain_code);
                });
            }
            let b64 = encode_outgoing_b64(&BridgeOutgoing::CarrierStreamReset {
                stream_id,
                status_code: denial.status_code,
                domain_code: denial.domain_code,
                message: denial.message,
            });
            (self.deliver)(b64.clone());
            return Some(b64);
        }

        let client = match self.port.resolve(&environment_id).await {
            Ok((client, _is_local)) => client,
            Err(err) => {
                let b64 = encode_outgoing_b64(&BridgeOutgoing::CarrierStreamReset {
                    stream_id,
                    status_code: 13, // STATUS_CODE_UNAVAILABLE
                    domain_code: "unavailable".to_owned(),
                    message: err.to_string(),
                });
                (self.deliver)(b64.clone());
                return Some(b64);
            }
        };

        let outcome = self
            .proxy
            .open_stream(
                &client,
                CarrierOpenRequest {
                    stream_id,
                    priority: CarrierStreamPriority::from_wire(priority),
                    compressible,
                    open_header,
                },
            )
            .await;

        match outcome {
            CarrierOpenOutcome::Opened(_) => {
                self.stats.send_modify(|stats| {
                    stats.opened_streams = stats.opened_streams.saturating_add(1);
                });
                None
            }
            CarrierOpenOutcome::Denied(denial) => {
                self.stats.send_modify(|stats| {
                    stats.denied_streams = stats.denied_streams.saturating_add(1);
                    stats.last_denied_service = denial.service;
                    stats.last_denied_code = denial.domain_code;
                });
                None
            }
            CarrierOpenOutcome::Failed { .. } => None,
        }
    }

    /// Forwards one request frame onto an open carrier stream synchronously (FIFO ordered).
    pub fn handle_stream_frame(&self, stream_id: u32, data: Vec<u8>, end_stream: bool) {
        self.proxy.send_frame(stream_id, data, end_stream);
    }

    /// Half-closes the sending direction of an open carrier stream synchronously (FIFO ordered).
    pub fn handle_close_stream(&self, stream_id: u32) {
        self.proxy.close_stream(stream_id);
    }

    /// Resets and tears down an active carrier stream synchronously.
    pub fn handle_reset_stream(&self, stream_id: u32, reason: &str) {
        self.proxy.reset_stream(stream_id, reason);
    }

    /// Resets all active carrier streams (called on account sign-out or WebView reload).
    pub fn reset_all(&self, reason: &str) {
        self.proxy.reset_all(reason);
    }

    /// Handles a typed `OwnerAccessActionRequest`: read-only list executes directly against the
    /// local Host daemon; every mutating action requires native confirmation via `ConfirmationBroker`.
    pub async fn handle_owner_access_action(
        &self,
        request_id: Option<OperationId>,
        environment_id: EnvironmentId,
        action: Option<BridgeOwnerAccessAction>,
    ) -> String {
        let outgoing = self
            .execute_owner_access_action(request_id.clone(), environment_id, action)
            .await;
        let b64 = encode_outgoing_b64(&outgoing);
        (self.deliver)(b64.clone());
        b64
    }

    async fn execute_owner_access_action(
        &self,
        request_id: Option<OperationId>,
        environment_id: EnvironmentId,
        action: Option<BridgeOwnerAccessAction>,
    ) -> BridgeOutgoing {
        let Some(action) = action else {
            return owner_error(
                request_id,
                BridgeSensitiveErrorCode::InvalidRequest,
                "Missing OwnerAccess action.",
                400,
            );
        };

        // Validate inputs before resolving/prompting so malformed intents fail fast.
        if let Err(msg) = validate_owner_action(&action) {
            return owner_error(
                request_id,
                BridgeSensitiveErrorCode::InvalidRequest,
                msg,
                400,
            );
        }

        let (client, is_local) = match self.port.resolve(&environment_id).await {
            Ok(resolved) => resolved,
            Err(err) => {
                return owner_error(
                    request_id,
                    BridgeSensitiveErrorCode::ServiceError,
                    err.to_string(),
                    503,
                );
            }
        };

        if !is_local {
            return owner_error(
                request_id,
                BridgeSensitiveErrorCode::Forbidden,
                "OwnerAccessService is only available for the local computer.",
                403,
            );
        }

        if matches!(action, BridgeOwnerAccessAction::ListOwnerDevices) {
            return match client.list_devices().await {
                Ok(info) => match serde_json::to_vec(&owner_devices_json(&info)) {
                    Ok(payload_json) => BridgeOutgoing::OwnerAccessActionPayload {
                        request_id,
                        payload_json,
                    },
                    Err(err) => owner_error(
                        request_id,
                        BridgeSensitiveErrorCode::ServiceError,
                        format!("Failed to serialize OwnerDevices: {err}"),
                        500,
                    ),
                },
                Err(err) => map_env_owner_error(request_id, err),
            };
        }

        // Look up human-readable device details/code for the native confirmation prompt when available.
        let current_devices = client.list_devices().await.ok();
        let action = match action {
            BridgeOwnerAccessAction::ApproveOwnerDevice {
                device_id,
                expected_code,
                expected_expires_at_ms,
            } => {
                let reviewed = current_devices.as_ref().and_then(|devices| {
                    devices
                        .approvals
                        .iter()
                        .find(|approval| approval.device_id == device_id)
                });
                let Some(reviewed) = reviewed else {
                    return owner_error(
                        request_id,
                        BridgeSensitiveErrorCode::ServiceError,
                        "Pending approval request was not found. Refresh Devices.",
                        404,
                    );
                };
                if expected_code
                    .as_ref()
                    .is_some_and(|code| *code != reviewed.code)
                    || expected_expires_at_ms.is_some_and(|expiry| expiry != reviewed.expires_at_ms)
                {
                    return owner_error(
                        request_id,
                        BridgeSensitiveErrorCode::ServiceError,
                        "Pending approval request changed. Match the latest verification code.",
                        404,
                    );
                }
                BridgeOwnerAccessAction::ApproveOwnerDevice {
                    device_id,
                    expected_code: Some(reviewed.code.clone()),
                    expected_expires_at_ms: Some(reviewed.expires_at_ms),
                }
            }
            action => action,
        };
        let prompt = build_owner_confirmation_prompt(&action, current_devices.as_ref());

        let decision = match self.port.confirm(prompt).await {
            Ok(decision) => decision,
            Err(err) => {
                return owner_error(
                    request_id,
                    BridgeSensitiveErrorCode::ServiceError,
                    err.to_string(),
                    500,
                );
            }
        };

        if decision != ConfirmationDecision::Confirmed {
            self.stats.send_modify(|stats| {
                stats.owner_actions_cancelled = stats.owner_actions_cancelled.saturating_add(1);
            });
            return owner_error(
                request_id,
                BridgeSensitiveErrorCode::Cancelled,
                "Action cancelled by user.",
                0,
            );
        }

        {
            self.stats.send_modify(|stats| {
                stats.owner_actions_confirmed = stats.owner_actions_confirmed.saturating_add(1);
            });
        }

        match action {
            // Answered above without a confirmation prompt; never reaches the confirmed actions.
            BridgeOwnerAccessAction::ListOwnerDevices => owner_error(
                request_id,
                BridgeSensitiveErrorCode::ServiceError,
                "Listing devices needs no confirmation. Refresh Account and devices.",
                500,
            ),
            BridgeOwnerAccessAction::ApproveOwnerDevice {
                device_id,
                expected_code,
                expected_expires_at_ms,
            } => {
                let code_ref = expected_code.as_deref().filter(|s| !s.is_empty());
                match client
                    .approve_device(&device_id, code_ref, expected_expires_at_ms)
                    .await
                {
                    Ok(done) => owner_json_ok(request_id, &json!({ "done": done })),
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
            BridgeOwnerAccessAction::DenyOwnerDevice { device_id } => {
                match client.deny_device(&device_id).await {
                    Ok(done) => owner_json_ok(request_id, &json!({ "done": done })),
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
            BridgeOwnerAccessAction::ConfirmOwnerDevice { device_id } => {
                match client.confirm_owner_device(&device_id).await {
                    Ok(done) => owner_json_ok(request_id, &json!({ "done": done })),
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
            BridgeOwnerAccessAction::RevokeOwnerDevice { device_id } => {
                match client.revoke_owner_device(&device_id).await {
                    Ok(done) => owner_json_ok(request_id, &json!({ "done": done })),
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
            BridgeOwnerAccessAction::RestoreOwnerDevice { device_id } => {
                match client.restore_owner_device(&device_id).await {
                    Ok(done) => owner_json_ok(request_id, &json!({ "done": done })),
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
            BridgeOwnerAccessAction::SetOwnerPolicy { policy } => {
                match client.set_owner_policy(&policy).await {
                    Ok(updated) => {
                        owner_json_ok(request_id, &json!({ "done": true, "policy": updated }))
                    }
                    Err(err) => map_env_owner_error(request_id, err),
                }
            }
        }
    }
}

fn encode_outgoing_b64(outgoing: &BridgeOutgoing) -> String {
    BASE64_STD.encode(encode_bridge_outgoing(outgoing))
}

fn owner_error(
    request_id: Option<OperationId>,
    code: BridgeSensitiveErrorCode,
    message: impl Into<String>,
    http_status: u32,
) -> BridgeOutgoing {
    BridgeOutgoing::OwnerAccessActionError {
        request_id,
        code,
        message: message.into(),
        http_status,
    }
}

fn owner_json_ok(request_id: Option<OperationId>, value: &serde_json::Value) -> BridgeOutgoing {
    match serde_json::to_vec(&value) {
        Ok(payload_json) => BridgeOutgoing::OwnerAccessActionPayload {
            request_id,
            payload_json,
        },
        Err(err) => owner_error(
            request_id,
            BridgeSensitiveErrorCode::ServiceError,
            err.to_string(),
            500,
        ),
    }
}

fn map_env_owner_error(
    request_id: Option<OperationId>,
    err: EnvironmentClientError,
) -> BridgeOutgoing {
    match err {
        EnvironmentClientError::Channel(ChannelError::PermissionDenied(msg)) => {
            owner_error(request_id, BridgeSensitiveErrorCode::Forbidden, msg, 403)
        }
        EnvironmentClientError::Call(call) if !call.is_unanswered() => {
            let mapped = match call.code() {
                "owner_only" | "permission_denied" => BridgeSensitiveErrorCode::Forbidden,
                "invalid_request" | "invalid_argument" => BridgeSensitiveErrorCode::InvalidRequest,
                _ => BridgeSensitiveErrorCode::ServiceError,
            };
            let status = match mapped {
                BridgeSensitiveErrorCode::Forbidden => 403,
                BridgeSensitiveErrorCode::InvalidRequest => 400,
                _ => 500,
            };
            owner_error(request_id, mapped, call.domain.message, status)
        }
        other => owner_error(
            request_id,
            BridgeSensitiveErrorCode::ServiceError,
            other.to_string(),
            503,
        ),
    }
}

fn validate_owner_action(action: &BridgeOwnerAccessAction) -> Result<(), &'static str> {
    match action {
        BridgeOwnerAccessAction::SetOwnerPolicy { policy } => {
            if policy == "trust" || policy == "approve" {
                Ok(())
            } else {
                Err("Access policy must be \"trust\" or \"approve\".")
            }
        }
        _ => Ok(()),
    }
}

fn sanitize_device_kind(raw: Option<&str>) -> Option<&str> {
    raw.filter(|kind| matches!(*kind, "phone" | "tablet" | "computer" | "browser"))
}

fn owner_devices_json(info: &EnvironmentDevicesInfo) -> serde_json::Value {
    let policy = if info.policy == "approve" {
        "approve"
    } else {
        "trust"
    };
    let approvals: Vec<serde_json::Value> = info
        .approvals
        .iter()
        .map(|a| {
            json!({
                "deviceId": a.device_id,
                "name": a.name.as_deref(),
                "kind": sanitize_device_kind(a.kind.as_deref()),
                "code": a.code,
                "expiresAt": a.expires_at_ms,
            })
        })
        .collect();
    let devices: Vec<serde_json::Value> = info
        .devices
        .iter()
        .map(|d| {
            let added_via = if d.added_via == "ticket" {
                "ticket"
            } else {
                "account"
            };
            json!({
                "id": d.id,
                "name": d.name.as_deref(),
                "kind": sanitize_device_kind(d.kind.as_deref()),
                "addedVia": added_via,
                "addedAt": d.added_at_ms,
                "lastActiveAt": d.last_active_at_ms,
                "online": d.online,
                "confirmed": d.confirmed,
            })
        })
        .collect();
    let revoked: Vec<serde_json::Value> = info
        .revoked
        .iter()
        .map(|r| {
            json!({
                "id": r.id,
                "revokedAt": r.revoked_at_ms,
            })
        })
        .collect();

    json!({
        "policy": policy,
        "approvals": approvals,
        "devices": devices,
        "revoked": revoked,
    })
}

fn device_label<'a>(
    device_id: &'a DeviceId,
    info: Option<&'a EnvironmentDevicesInfo>,
) -> (&'a str, Option<&'a str>) {
    if let Some(devices) = info {
        if let Some(approval) = devices.approvals.iter().find(|a| &a.device_id == device_id) {
            let label = approval
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or(device_id.as_str());
            return (label, Some(approval.code.as_str()));
        }
        if let Some(device) = devices.devices.iter().find(|d| &d.id == device_id) {
            let label = device
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or(device_id.as_str());
            return (label, None);
        }
    }
    (device_id.as_str(), None)
}

fn build_owner_confirmation_prompt(
    action: &BridgeOwnerAccessAction,
    devices: Option<&EnvironmentDevicesInfo>,
) -> ConfirmationPrompt {
    match action {
        BridgeOwnerAccessAction::ApproveOwnerDevice {
            device_id,
            expected_code,
            ..
        } => {
            let (label, looked_up_code) = device_label(device_id, devices);
            let code = expected_code
                .as_deref()
                .filter(|c| !c.is_empty())
                .or(looked_up_code);
            let target = match code {
                Some(c) => format!("{label} ({c})"),
                None => label.to_owned(),
            };
            let message = match code {
                Some(c) => format!(
                    "Allow {label} to access this computer? Confirm the verification code matches {c}."
                ),
                None => format!("Allow {label} to access this computer?"),
            };
            ConfirmationPrompt {
                action_kind: "owner_approve_device".to_owned(),
                title: format!("Approve {label}?"),
                message,
                target,
                confirm_label: "Approve device".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: false,
            }
        }
        BridgeOwnerAccessAction::DenyOwnerDevice { device_id } => {
            let (label, _) = device_label(device_id, devices);
            ConfirmationPrompt {
                action_kind: "owner_deny_device".to_owned(),
                title: format!("Deny {label}?"),
                message: format!(
                    "Block {label} from accessing this computer. You can restore it later from Revoked devices."
                ),
                target: label.to_owned(),
                confirm_label: "Deny access".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: true,
            }
        }
        BridgeOwnerAccessAction::ConfirmOwnerDevice { device_id } => {
            let (label, _) = device_label(device_id, devices);
            ConfirmationPrompt {
                action_kind: "owner_confirm_device".to_owned(),
                title: format!("Confirm {label}?"),
                message: format!(
                    "Confirm that {label} is your device and dismiss the new-device notice."
                ),
                target: label.to_owned(),
                confirm_label: "That's me".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: false,
            }
        }
        BridgeOwnerAccessAction::RevokeOwnerDevice { device_id } => {
            let (label, _) = device_label(device_id, devices);
            ConfirmationPrompt {
                action_kind: "owner_revoke_device".to_owned(),
                title: format!("Revoke {label}?"),
                message: format!(
                    "{label} disconnects now and can't open this computer until you restore it from Revoked. From then on, a new device waits for your approval. {label} stays signed in to your account."
                ),
                target: label.to_owned(),
                confirm_label: "Revoke device".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: true,
            }
        }
        BridgeOwnerAccessAction::RestoreOwnerDevice { device_id } => {
            let (label, _) = device_label(device_id, devices);
            ConfirmationPrompt {
                action_kind: "owner_restore_device".to_owned(),
                title: format!("Restore {label}?"),
                message: format!(
                    "Allow {label} to request access to this computer again through your account."
                ),
                target: label.to_owned(),
                confirm_label: "Restore device".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: false,
            }
        }
        BridgeOwnerAccessAction::SetOwnerPolicy { policy } => {
            let require_approval = policy == "approve";
            ConfirmationPrompt {
                action_kind: "owner_set_policy".to_owned(),
                title: if require_approval {
                    "Require new-device approval?".to_owned()
                } else {
                    "Allow automatic new-device trust?".to_owned()
                },
                message: if require_approval {
                    "New devices signed in to your account will require verification-code approval on this computer.".to_owned()
                } else {
                    "New devices signed in to your account will connect automatically and show a notice.".to_owned()
                },
                target: policy.clone(),
                confirm_label: "Update policy".to_owned(),
                cancel_label: "Cancel".to_owned(),
                destructive: false,
            }
        }
        BridgeOwnerAccessAction::ListOwnerDevices => ConfirmationPrompt {
            action_kind: "owner_list_devices".to_owned(),
            title: "List devices".to_owned(),
            message: String::new(),
            target: String::new(),
            confirm_label: "Continue".to_owned(),
            cancel_label: "Cancel".to_owned(),
            destructive: false,
        },
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    struct Denied;

    impl CarrierPort for Denied {
        fn resolve<'a>(
            &'a self,
            _: &'a EnvironmentId,
        ) -> BoxFuture<'a, Result<(EnvironmentClient, bool), ResolveError>> {
            panic!("denied streams must never connect to a computer");
        }

        fn confirm(
            &self,
            _: ConfirmationPrompt,
        ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>> {
            panic!("invalid requests must never ask for confirmation");
        }
    }

    #[tokio::test]
    async fn malformed_requests_are_rejected_before_lookup_or_confirmation() {
        let bridge = CarrierBridge::new(Arc::new(Denied), Arc::new(|_| {}));
        let environment = EnvironmentId::from_static("local");
        let denied = bridge
            .handle_open_stream(1, environment.clone(), 0, false, Vec::new())
            .await;
        assert!(denied.is_some());
        assert_eq!(bridge.snapshot().denied_streams, 1);
        let reply = bridge
            .handle_owner_access_action(None, environment, None)
            .await;
        assert!(!reply.is_empty());
        assert_eq!(bridge.snapshot().owner_actions_confirmed, 0);
    }
}

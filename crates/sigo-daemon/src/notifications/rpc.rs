//! Protobuf RPC handlers for `sigo.notifications.v1.NotificationsService`
//! (`RegisterPush`, `OpenInboxFromPush`, `ReportHandoffFocus`, `ReportHandoffPresence`).

use std::sync::Arc;

use sigo_protocol::notifications::v1::{
    InboxOpenStatus, NotificationsService, OpenInboxFromPushRequest, OpenInboxFromPushResponse,
    PushDeliveryState, PushDeliveryStatus, PushPlatform as ProtoPushPlatform, RegisterPushRequest,
    RegisterPushResponse, ReportHandoffFocusRequest, ReportHandoffFocusResponse,
    ReportHandoffPresenceRequest, ReportHandoffPresenceResponse, open_inbox_from_push_request,
};
use sigo_protocol::terminals::v1::AgentTerminalRef;
use sigo_protocol::{
    DOMAIN_CODE_DELIVERY_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_SESSION_REQUIRED,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_service_client::push::validate_gateway_origin;
use sigo_types::secret::SecretString;

use crate::agents::inbox::{InboxRequest, InboxResolution, TerminalReference};
use crate::notifications::crypto::{
    PushPlatform, is_valid_aes256_b64_key, is_valid_expo_token, is_valid_gateway_secret,
    is_valid_uuid,
};
use crate::notifications::handoff::HandoffTarget;
use crate::notifications::store::{
    DeliveryRecord, DeliveryState, GatewayCredentialInput, LiveActivityKeyInput, OpenTarget,
    PushRegistrationInput,
};
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, TrustedRelayCtx, WorkbenchCtx};
use crate::rpc_server::DaemonRpcState;

fn ref_to_proto(reference: &TerminalReference) -> AgentTerminalRef {
    AgentTerminalRef {
        environment_id: reference.environment_id.clone(),
        core_id: reference.core_id.clone(),
        address: reference.address.clone(),
    }
}

fn ref_from_proto(proto: AgentTerminalRef) -> Option<TerminalReference> {
    if proto.environment_id.is_empty() || proto.core_id.is_empty() || proto.address.is_empty() {
        return None;
    }
    Some(TerminalReference {
        environment_id: proto.environment_id,
        core_id: proto.core_id,
        address: proto.address,
    })
}

fn delivery_to_proto(record: DeliveryRecord) -> PushDeliveryStatus {
    let state = match record.state {
        DeliveryState::Pending => PushDeliveryState::Pending,
        DeliveryState::Submitted => PushDeliveryState::Submitted,
        DeliveryState::ProviderAccepted => PushDeliveryState::ProviderAccepted,
        DeliveryState::Failed => PushDeliveryState::Failed,
        DeliveryState::Unknown => PushDeliveryState::Unknown,
        DeliveryState::Suppressed => PushDeliveryState::Suppressed,
    };
    PushDeliveryStatus {
        state: state as i32,
        has_read_at: record.read_at.is_some(),
        read_at: record.read_at.unwrap_or(0),
        has_handled_at: record.handled_at.is_some(),
        handled_at: record.handled_at.unwrap_or(0),
    }
}

fn validate_register_push(req: RegisterPushRequest) -> Result<PushRegistrationInput, Trailer> {
    let invalid = || {
        Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_INVALID_REQUEST,
            "Invalid push registration.",
        )
    };
    if !is_valid_uuid(&req.registration)
        || !is_valid_aes256_b64_key(&req.encryption_key)
        || !is_valid_expo_token(&req.token)
    {
        return Err(invalid());
    }
    let platform = match ProtoPushPlatform::try_from(req.platform).ok() {
        Some(ProtoPushPlatform::Ios) => PushPlatform::Ios,
        Some(ProtoPushPlatform::Android) => PushPlatform::Android,
        _ => return Err(invalid()),
    };
    let done_only_when_away = if req.has_done_only_when_away {
        req.done_only_when_away
    } else {
        true
    };
    let live_activity = match req.live_activity {
        Some(la) => {
            if !is_valid_uuid(&la.installation) || !is_valid_aes256_b64_key(&la.display_key) {
                return Err(invalid());
            }
            Some(LiveActivityKeyInput {
                installation: la.installation,
                display_key: SecretString::new(la.display_key),
            })
        }
        None => None,
    };
    let gateway_credential = match req.gateway_credential {
        Some(cred) => {
            if validate_gateway_origin(&cred.gateway).is_err()
                || !is_valid_gateway_secret(&cred.credential)
            {
                return Err(invalid());
            }
            Some(GatewayCredentialInput {
                gateway: cred.gateway,
                credential: SecretString::new(cred.credential),
            })
        }
        None => None,
    };
    Ok(PushRegistrationInput {
        registration: req.registration,
        encryption_key: SecretString::new(req.encryption_key),
        token: SecretString::new(req.token),
        platform,
        done_only_when_away,
        live_activity,
        gateway_credential,
    })
}

/// Generated `sigo.notifications.v1.NotificationsService` implementation (ADR-0081).
pub struct NotificationsRpcService {
    state: Arc<DaemonRpcState>,
}

impl NotificationsRpcService {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl NotificationsService<DaemonAuthorizer> for NotificationsRpcService {
    async fn register_push(
        &self,
        caller: TrustedRelayCtx,
        request: RegisterPushRequest,
    ) -> Result<RegisterPushResponse, Trailer> {
        let input = validate_register_push(request)?;
        self.state
            .notifications
            .register_push(&caller.device().device_id, &input)
            .map_err(|err| {
                Trailer::error(
                    StatusCode::Internal,
                    DOMAIN_CODE_INVALID_REQUEST,
                    err.to_string(),
                )
            })?;
        Ok(RegisterPushResponse { registered: true })
    }

    async fn open_inbox_from_push(
        &self,
        caller: WorkbenchCtx,
        request: OpenInboxFromPushRequest,
    ) -> Result<OpenInboxFromPushResponse, Trailer> {
        let device_id = caller
            .caller()
            .relay_context()
            .map(|ctx| ctx.device_id.as_str());

        let (delivery_id, explicit_target) = match request.target {
            Some(open_inbox_from_push_request::Target::DeliveryId(id)) => {
                if !is_valid_uuid(&id) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid delivery ID.",
                    ));
                }
                (Some(id), None)
            }
            Some(open_inbox_from_push_request::Target::Request(agent_req)) => {
                let Some(reference) = agent_req.reference.and_then(ref_from_proto) else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid Inbox request target.",
                    ));
                };
                (
                    None,
                    Some(OpenTarget::Request(InboxRequest {
                        reference,
                        created_at: agent_req.created_at,
                        turn: agent_req.turn,
                        blocked_at: agent_req.blocked_at,
                    })),
                )
            }
            Some(open_inbox_from_push_request::Target::Terminal(term_ref)) => {
                let Some(reference) = ref_from_proto(term_ref) else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid terminal reference.",
                    ));
                };
                (None, Some(OpenTarget::Terminal(reference)))
            }
            None => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    DOMAIN_CODE_INVALID_REQUEST,
                    "Missing target.",
                ));
            }
        };

        let result = self
            .state
            .notifications
            .open_inbox(device_id, delivery_id.as_deref(), explicit_target)
            .await
            .map_err(|code| match code {
                "delivery_unavailable" => Trailer::error(
                    StatusCode::NotFound,
                    DOMAIN_CODE_DELIVERY_UNAVAILABLE,
                    "Delivery is unavailable.",
                ),
                "session_required" => Trailer::error(
                    StatusCode::Unauthenticated,
                    DOMAIN_CODE_SESSION_REQUIRED,
                    "Session is no longer active.",
                ),
                _ => Trailer::error(
                    StatusCode::InvalidArgument,
                    DOMAIN_CODE_INVALID_REQUEST,
                    "Invalid open target.",
                ),
            })?;

        let (status, reference) = match result.resolution {
            InboxResolution::Current(ref r) => (InboxOpenStatus::Current, Some(ref_to_proto(r))),
            InboxResolution::CoreUnavailable => (InboxOpenStatus::CoreUnavailable, None),
            InboxResolution::Handled => (InboxOpenStatus::Handled, None),
            InboxResolution::Superseded => (InboxOpenStatus::Superseded, None),
            InboxResolution::TerminalUnavailable => (InboxOpenStatus::TerminalUnavailable, None),
            InboxResolution::Unverifiable => (InboxOpenStatus::Unverifiable, None),
        };

        Ok(OpenInboxFromPushResponse {
            status: status as i32,
            reference,
            delivery: result.delivery.map(delivery_to_proto),
        })
    }

    async fn report_handoff_focus(
        &self,
        _caller: LocalOwnerCtx,
        request: ReportHandoffFocusRequest,
    ) -> Result<ReportHandoffFocusResponse, Trailer> {
        let target = match request.terminal {
            Some(t) => {
                if t.core_id.is_empty() || t.address.is_empty() {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        "Invalid handoff terminal target.",
                    ));
                }
                Some(HandoffTarget {
                    core_id: t.core_id,
                    address: t.address,
                })
            }
            None => None,
        };
        self.state
            .notifications
            .handoff()
            .focus(target, request.since);
        Ok(ReportHandoffFocusResponse { reported: true })
    }

    async fn report_handoff_presence(
        &self,
        _caller: LocalOwnerCtx,
        request: ReportHandoffPresenceRequest,
    ) -> Result<ReportHandoffPresenceResponse, Trailer> {
        self.state
            .notifications
            .handoff()
            .presence(request.away, request.at);
        Ok(ReportHandoffPresenceResponse { reported: true })
    }
}

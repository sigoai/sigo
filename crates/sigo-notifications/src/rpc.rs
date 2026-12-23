//! Generated `sigo.notifications.v1.NotificationsService` implementation over the
//! constructor-injected [`NotificationsManager`] facade (ADR-0081, ADR-0082).

use sigo_protocol::notifications::v1::{
    InboxOpenStatus, NotificationsService, OpenInboxFromPushRequest, OpenInboxFromPushResponse,
    PushDeliveryState, PushDeliveryStatus, PushPlatform as ProtoPushPlatform, RegisterPushRequest,
    RegisterPushResponse, ReportHandoffFocusRequest, ReportHandoffFocusResponse,
    ReportHandoffPresenceRequest, ReportHandoffPresenceResponse, open_inbox_from_push_request,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer, TrustedRelayCall, WorkbenchCall};
use sigo_service_client::push::validate_gateway_origin;
use sigo_types::error::codes;
use sigo_types::id::DeviceId;
use sigo_types::secret::SecretString;
use sigo_types::time::UnixMs;

use crate::crypto::{
    PushPlatform, is_valid_aes256_b64_key, is_valid_expo_token, is_valid_gateway_secret,
    is_valid_uuid,
};
use crate::manager::NotificationsManager;
use crate::store::{
    DeliveryRecord, DeliveryState, GatewayCredentialInput, LiveActivityKeyInput, OpenTarget,
    PushRegistrationInput,
};
use sigo_inbox::HandoffTarget;
use sigo_inbox::{InboxRequest, InboxResolution, TerminalReference};

fn ref_to_proto(reference: &TerminalReference) -> TerminalRef {
    TerminalRef {
        environment_id: reference.environment_id.to_string(),
        core_id: reference.core_id.to_string(),
        terminal_id: reference.address.to_string(),
    }
}

fn ref_from_proto(proto: TerminalRef) -> Option<TerminalReference> {
    if proto.environment_id.is_empty() || proto.core_id.is_empty() || proto.terminal_id.is_empty() {
        return None;
    }
    TerminalReference::try_new(proto.environment_id, proto.core_id, proto.terminal_id)
}

fn delivery_to_proto(record: &DeliveryRecord) -> PushDeliveryStatus {
    let state = match record.state {
        DeliveryState::Pending => PushDeliveryState::Pending,
        DeliveryState::Submitted => PushDeliveryState::Submitted,
        DeliveryState::ProviderAccepted => PushDeliveryState::ProviderAccepted,
        DeliveryState::Failed => PushDeliveryState::Failed,
        DeliveryState::Unknown => PushDeliveryState::Unknown,
        DeliveryState::Suppressed => PushDeliveryState::Suppressed,
    };
    let read_at = record
        .read_at
        .map(|at| u64::try_from(at.0.max(0)).unwrap_or(0));
    let handled_at = record
        .handled_at
        .map(|at| u64::try_from(at.0.max(0)).unwrap_or(0));
    PushDeliveryStatus {
        state: state as i32,
        has_read_at: read_at.is_some(),
        read_at: read_at.unwrap_or(0),
        has_handled_at: handled_at.is_some(),
        handled_at: handled_at.unwrap_or(0),
    }
}

fn validate_register_push(req: RegisterPushRequest) -> Result<PushRegistrationInput, Trailer> {
    let invalid = || {
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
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
    manager: NotificationsManager,
}

impl NotificationsRpcService {
    pub fn new(manager: NotificationsManager) -> Self {
        Self { manager }
    }
}

impl<A> NotificationsService<A> for NotificationsRpcService
where
    A: RpcAuthorizer,
    A::TrustedRelayCtx: TrustedRelayCall,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn register_push(
        &self,
        caller: A::TrustedRelayCtx,
        request: RegisterPushRequest,
    ) -> Result<RegisterPushResponse, Trailer> {
        let registered = self.register_push_now(caller.relay_device_id(), request)?;
        // The Inbox feed starts on demand: without this, a newly trusted device gets no alert until
        // some client opens the Inbox, and requests raised before that count as history.
        self.manager.inner.inbox.ensure_projected().await;
        Ok(registered)
    }

    async fn open_inbox_from_push(
        &self,
        caller: A::WorkbenchCtx,
        request: OpenInboxFromPushRequest,
    ) -> Result<OpenInboxFromPushResponse, Trailer> {
        let device_id = caller
            .session_id()
            .strip_prefix("relay:")
            .and_then(|raw| DeviceId::try_from(raw.to_owned()).ok());

        let (delivery_id, explicit_target) = match request.target {
            Some(open_inbox_from_push_request::Target::DeliveryId(id)) => {
                if !is_valid_uuid(&id) {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
                        "Invalid delivery ID.",
                    ));
                }
                (Some(id), None)
            }
            Some(open_inbox_from_push_request::Target::Request(agent_req)) => {
                let Some(reference) = agent_req.reference.and_then(ref_from_proto) else {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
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
                        codes::INVALID_REQUEST,
                        "Invalid terminal reference.",
                    ));
                };
                (None, Some(OpenTarget::Terminal(reference)))
            }
            None => {
                return Err(Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
                    "Missing target.",
                ));
            }
        };

        let result = self
            .manager
            .open_inbox(device_id.as_ref(), delivery_id.as_deref(), explicit_target)
            .await
            .map_err(|code| match code {
                "delivery_unavailable" => Trailer::error(
                    StatusCode::NotFound,
                    codes::DELIVERY_UNAVAILABLE,
                    "Delivery is unavailable.",
                ),
                "session_required" => Trailer::error(
                    StatusCode::Unauthenticated,
                    codes::SESSION_REQUIRED,
                    "Session is no longer active.",
                ),
                _ => Trailer::error(
                    StatusCode::InvalidArgument,
                    codes::INVALID_REQUEST,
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
            delivery: result.delivery.as_ref().map(delivery_to_proto),
        })
    }

    fn report_handoff_focus(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ReportHandoffFocusRequest,
    ) -> impl Future<Output = Result<ReportHandoffFocusResponse, Trailer>> + Send {
        std::future::ready(self.report_handoff_focus_now(request))
    }

    fn report_handoff_presence(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ReportHandoffPresenceRequest,
    ) -> impl Future<Output = Result<ReportHandoffPresenceResponse, Trailer>> + Send {
        std::future::ready({
            self.manager.report_handoff_presence(
                request.away,
                UnixMs(i64::try_from(request.at).unwrap_or(i64::MAX)),
            );
            Ok(ReportHandoffPresenceResponse { reported: true })
        })
    }
}

// Handlers that complete without awaiting; the trait methods return them as ready futures.
impl NotificationsRpcService {
    fn report_handoff_focus_now(
        &self,
        request: ReportHandoffFocusRequest,
    ) -> Result<ReportHandoffFocusResponse, Trailer> {
        let target = match request.terminal {
            Some(t) => {
                if t.core_id.is_empty() || t.terminal_id.is_empty() {
                    return Err(Trailer::error(
                        StatusCode::InvalidArgument,
                        codes::INVALID_REQUEST,
                        "Invalid handoff terminal target.",
                    ));
                }
                Some(HandoffTarget {
                    core_id: t.core_id,
                    address: t.terminal_id,
                })
            }
            None => None,
        };
        self.manager.report_handoff_focus(
            target,
            UnixMs(i64::try_from(request.since).unwrap_or(i64::MAX)),
        );
        Ok(ReportHandoffFocusResponse { reported: true })
    }

    fn register_push_now(
        &self,
        relay_device_id: &str,
        request: RegisterPushRequest,
    ) -> Result<RegisterPushResponse, Trailer> {
        let input = validate_register_push(request)?;
        let device = DeviceId::try_from(relay_device_id.to_owned()).map_err(|_| {
            Trailer::error(
                StatusCode::InvalidArgument,
                codes::INVALID_REQUEST,
                "Invalid device identity.",
            )
        })?;
        self.manager.register_push(&device, &input).map_err(|err| {
            Trailer::error(
                StatusCode::Internal,
                codes::INVALID_REQUEST,
                err.to_string(),
            )
        })?;
        Ok(RegisterPushResponse { registered: true })
    }
}

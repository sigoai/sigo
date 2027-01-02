//! Private edge translation between `sigo.desktop_bridge.v1` protobuf frames and `AccountClient`.
//!
//! No `sigo_protocol` type ever leaves this module (ADR-0087 §9 & §10).

use prost::Message as _;
use sigo_protocol::desktop_bridge::v1::{
    AccountTokenResponse, AccountTokenStatus, BridgeError, CarrierStreamClosed, CarrierStreamData,
    CarrierStreamOpened, CarrierStreamReset, CloseWebTab, ConnectorSignInReturned,
    CreatedPersonalAccessTokenResult, DensityPreference, DesktopUpdatePhase, FindInView,
    FocusWebSurface, NativeToWeb, NavigateWebSurface, OwnerAccessActionResponse,
    PaletteSearchItemKind, PaletteSearchRequest, RightPanelState, SendKeptMessages,
    SensitiveAccountActionCompleted, SensitiveAccountActionError, SensitiveAccountActionResponse,
    SensitiveActionErrorCode, SessionCleared, SyncDesktopUpdate, SyncPreferences, SyncShortcuts,
    ThemePreference, ToggleRightPanel, WebFocusState, WebToNative, native_to_web,
    owner_access_action_request, owner_access_action_response, sensitive_account_action_request,
    sensitive_account_action_response, web_to_native,
};
use sigo_service_client::DeleteUserOutcome;
use sigo_service_client::EnvironmentLinkOutcome;
use sigo_service_client::ServiceError;
use sigo_types::id::{IdError, OperationId, SignInRequestId};
use sigo_types::secret::SecretString;

use crate::bridge_types::{
    BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeOwnerAccessAction,
    BridgePaletteSearchItemKind, BridgePaletteSearchLabel, BridgePaletteSearchResultItem,
    BridgePreferences, BridgeRightPanel, BridgeSensitiveErrorCode, BridgeThemePreference,
    BridgeUpdatePhase,
};
use crate::client::AccountClient;
use crate::error::{AccountError, BridgeDecodeError};
use crate::jwt::AccountJwt;
use crate::sensitive::{SensitiveAction, SensitiveActionResult};

pub(crate) async fn dispatch_bridge_frame(
    client: &AccountClient,
    frame: &[u8],
    on_sign_in_started: impl FnOnce(SignInRequestId),
) -> Result<Vec<u8>, BridgeDecodeError> {
    let incoming = WebToNative::decode(frame).map_err(BridgeDecodeError::Decode)?;
    let request_id = incoming.request_id;
    let active_origin = client.service_origin().as_str().to_owned();

    let payload = match incoming.payload {
        Some(web_to_native::Payload::RequestAccountToken(req)) => {
            if origin_matches(&req.service_origin, &active_origin) {
                match client.account_jwt(req.force_refresh).await {
                    Ok(jwt) => native_to_web::Payload::AccountToken(AccountTokenResponse {
                        status: AccountTokenStatus::Authenticated as i32,
                        service_origin: jwt.service_origin,
                        token: jwt.token.expose_secret().to_owned(),
                        expires_at_ms: jwt.expires_at_ms,
                        account_id: jwt.account_id.into_inner(),
                    }),
                    Err(AccountError::Unauthenticated | AccountError::SessionExpired) => {
                        native_to_web::Payload::AccountToken(AccountTokenResponse {
                            status: AccountTokenStatus::SignedOut as i32,
                            service_origin: active_origin,
                            token: String::new(),
                            expires_at_ms: 0,
                            account_id: String::new(),
                        })
                    }
                    Err(err) => native_to_web::Payload::Error(BridgeError {
                        code: "account_token_unavailable".into(),
                        message: err.to_string(),
                    }),
                }
            } else {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            }
        }
        Some(web_to_native::Payload::RequestNativeSignIn(req)) => {
            if !origin_matches(&req.service_origin, &active_origin) {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            } else if let Ok(jwt) = client.account_jwt(false).await {
                native_to_web::Payload::AccountToken(AccountTokenResponse {
                    status: AccountTokenStatus::Authenticated as i32,
                    service_origin: jwt.service_origin,
                    token: jwt.token.expose_secret().to_owned(),
                    expires_at_ms: jwt.expires_at_ms,
                    account_id: jwt.account_id.into_inner(),
                })
            } else if client.view_model().phase == crate::AccountPhase::SigningIn {
                // Never overwrite an active Desktop sign-in request with a duplicate browser launch.
                native_to_web::Payload::AccountToken(AccountTokenResponse {
                    status: AccountTokenStatus::SignedOut as i32,
                    service_origin: active_origin,
                    token: String::new(),
                    expires_at_ms: 0,
                    account_id: String::new(),
                })
            } else {
                match client.begin_desktop_sign_in_request().await {
                    Ok(request_id) => {
                        if let Some(request_id) = request_id {
                            on_sign_in_started(request_id);
                        }
                        native_to_web::Payload::AccountToken(AccountTokenResponse {
                            status: AccountTokenStatus::SignedOut as i32,
                            service_origin: active_origin,
                            token: String::new(),
                            expires_at_ms: 0,
                            account_id: String::new(),
                        })
                    }
                    Err(err) => native_to_web::Payload::Error(BridgeError {
                        code: "sign_in_failed".into(),
                        message: err.to_string(),
                    }),
                }
            }
        }
        Some(web_to_native::Payload::RequestSignOut(req)) => {
            if origin_matches(&req.service_origin, &active_origin) {
                match client.sign_out("web_request").await {
                    Ok(()) => native_to_web::Payload::SessionCleared(SessionCleared {
                        service_origin: active_origin,
                        reason: "signed_out".into(),
                    }),
                    Err(err) => native_to_web::Payload::Error(BridgeError {
                        code: "sign_out_failed".into(),
                        message: err.to_string(),
                    }),
                }
            } else {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            }
        }
        Some(web_to_native::Payload::SensitiveAccountAction(req)) => {
            if origin_matches(&req.service_origin, &active_origin) {
                let outcome = handle_sensitive_request(client, req.action).await;
                native_to_web::Payload::SensitiveAccountAction(SensitiveAccountActionResponse {
                    outcome: Some(outcome),
                })
            } else {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            }
        }
        Some(
            web_to_native::Payload::OpenExternalUrl(_)
            | web_to_native::Payload::OpenTerminalPane(_)
            | web_to_native::Payload::ReportWebRoute(_)
            | web_to_native::Payload::UpdatePreferences(_)
            | web_to_native::Payload::UpdateShortcuts(_)
            | web_to_native::Payload::WebSurfaceReady(_)
            | web_to_native::Payload::CarrierOpenStream(_)
            | web_to_native::Payload::CarrierStreamFrame(_)
            | web_to_native::Payload::CarrierCloseStream(_)
            | web_to_native::Payload::CarrierResetStream(_)
            | web_to_native::Payload::OwnerAccessAction(_)
            | web_to_native::Payload::ReportExplainerSummary(_)
            | web_to_native::Payload::SearchEverywhere(_)
            | web_to_native::Payload::ReportWaitingMentions(_)
            | web_to_native::Payload::ReportUnsyncedChanges(_)
            | web_to_native::Payload::ReportKeptMessages(_)
            | web_to_native::Payload::RequestDesktopUpdate(_)
            | web_to_native::Payload::PaletteSearchResponse(_)
            | web_to_native::Payload::OpenLivePreview(_)
            | web_to_native::Payload::ReportRightPanel(_),
        ) => native_to_web::Payload::Error(BridgeError {
            code: "non_account_payload".into(),
            message: "Navigation, sync, and carrier payloads must be routed through decode_bridge_incoming."
                .into(),
        }),
        None => native_to_web::Payload::Error(BridgeError {
            code: "empty_payload".into(),
            message: "Desktop bridge frame had no payload.".into(),
        }),
    };

    let response = NativeToWeb {
        request_id,
        payload: Some(payload),
    };
    Ok(response.encode_to_vec())
}

async fn handle_sensitive_request(
    client: &AccountClient,
    action: Option<sensitive_account_action_request::Action>,
) -> sensitive_account_action_response::Outcome {
    let translated = match action {
        Some(sensitive_account_action_request::Action::CreatePersonalAccessToken(pat)) => {
            SensitiveAction::CreatePersonalAccessToken {
                name: pat.name,
                expires_in_days: pat.expires_in_days,
            }
        }
        Some(sensitive_account_action_request::Action::LinkEnvironment(link)) => {
            let Ok(environment_id) = link.environment_id.parse() else {
                return sensitive_account_action_response::Outcome::Error(map_sensitive_error(
                    AccountError::InvalidRequest(
                        "Open Settings > Devices and select the computer again.".into(),
                    ),
                ));
            };
            SensitiveAction::LinkEnvironment {
                environment_id,
                name: link.name,
                proof_request: None,
            }
        }
        Some(sensitive_account_action_request::Action::ApproveDeviceCode(dev)) => {
            SensitiveAction::ApproveDeviceCode {
                user_code: dev.user_code,
                approve: dev.approve,
            }
        }
        Some(sensitive_account_action_request::Action::IssueAddDeviceLogin(add)) => {
            SensitiveAction::IssueAddDeviceLogin {
                cancel: add.cancel,
                token: (!add.token.is_empty()).then_some(add.token),
            }
        }
        Some(sensitive_account_action_request::Action::DeleteAccount(_)) => {
            SensitiveAction::DeleteAccount
        }
        None => {
            return sensitive_account_action_response::Outcome::Error(
                SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::InvalidRequest as i32,
                    message: "Missing sensitive account action.".into(),
                    http_status: 400,
                },
            );
        }
    };

    match client.execute_sensitive_action(translated).await {
        Ok(SensitiveActionResult::CreatedPersonalAccessToken(pat)) => {
            sensitive_account_action_response::Outcome::CreatedPersonalAccessToken(
                CreatedPersonalAccessTokenResult {
                    id: pat.id.into_inner(),
                    name: pat.name,
                    display_prefix: pat.display_prefix,
                    expires_at_ms: pat.expires_at,
                    created_at_ms: pat.created_at,
                    token: pat.token.expose_secret().to_owned(),
                },
            )
        }
        Ok(SensitiveActionResult::EnvironmentLinked {
            environment_id,
            outcome,
        }) => match outcome {
            EnvironmentLinkOutcome::Linked { .. } => {
                sensitive_account_action_response::Outcome::Completed(
                    SensitiveAccountActionCompleted {
                        detail: format!("linked:{environment_id}"),
                    },
                )
            }
            EnvironmentLinkOutcome::QuotaReached { quota } => {
                sensitive_account_action_response::Outcome::Error(SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::LimitReached as i32,
                    message: format!("Computer limit reached ({quota})."),
                    http_status: 409,
                })
            }
            EnvironmentLinkOutcome::EnvironmentTaken { .. }
            | EnvironmentLinkOutcome::ComputerActive { .. }
            | EnvironmentLinkOutcome::UnlinkPending
            | EnvironmentLinkOutcome::LinkPending => {
                sensitive_account_action_response::Outcome::Error(SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::ServiceError as i32,
                    message: "Environment link conflict.".into(),
                    http_status: 409,
                })
            }
        },
        Ok(SensitiveActionResult::DeviceCodeDecided {
            user_code,
            approved,
        }) => sensitive_account_action_response::Outcome::Completed(
            SensitiveAccountActionCompleted {
                detail: format!(
                    "{}:{user_code}",
                    if approved { "approved" } else { "denied" }
                ),
            },
        ),
        Ok(SensitiveActionResult::AddDeviceLoginIssued(issued)) => {
            sensitive_account_action_response::Outcome::Completed(
                SensitiveAccountActionCompleted {
                    detail: serde_json::json!({
                        "token": issued.token.expose_secret(),
                        "expiresAt": issued.expires_at,
                    })
                    .to_string(),
                },
            )
        }
        Ok(SensitiveActionResult::AddDeviceLoginCancelled) => {
            sensitive_account_action_response::Outcome::Completed(
                SensitiveAccountActionCompleted {
                    detail: "cancelled".into(),
                },
            )
        }
        Ok(SensitiveActionResult::AccountDeletion(outcome)) => match outcome {
            DeleteUserOutcome::Deleted => sensitive_account_action_response::Outcome::Completed(
                SensitiveAccountActionCompleted {
                    detail: "deleted".into(),
                },
            ),
            DeleteUserOutcome::OwnedWorkspacesRequireAction(_) => {
                sensitive_account_action_response::Outcome::Error(SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::Forbidden as i32,
                    message: "Transfer or delete multi-member Workspaces you own before deleting your account.".into(),
                    http_status: 409,
                })
            }
            DeleteUserOutcome::StaleSession => {
                sensitive_account_action_response::Outcome::Error(SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::Unauthenticated as i32,
                    message: "Sign in again before deleting your account.".into(),
                    http_status: 400,
                })
            }
            DeleteUserOutcome::AppleRevokeFailed => {
                sensitive_account_action_response::Outcome::Error(SensitiveAccountActionError {
                    code: SensitiveActionErrorCode::ServiceError as i32,
                    message: "Apple sign-in could not be revoked right now.".into(),
                    http_status: 503,
                })
            }
        },
        Err(err) => sensitive_account_action_response::Outcome::Error(map_sensitive_error(err)),
    }
}

fn map_sensitive_error(err: AccountError) -> SensitiveAccountActionError {
    match err {
        AccountError::ActionCancelled => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::Cancelled as i32,
            message: "Action cancelled by user.".into(),
            http_status: 0,
        },
        AccountError::Unauthenticated | AccountError::SessionExpired => {
            SensitiveAccountActionError {
                code: SensitiveActionErrorCode::Unauthenticated as i32,
                message: err.to_string(),
                http_status: 401,
            }
        }
        AccountError::LimitReached(message) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::LimitReached as i32,
            message,
            http_status: 409,
        },
        AccountError::Forbidden(message) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::Forbidden as i32,
            message,
            http_status: 403,
        },
        AccountError::InvalidRequest(message) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::InvalidRequest as i32,
            message,
            http_status: 400,
        },
        AccountError::Unsupported(message) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::Unsupported as i32,
            message,
            http_status: 501,
        },
        AccountError::Service(ServiceError::Unauthorized) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::Unauthenticated as i32,
            message: "Account session expired.".into(),
            http_status: 401,
        },
        AccountError::Service(ServiceError::Forbidden { .. }) => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::Forbidden as i32,
            message: "Operation forbidden.".into(),
            http_status: 403,
        },
        AccountError::Service(ServiceError::Status {
            status,
            code,
            message,
        }) => {
            let mapped = if status == 409 {
                SensitiveActionErrorCode::LimitReached
            } else if status == 400 {
                SensitiveActionErrorCode::InvalidRequest
            } else {
                SensitiveActionErrorCode::ServiceError
            };
            SensitiveAccountActionError {
                code: mapped as i32,
                message: message
                    .or(code)
                    .unwrap_or_else(|| format!("Service error ({status}).")),
                http_status: u32::from(status),
            }
        }
        other => SensitiveAccountActionError {
            code: SensitiveActionErrorCode::ServiceError as i32,
            message: other.to_string(),
            http_status: 500,
        },
    }
}

/// The frame that hands a page the answer of a connector sign-in. The answer holds a one-time code,
/// so it is no [`BridgeOutgoing`], which can be logged.
#[must_use]
pub fn encode_connector_sign_in_returned(answer: &SecretString) -> Vec<u8> {
    NativeToWeb {
        request_id: String::new(),
        payload: Some(native_to_web::Payload::ConnectorSignInReturned(
            ConnectorSignInReturned {
                answer: answer.expose_secret().to_owned(),
            },
        )),
    }
    .encode_to_vec()
}

pub(crate) fn encode_session_cleared_frame(service_origin: &str, reason: &str) -> Vec<u8> {
    NativeToWeb {
        request_id: String::new(),
        payload: Some(native_to_web::Payload::SessionCleared(SessionCleared {
            service_origin: service_origin.to_owned(),
            reason: reason.to_owned(),
        })),
    }
    .encode_to_vec()
}

pub(crate) fn encode_account_token_push_frame(jwt: &AccountJwt) -> Vec<u8> {
    NativeToWeb {
        request_id: String::new(),
        payload: Some(native_to_web::Payload::AccountToken(AccountTokenResponse {
            status: AccountTokenStatus::Authenticated as i32,
            service_origin: jwt.service_origin.clone(),
            token: jwt.token.expose_secret().to_owned(),
            expires_at_ms: jwt.expires_at_ms,
            account_id: jwt.account_id.to_string(),
        })),
    }
    .encode_to_vec()
}

const fn to_proto_update_phase(phase: BridgeUpdatePhase) -> DesktopUpdatePhase {
    match phase {
        BridgeUpdatePhase::Idle => DesktopUpdatePhase::Idle,
        BridgeUpdatePhase::Checking => DesktopUpdatePhase::Checking,
        BridgeUpdatePhase::Downloading => DesktopUpdatePhase::Downloading,
        BridgeUpdatePhase::Preparing => DesktopUpdatePhase::Preparing,
        BridgeUpdatePhase::Ready => DesktopUpdatePhase::Ready,
        BridgeUpdatePhase::Restarting => DesktopUpdatePhase::Restarting,
        BridgeUpdatePhase::Failed => DesktopUpdatePhase::Failed,
        BridgeUpdatePhase::UpToDate => DesktopUpdatePhase::UpToDate,
        BridgeUpdatePhase::Off => DesktopUpdatePhase::Off,
    }
}

fn from_proto_theme(raw: i32) -> BridgeThemePreference {
    match ThemePreference::try_from(raw) {
        Ok(ThemePreference::System) => BridgeThemePreference::System,
        Ok(ThemePreference::Dark) => BridgeThemePreference::Dark,
        Ok(ThemePreference::Light) => BridgeThemePreference::Light,
        _ => BridgeThemePreference::Unspecified,
    }
}

fn to_proto_theme(theme: BridgeThemePreference) -> i32 {
    match theme {
        BridgeThemePreference::Unspecified => ThemePreference::Unspecified as i32,
        BridgeThemePreference::System => ThemePreference::System as i32,
        BridgeThemePreference::Dark => ThemePreference::Dark as i32,
        BridgeThemePreference::Light => ThemePreference::Light as i32,
    }
}

fn from_proto_density(raw: i32) -> BridgeDensityPreference {
    match DensityPreference::try_from(raw) {
        Ok(DensityPreference::Comfortable) => BridgeDensityPreference::Comfortable,
        Ok(DensityPreference::Compact) => BridgeDensityPreference::Compact,
        _ => BridgeDensityPreference::Unspecified,
    }
}

fn to_proto_density(density: BridgeDensityPreference) -> i32 {
    match density {
        BridgeDensityPreference::Unspecified => DensityPreference::Unspecified as i32,
        BridgeDensityPreference::Comfortable => DensityPreference::Comfortable as i32,
        BridgeDensityPreference::Compact => DensityPreference::Compact as i32,
    }
}

fn to_proto_sensitive_error_code(code: BridgeSensitiveErrorCode) -> i32 {
    match code {
        BridgeSensitiveErrorCode::Unspecified => SensitiveActionErrorCode::Unspecified as i32,
        BridgeSensitiveErrorCode::Cancelled => SensitiveActionErrorCode::Cancelled as i32,
        BridgeSensitiveErrorCode::Unauthenticated => {
            SensitiveActionErrorCode::Unauthenticated as i32
        }
        BridgeSensitiveErrorCode::LimitReached => SensitiveActionErrorCode::LimitReached as i32,
        BridgeSensitiveErrorCode::Forbidden => SensitiveActionErrorCode::Forbidden as i32,
        BridgeSensitiveErrorCode::InvalidRequest => SensitiveActionErrorCode::InvalidRequest as i32,
        BridgeSensitiveErrorCode::ServiceError => SensitiveActionErrorCode::ServiceError as i32,
        BridgeSensitiveErrorCode::Unsupported => SensitiveActionErrorCode::Unsupported as i32,
    }
}

fn decode_id<T: std::str::FromStr<Err = IdError>>(value: &str) -> Result<T, BridgeDecodeError> {
    value
        .parse()
        .map_err(|_| BridgeDecodeError::InvalidFrame("Refresh this page and try again.".into()))
}

fn optional_id<T: std::str::FromStr<Err = IdError>>(
    value: &str,
) -> Result<Option<T>, BridgeDecodeError> {
    (!value.is_empty()).then(|| decode_id(value)).transpose()
}

fn from_proto_owner_access_action(
    action: owner_access_action_request::Action,
) -> Result<BridgeOwnerAccessAction, BridgeDecodeError> {
    Ok(match action {
        owner_access_action_request::Action::ListOwnerDevices(_) => {
            BridgeOwnerAccessAction::ListOwnerDevices
        }
        owner_access_action_request::Action::ApproveOwnerDevice(app) => {
            BridgeOwnerAccessAction::ApproveOwnerDevice {
                device_id: decode_id(&app.device_id)?,
                expected_code: (app.has_expected_approval || !app.expected_code.is_empty())
                    .then_some(app.expected_code),
                expected_expires_at_ms: app
                    .has_expected_approval
                    .then_some(app.expected_expires_at_ms),
            }
        }
        owner_access_action_request::Action::DenyOwnerDevice(req) => {
            BridgeOwnerAccessAction::DenyOwnerDevice {
                device_id: decode_id(&req.device_id)?,
            }
        }
        owner_access_action_request::Action::ConfirmOwnerDevice(req) => {
            BridgeOwnerAccessAction::ConfirmOwnerDevice {
                device_id: decode_id(&req.device_id)?,
            }
        }
        owner_access_action_request::Action::RevokeOwnerDevice(req) => {
            BridgeOwnerAccessAction::RevokeOwnerDevice {
                device_id: decode_id(&req.device_id)?,
            }
        }
        owner_access_action_request::Action::RestoreOwnerDevice(req) => {
            BridgeOwnerAccessAction::RestoreOwnerDevice {
                device_id: decode_id(&req.device_id)?,
            }
        }
        owner_access_action_request::Action::SetOwnerPolicy(req) => {
            BridgeOwnerAccessAction::SetOwnerPolicy { policy: req.policy }
        }
    })
}

/// Decodes a raw `sigo.desktop_bridge.v1.WebToNative` protobuf frame into a domain-neutral enum
/// so Layer 4 (`sigo-native`) can route navigation/sync frames without importing `sigo_protocol`.
pub fn decode_bridge_incoming(frame: &[u8]) -> Result<BridgeIncoming, BridgeDecodeError> {
    let incoming = WebToNative::decode(frame).map_err(BridgeDecodeError::Decode)?;
    let request_id = optional_id(&incoming.request_id)?;
    let decoded = match incoming.payload {
        Some(web_to_native::Payload::RequestNativeSignIn(req)) => BridgeIncoming::AccountRequest {
            request_id,
            passive_sign_in: req.reason != "user_action",
        },
        Some(
            web_to_native::Payload::RequestAccountToken(_)
            | web_to_native::Payload::RequestSignOut(_)
            | web_to_native::Payload::SensitiveAccountAction(_),
        ) => BridgeIncoming::AccountRequest {
            request_id,
            passive_sign_in: false,
        },
        Some(web_to_native::Payload::OpenExternalUrl(_)) => {
            return Err(BridgeDecodeError::Retired("open_external_url"));
        }
        Some(web_to_native::Payload::OpenLivePreview(intent)) => BridgeIncoming::OpenLivePreview {
            request_id,
            environment_id: decode_id(&intent.environment_id)?,
            bot_id: decode_id(&intent.bot_id)?,
            attempt_id: decode_id(&intent.attempt_id)?,
            title: intent.title,
            wake: intent.wake,
        },
        Some(web_to_native::Payload::OpenTerminalPane(intent)) => {
            BridgeIncoming::OpenTerminalPane {
                request_id,
                environment_id: optional_id(&intent.environment_id)?,
                terminal_id: decode_id(&intent.terminal_id)?,
                core_id: optional_id(&intent.core_id)?,
                peek: intent.peek,
            }
        }
        Some(web_to_native::Payload::ReportWebRoute(report)) => BridgeIncoming::ReportWebRoute {
            request_id,
            tab_id: decode_id(&report.tab_id)?,
            route: report.route,
            title: report.title,
            peek: report.peek,
        },
        Some(web_to_native::Payload::ReportRightPanel(report)) => {
            BridgeIncoming::ReportRightPanel {
                tab_id: decode_id(&report.tab_id)?,
                panel: match RightPanelState::try_from(report.state) {
                    Ok(RightPanelState::None) => BridgeRightPanel::None,
                    Ok(RightPanelState::BotHomeClosed) => BridgeRightPanel::BotHomeClosed,
                    Ok(RightPanelState::BotHomeOpen) => BridgeRightPanel::BotHomeOpen,
                    Ok(RightPanelState::Unspecified) | Err(_) => {
                        return Err(BridgeDecodeError::InvalidFrame(
                            "ReportRightPanel has invalid or unspecified state.".into(),
                        ));
                    }
                },
            }
        }
        Some(web_to_native::Payload::UpdatePreferences(intent)) => {
            BridgeIncoming::UpdatePreferences {
                request_id,
                preferences: BridgePreferences {
                    theme: from_proto_theme(intent.theme),
                    density: from_proto_density(intent.density),
                    reduced_motion: intent.reduced_motion,
                },
            }
        }
        Some(web_to_native::Payload::UpdateShortcuts(intent)) => BridgeIncoming::UpdateShortcuts {
            request_id,
            preferences_json: intent.preferences_json,
        },
        Some(web_to_native::Payload::WebSurfaceReady(ready)) => BridgeIncoming::WebSurfaceReady {
            request_id,
            route: ready.route,
            mounted_tabs: ready.mounted_tabs,
        },
        Some(web_to_native::Payload::CarrierOpenStream(open)) => {
            BridgeIncoming::CarrierOpenStream {
                request_id,
                stream_id: open.stream_id,
                environment_id: decode_id(&open.environment_id)?,
                priority: open.priority,
                compressible: open.compressible,
                open_header: open.open_header,
            }
        }
        Some(web_to_native::Payload::CarrierStreamFrame(frame)) => {
            BridgeIncoming::CarrierStreamFrame {
                request_id,
                stream_id: frame.stream_id,
                data: frame.data,
                end_stream: frame.end_stream,
            }
        }
        Some(web_to_native::Payload::CarrierCloseStream(close)) => {
            BridgeIncoming::CarrierCloseStream {
                request_id,
                stream_id: close.stream_id,
            }
        }
        Some(web_to_native::Payload::CarrierResetStream(reset)) => {
            BridgeIncoming::CarrierResetStream {
                request_id,
                stream_id: reset.stream_id,
                reason: reset.reason,
            }
        }
        Some(web_to_native::Payload::OwnerAccessAction(req)) => BridgeIncoming::OwnerAccessAction {
            request_id,
            environment_id: decode_id(&req.environment_id)?,
            action: req.action.map(from_proto_owner_access_action).transpose()?,
        },
        Some(web_to_native::Payload::ReportExplainerSummary(summary)) => {
            if summary.has_unread && !summary.available {
                return Err(BridgeDecodeError::InvalidFrame(
                    "Explainer summary cannot report unread when unavailable.".into(),
                ));
            }
            BridgeIncoming::ReportExplainerSummary {
                request_id,
                available: summary.available,
                count: summary.count,
                has_unread: summary.has_unread,
            }
        }
        Some(web_to_native::Payload::SearchEverywhere(intent)) => {
            BridgeIncoming::SearchEverywhere {
                query: intent.query,
            }
        }
        Some(web_to_native::Payload::ReportWaitingMentions(report)) => {
            BridgeIncoming::ReportWaitingMentions {
                waiting: report.waiting,
            }
        }
        Some(web_to_native::Payload::ReportUnsyncedChanges(report)) => {
            BridgeIncoming::ReportUnsyncedChanges {
                changes: report.changes,
                sync_stopped: report.sync_stopped,
            }
        }
        Some(web_to_native::Payload::ReportKeptMessages(report)) => {
            BridgeIncoming::ReportKeptMessages {
                count: report.count,
            }
        }
        Some(web_to_native::Payload::RequestDesktopUpdate(_)) => {
            BridgeIncoming::RequestDesktopUpdate
        }
        Some(web_to_native::Payload::PaletteSearchResponse(resp)) => {
            const MAX_PALETTE_ITEMS: usize = 100;
            const MAX_QUERY_LEN: usize = 512;
            if resp.query.len() > MAX_QUERY_LEN {
                return Err(BridgeDecodeError::InvalidFrame(
                    "PaletteSearchResponse query exceeds maximum length.".into(),
                ));
            }
            if resp.items.len() > MAX_PALETTE_ITEMS {
                return Err(BridgeDecodeError::InvalidFrame(
                    "PaletteSearchResponse exceeds maximum item count.".into(),
                ));
            }
            let mut items = Vec::with_capacity(resp.items.len());
            for item in resp.items {
                let kind = match PaletteSearchItemKind::try_from(item.kind) {
                    Ok(PaletteSearchItemKind::Task) => BridgePaletteSearchItemKind::Task,
                    Ok(PaletteSearchItemKind::Document) => BridgePaletteSearchItemKind::Document,
                    Ok(PaletteSearchItemKind::Explainer) => BridgePaletteSearchItemKind::Explainer,
                    Ok(PaletteSearchItemKind::Project) => BridgePaletteSearchItemKind::Project,
                    _ => {
                        return Err(BridgeDecodeError::InvalidFrame(
                            "PaletteSearchResultItem has invalid or unspecified kind.".into(),
                        ));
                    }
                };
                if item.id.trim().is_empty() || item.title.trim().is_empty() {
                    return Err(BridgeDecodeError::InvalidFrame(
                        "PaletteSearchResultItem requires non-empty id and title.".into(),
                    ));
                }
                if item.labels.iter().any(|label| label.name.trim().is_empty()) {
                    return Err(BridgeDecodeError::InvalidFrame(
                        "PaletteSearchLabel requires a non-empty name.".into(),
                    ));
                }
                if !item.route.starts_with('/') || item.route.starts_with("//") {
                    return Err(BridgeDecodeError::InvalidFrame(
                        "PaletteSearchResultItem route must be an in-app relative path.".into(),
                    ));
                }
                items.push(BridgePaletteSearchResultItem {
                    kind,
                    id: decode_id(&item.id)?,
                    title: item.title,
                    subtitle: item.subtitle,
                    route: item.route,
                    workspace_id: optional_id(&item.workspace_id)?,
                    workspace_name: item.workspace_name,
                    unread: item.unread,
                    labels: item
                        .labels
                        .into_iter()
                        .map(|label| BridgePaletteSearchLabel {
                            name: label.name,
                            color: label.color,
                        })
                        .collect(),
                });
            }
            BridgeIncoming::PaletteSearchResponse {
                request_id,
                query: resp.query,
                items,
            }
        }
        None => BridgeIncoming::Empty { request_id },
    };
    Ok(decoded)
}

/// Encodes a domain-neutral `BridgeOutgoing` message into a `sigo.desktop_bridge.v1.NativeToWeb`
/// protobuf wire frame.
#[must_use]
pub fn encode_bridge_outgoing(outgoing: &BridgeOutgoing) -> Vec<u8> {
    let envelope = match outgoing {
        BridgeOutgoing::NavigateWebSurface {
            request_id,
            tab_id,
            route,
            activate,
            peek,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::NavigateWebSurface(
                NavigateWebSurface {
                    tab_id: tab_id.to_string(),
                    route: route.clone(),
                    activate: *activate,
                    peek: *peek,
                },
            )),
        },
        BridgeOutgoing::CloseWebTab { request_id, tab_id } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::CloseWebTab(CloseWebTab {
                tab_id: tab_id.to_string(),
            })),
        },
        BridgeOutgoing::SyncPreferences {
            request_id,
            theme,
            density,
            reduced_motion,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::SyncPreferences(SyncPreferences {
                theme: to_proto_theme(*theme),
                density: to_proto_density(*density),
                reduced_motion: *reduced_motion,
            })),
        },
        BridgeOutgoing::SyncShortcuts {
            request_id,
            preferences_json,
            global_keystrokes,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::SyncShortcuts(SyncShortcuts {
                preferences_json: preferences_json.clone(),
                global_keystrokes: global_keystrokes.clone(),
            })),
        },
        BridgeOutgoing::FocusWebSurface {
            request_id,
            tab_id,
            restore_caret,
            generation,
            route,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::FocusWebSurface(FocusWebSurface {
                tab_id: tab_id.to_string(),
                restore_caret: *restore_caret,
                generation: *generation,
                route: route.clone(),
            })),
        },
        BridgeOutgoing::WebFocusState {
            page_focused,
            generation,
        } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::WebFocusState(WebFocusState {
                page_focused: *page_focused,
                generation: *generation,
            })),
        },
        BridgeOutgoing::ToggleRightPanel { tab_id } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::ToggleRightPanel(ToggleRightPanel {
                tab_id: tab_id.to_string(),
            })),
        },
        BridgeOutgoing::FindInView => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::FindInView(FindInView {})),
        },
        BridgeOutgoing::SendKeptMessages => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::SendKeptMessages(
                SendKeptMessages {},
            )),
        },
        BridgeOutgoing::SyncDesktopUpdate {
            phase,
            version,
            percent,
        } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::SyncDesktopUpdate(
                SyncDesktopUpdate {
                    phase: to_proto_update_phase(*phase).into(),
                    version: version.clone(),
                    percent: *percent,
                },
            )),
        },
        BridgeOutgoing::SessionCleared {
            service_origin,
            reason,
        } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::SessionCleared(SessionCleared {
                service_origin: service_origin.clone(),
                reason: reason.clone(),
            })),
        },
        BridgeOutgoing::Error {
            request_id,
            code,
            message,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::Error(BridgeError {
                code: code.clone(),
                message: message.clone(),
            })),
        },
        BridgeOutgoing::AccountSignedOut {
            request_id,
            service_origin,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::AccountToken(AccountTokenResponse {
                status: AccountTokenStatus::SignedOut as i32,
                service_origin: service_origin.clone(),
                token: String::new(),
                expires_at_ms: 0,
                account_id: String::new(),
            })),
        },
        BridgeOutgoing::CarrierStreamOpened { stream_id } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::CarrierStreamOpened(
                CarrierStreamOpened {
                    stream_id: *stream_id,
                },
            )),
        },
        BridgeOutgoing::CarrierStreamData { stream_id, data } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::CarrierStreamData(
                CarrierStreamData {
                    stream_id: *stream_id,
                    data: data.clone(),
                },
            )),
        },
        BridgeOutgoing::CarrierStreamClosed { stream_id } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::CarrierStreamClosed(
                CarrierStreamClosed {
                    stream_id: *stream_id,
                },
            )),
        },
        BridgeOutgoing::CarrierStreamReset {
            stream_id,
            status_code,
            domain_code,
            message,
        } => NativeToWeb {
            request_id: String::new(),
            payload: Some(native_to_web::Payload::CarrierStreamReset(
                CarrierStreamReset {
                    stream_id: *stream_id,
                    status_code: *status_code,
                    domain_code: domain_code.clone(),
                    message: message.clone(),
                },
            )),
        },
        BridgeOutgoing::OwnerAccessActionPayload {
            request_id,
            payload_json,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::OwnerAccessAction(
                OwnerAccessActionResponse {
                    outcome: Some(owner_access_action_response::Outcome::PayloadJson(
                        payload_json.clone(),
                    )),
                },
            )),
        },
        BridgeOutgoing::OwnerAccessActionError {
            request_id,
            code,
            message,
            http_status,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::OwnerAccessAction(
                OwnerAccessActionResponse {
                    outcome: Some(owner_access_action_response::Outcome::Error(
                        SensitiveAccountActionError {
                            code: to_proto_sensitive_error_code(*code),
                            message: message.clone(),
                            http_status: *http_status,
                        },
                    )),
                },
            )),
        },
        BridgeOutgoing::PaletteSearchRequest {
            request_id,
            query,
            limit,
        } => NativeToWeb {
            request_id: request_id
                .as_ref()
                .map_or_else(String::new, OperationId::to_string),
            payload: Some(native_to_web::Payload::PaletteSearchRequest(
                PaletteSearchRequest {
                    query: query.clone(),
                    limit: *limit,
                },
            )),
        },
    };
    envelope.encode_to_vec()
}

fn origin_matches(requested: &str, active: &str) -> bool {
    requested.is_empty() || requested == active
}

fn origin_mismatch_payload(requested: &str, active: &str) -> native_to_web::Payload {
    native_to_web::Payload::Error(BridgeError {
        code: "origin_mismatch".into(),
        message: format!("Requested service origin {requested} does not match active {active}."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_frame_retains_protobuf_cause() {
        let error = decode_bridge_incoming(&[0xff]).unwrap_err();
        assert!(std::error::Error::source(&error).is_some());
    }

    #[test]
    fn open_terminal_accepts_an_implicit_local_target_but_requires_a_terminal() {
        let frame = |terminal_id: &str, environment_id: &str, core_id: &str| {
            WebToNative {
                request_id: String::new(),
                payload: Some(web_to_native::Payload::OpenTerminalPane(
                    sigo_protocol::desktop_bridge::v1::OpenTerminalPaneIntent {
                        terminal_id: terminal_id.into(),
                        environment_id: environment_id.into(),
                        core_id: core_id.into(),
                        peek: false,
                    },
                )),
            }
            .encode_to_vec()
        };
        assert_eq!(
            decode_bridge_incoming(&frame("t7", "", "")).unwrap(),
            BridgeIncoming::OpenTerminalPane {
                request_id: None,
                terminal_id: "t7".parse().unwrap(),
                environment_id: None,
                core_id: None,
                peek: false,
            }
        );
        assert!(decode_bridge_incoming(&frame("", "", "")).is_err());
        assert!(decode_bridge_incoming(&frame("t7", "\n", "")).is_err());
        assert!(decode_bridge_incoming(&frame("t7", "", "\n")).is_err());
    }

    #[test]
    fn decodes_navigation_and_sync_incoming_frames() {
        let open_ext = WebToNative {
            request_id: "r1".into(),
            payload: Some(web_to_native::Payload::OpenExternalUrl(
                sigo_protocol::desktop_bridge::v1::OpenExternalUrlIntent {
                    url: "https://sigo.sh".into(),
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&open_ext).unwrap_err(),
            BridgeDecodeError::Retired("open_external_url")
        );

        let preview = WebToNative {
            request_id: "r2".into(),
            payload: Some(web_to_native::Payload::OpenLivePreview(
                sigo_protocol::desktop_bridge::v1::OpenLivePreviewIntent {
                    environment_id: "env-1".into(),
                    bot_id: "bot-1".into(),
                    attempt_id: "attempt-1".into(),
                    title: "Pay page".into(),
                    wake: true,
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&preview).unwrap(),
            BridgeIncoming::OpenLivePreview {
                request_id: Some("r2".parse().unwrap()),
                environment_id: "env-1".parse().unwrap(),
                bot_id: "bot-1".parse().unwrap(),
                attempt_id: "attempt-1".parse().unwrap(),
                title: "Pay page".into(),
                wake: true,
            }
        );

        let prefs = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::UpdatePreferences(
                sigo_protocol::desktop_bridge::v1::UpdatePreferencesIntent {
                    theme: ThemePreference::Light as i32,
                    density: DensityPreference::Compact as i32,
                    reduced_motion: Some(true),
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&prefs).unwrap(),
            BridgeIncoming::UpdatePreferences {
                request_id: None,
                preferences: BridgePreferences {
                    theme: BridgeThemePreference::Light,
                    density: BridgeDensityPreference::Compact,
                    reduced_motion: Some(true),
                },
            }
        );

        let ready = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::WebSurfaceReady(
                sigo_protocol::desktop_bridge::v1::WebSurfaceReady {
                    route: "/payments/tasks".into(),
                    mounted_tabs: 2,
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&ready).unwrap(),
            BridgeIncoming::WebSurfaceReady {
                request_id: None,
                route: "/payments/tasks".into(),
                mounted_tabs: 2,
            }
        );
    }

    #[test]
    fn encodes_outgoing_navigation_and_sync_frames() {
        let nav_bytes = encode_bridge_outgoing(&BridgeOutgoing::NavigateWebSurface {
            request_id: None,
            tab_id: "tab-1".parse().unwrap(),
            route: "/explainers/exp-1".into(),
            activate: true,
            peek: true,
        });
        let decoded = NativeToWeb::decode(nav_bytes.as_slice()).unwrap();
        assert!(matches!(
            decoded.payload,
            Some(native_to_web::Payload::NavigateWebSurface(nav))
                if nav.tab_id == "tab-1" && nav.route == "/explainers/exp-1" && nav.activate && nav.peek
        ));

        let focus_bytes = encode_bridge_outgoing(&BridgeOutgoing::FocusWebSurface {
            request_id: None,
            tab_id: "tab-1".parse().unwrap(),
            restore_caret: true,
            generation: 7,
            route: "/payments/tasks/PAY-1".into(),
        });
        let decoded_focus = NativeToWeb::decode(focus_bytes.as_slice()).unwrap();
        assert!(matches!(
            decoded_focus.payload,
            Some(native_to_web::Payload::FocusWebSurface(f))
                if f.tab_id == "tab-1"
                    && f.restore_caret
                    && f.generation == 7
                    && f.route == "/payments/tasks/PAY-1"
        ));
        let state_bytes = encode_bridge_outgoing(&BridgeOutgoing::WebFocusState {
            page_focused: false,
            generation: 8,
        });
        let decoded_state = NativeToWeb::decode(state_bytes.as_slice()).unwrap();
        assert!(matches!(
            decoded_state.payload,
            Some(native_to_web::Payload::WebFocusState(s))
                if !s.page_focused && s.generation == 8
        ));
    }

    #[test]
    fn right_panel_frames_carry_a_known_state_only() {
        let report = |state: i32| {
            decode_bridge_incoming(
                &WebToNative {
                    request_id: String::new(),
                    payload: Some(web_to_native::Payload::ReportRightPanel(
                        sigo_protocol::desktop_bridge::v1::ReportRightPanel {
                            tab_id: "tab-1".into(),
                            state,
                        },
                    )),
                }
                .encode_to_vec(),
            )
        };
        for (state, panel) in [
            (1, BridgeRightPanel::None),
            (2, BridgeRightPanel::BotHomeClosed),
            (3, BridgeRightPanel::BotHomeOpen),
        ] {
            assert_eq!(
                report(state).unwrap(),
                BridgeIncoming::ReportRightPanel {
                    tab_id: "tab-1".parse().unwrap(),
                    panel,
                }
            );
        }
        for state in [0, 4, -1] {
            assert!(matches!(
                report(state),
                Err(BridgeDecodeError::InvalidFrame(_))
            ));
        }

        let toggle = encode_bridge_outgoing(&BridgeOutgoing::ToggleRightPanel {
            tab_id: "tab-1".parse().unwrap(),
        });
        assert!(matches!(
            NativeToWeb::decode(toggle.as_slice()).unwrap().payload,
            Some(native_to_web::Payload::ToggleRightPanel(toggle)) if toggle.tab_id == "tab-1"
        ));

        let find = encode_bridge_outgoing(&BridgeOutgoing::FindInView);
        assert!(matches!(
            NativeToWeb::decode(find.as_slice()).unwrap().payload,
            Some(native_to_web::Payload::FindInView(_))
        ));

        let update = encode_bridge_outgoing(&BridgeOutgoing::SyncDesktopUpdate {
            phase: BridgeUpdatePhase::Downloading,
            version: "0.2.0".into(),
            percent: 45,
        });
        assert!(matches!(
            NativeToWeb::decode(update.as_slice()).unwrap().payload,
            Some(native_to_web::Payload::SyncDesktopUpdate(update))
                if update.phase() == DesktopUpdatePhase::Downloading
                    && update.version == "0.2.0"
                    && update.percent == 45
        ));

        let returned =
            encode_connector_sign_in_returned(&"code=one-time&state=s".to_owned().into());
        assert!(matches!(
            NativeToWeb::decode(returned.as_slice()).unwrap().payload,
            Some(native_to_web::Payload::ConnectorSignInReturned(back))
                if back.answer == "code=one-time&state=s"
        ));
    }

    #[test]
    fn decodes_and_encodes_carrier_and_owner_access_bridge_frames() {
        let open_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::CarrierOpenStream(
                sigo_protocol::desktop_bridge::v1::CarrierOpenStream {
                    stream_id: 3,
                    environment_id: "env-1".into(),
                    priority: 0,
                    compressible: false,
                    open_header: vec![1, 2, 3],
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&open_bytes).unwrap(),
            BridgeIncoming::CarrierOpenStream {
                request_id: None,
                stream_id: 3,
                environment_id: "env-1".parse().unwrap(),
                priority: 0,
                compressible: false,
                open_header: vec![1, 2, 3],
            }
        );

        let owner_bytes = WebToNative {
            request_id: "oa-1".into(),
            payload: Some(web_to_native::Payload::OwnerAccessAction(
                sigo_protocol::desktop_bridge::v1::OwnerAccessActionRequest {
                    environment_id: "env-1".into(),
                    action: Some(owner_access_action_request::Action::ApproveOwnerDevice(
                        sigo_protocol::desktop_bridge::v1::ApproveOwnerDeviceIntent {
                            device_id: "a".repeat(64),
                            expected_code: "ABCD-EFGH".into(),
                            has_expected_approval: true,
                            expected_expires_at_ms: 42_000,
                        },
                    )),
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&owner_bytes).unwrap(),
            BridgeIncoming::OwnerAccessAction {
                request_id: Some("oa-1".parse().unwrap()),
                environment_id: "env-1".parse().unwrap(),
                action: Some(BridgeOwnerAccessAction::ApproveOwnerDevice {
                    device_id: "a".repeat(64).parse().unwrap(),
                    expected_code: Some("ABCD-EFGH".into()),
                    expected_expires_at_ms: Some(42_000),
                }),
            }
        );

        let reset_bytes = encode_bridge_outgoing(&BridgeOutgoing::CarrierStreamReset {
            stream_id: 3,
            status_code: 7,
            domain_code: "carrier_service_denied".into(),
            message: "denied".into(),
        });
        let decoded_reset = NativeToWeb::decode(reset_bytes.as_slice()).unwrap();
        assert!(matches!(
            decoded_reset.payload,
            Some(native_to_web::Payload::CarrierStreamReset(r))
                if r.stream_id == 3 && r.status_code == 7 && r.domain_code == "carrier_service_denied"
        ));

        let oa_err_bytes = encode_bridge_outgoing(&BridgeOutgoing::OwnerAccessActionError {
            request_id: Some("oa-1".parse().unwrap()),
            code: BridgeSensitiveErrorCode::Cancelled,
            message: "Action cancelled by user.".into(),
            http_status: 0,
        });
        let decoded_oa = NativeToWeb::decode(oa_err_bytes.as_slice()).unwrap();
        assert_eq!(decoded_oa.request_id, "oa-1");
        assert!(matches!(
            decoded_oa.payload,
            Some(native_to_web::Payload::OwnerAccessAction(OwnerAccessActionResponse {
                outcome: Some(owner_access_action_response::Outcome::Error(err))
            })) if err.code == SensitiveActionErrorCode::Cancelled as i32
        ));
    }

    #[test]
    fn decodes_and_validates_explainer_summary_and_palette_search_frames() {
        let summary_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::ReportExplainerSummary(
                sigo_protocol::desktop_bridge::v1::ReportExplainerSummary {
                    available: true,
                    count: 4,
                    has_unread: true,
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&summary_bytes).unwrap(),
            BridgeIncoming::ReportExplainerSummary {
                request_id: None,
                available: true,
                count: 4,
                has_unread: true,
            }
        );

        let search_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::SearchEverywhere(
                sigo_protocol::desktop_bridge::v1::SearchEverywhereIntent {
                    query: "payout".into(),
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&search_bytes).unwrap(),
            BridgeIncoming::SearchEverywhere {
                query: "payout".into()
            }
        );

        let mentions_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::ReportWaitingMentions(
                sigo_protocol::desktop_bridge::v1::ReportWaitingMentions { waiting: true },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&mentions_bytes).unwrap(),
            BridgeIncoming::ReportWaitingMentions { waiting: true }
        );

        let unsynced_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::ReportUnsyncedChanges(
                sigo_protocol::desktop_bridge::v1::ReportUnsyncedChanges {
                    changes: 3,
                    sync_stopped: true,
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&unsynced_bytes).unwrap(),
            BridgeIncoming::ReportUnsyncedChanges {
                changes: 3,
                sync_stopped: true,
            }
        );

        let kept_bytes = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::ReportKeptMessages(
                sigo_protocol::desktop_bridge::v1::ReportKeptMessages { count: 2 },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&kept_bytes).unwrap(),
            BridgeIncoming::ReportKeptMessages { count: 2 }
        );

        // Invalid: unread=true when available=false must fail closed.
        let invalid_summary = WebToNative {
            request_id: String::new(),
            payload: Some(web_to_native::Payload::ReportExplainerSummary(
                sigo_protocol::desktop_bridge::v1::ReportExplainerSummary {
                    available: false,
                    count: 0,
                    has_unread: true,
                },
            )),
        }
        .encode_to_vec();
        assert!(decode_bridge_incoming(&invalid_summary).is_err());

        // Valid PaletteSearchResponse.
        let resp_bytes = WebToNative {
            request_id: "ps-1".into(),
            payload: Some(web_to_native::Payload::PaletteSearchResponse(
                sigo_protocol::desktop_bridge::v1::PaletteSearchResponse {
                    query: "auth".into(),
                    items: vec![
                        sigo_protocol::desktop_bridge::v1::PaletteSearchResultItem {
                            kind: PaletteSearchItemKind::Task as i32,
                            id: "task-1".into(),
                            title: "Fix OAuth".into(),
                            subtitle: "Payments".into(),
                            route: "/payments/tasks/PAY-1".into(),
                            workspace_id: "ws-1".into(),
                            workspace_name: "Payments".into(),
                            unread: false,
                            labels: vec![sigo_protocol::desktop_bridge::v1::PaletteSearchLabel {
                                name: "Auth".into(),
                                color: "label-blue".into(),
                            }],
                        },
                        sigo_protocol::desktop_bridge::v1::PaletteSearchResultItem {
                            kind: PaletteSearchItemKind::Project as i32,
                            id: "project-1".into(),
                            title: "Auth cleanup".into(),
                            subtitle: "Payments · In progress".into(),
                            route: "/payments/projects/auth-cleanup-0123456789ab".into(),
                            workspace_id: "ws-1".into(),
                            workspace_name: "Payments".into(),
                            unread: false,
                            labels: Vec::new(),
                        },
                        sigo_protocol::desktop_bridge::v1::PaletteSearchResultItem {
                            kind: PaletteSearchItemKind::Explainer as i32,
                            id: "exp-1".into(),
                            title: "How auth works".into(),
                            subtitle: "Explainer".into(),
                            route: "/explainers/exp-1".into(),
                            workspace_id: String::new(),
                            workspace_name: String::new(),
                            unread: true,
                            labels: Vec::new(),
                        },
                    ],
                },
            )),
        }
        .encode_to_vec();
        assert_eq!(
            decode_bridge_incoming(&resp_bytes).unwrap(),
            BridgeIncoming::PaletteSearchResponse {
                request_id: Some("ps-1".parse().unwrap()),
                query: "auth".into(),
                items: vec![
                    BridgePaletteSearchResultItem {
                        kind: BridgePaletteSearchItemKind::Task,
                        id: "task-1".parse().unwrap(),
                        title: "Fix OAuth".into(),
                        subtitle: "Payments".into(),
                        route: "/payments/tasks/PAY-1".into(),
                        workspace_id: Some("ws-1".parse().unwrap()),
                        workspace_name: "Payments".into(),
                        unread: false,
                        labels: vec![BridgePaletteSearchLabel {
                            name: "Auth".into(),
                            color: "label-blue".into()
                        }],
                    },
                    BridgePaletteSearchResultItem {
                        kind: BridgePaletteSearchItemKind::Project,
                        id: "project-1".parse().unwrap(),
                        title: "Auth cleanup".into(),
                        subtitle: "Payments · In progress".into(),
                        route: "/payments/projects/auth-cleanup-0123456789ab".into(),
                        workspace_id: Some("ws-1".parse().unwrap()),
                        workspace_name: "Payments".into(),
                        unread: false,
                        labels: Vec::new(),
                    },
                    BridgePaletteSearchResultItem {
                        kind: BridgePaletteSearchItemKind::Explainer,
                        id: "exp-1".parse().unwrap(),
                        title: "How auth works".into(),
                        subtitle: "Explainer".into(),
                        route: "/explainers/exp-1".into(),
                        workspace_id: None,
                        workspace_name: String::new(),
                        unread: true,
                        labels: Vec::new(),
                    },
                ],
            }
        );

        // Invalid route (external URL or protocol-relative) must fail closed.
        let bad_route = WebToNative {
            request_id: "ps-2".into(),
            payload: Some(web_to_native::Payload::PaletteSearchResponse(
                sigo_protocol::desktop_bridge::v1::PaletteSearchResponse {
                    query: "auth".into(),
                    items: vec![sigo_protocol::desktop_bridge::v1::PaletteSearchResultItem {
                        kind: PaletteSearchItemKind::Document as i32,
                        id: "doc-1".into(),
                        title: "Evil".into(),
                        subtitle: String::new(),
                        route: "https://evil.example".into(),
                        workspace_id: String::new(),
                        workspace_name: String::new(),
                        unread: false,
                        labels: Vec::new(),
                    }],
                },
            )),
        }
        .encode_to_vec();
        assert!(decode_bridge_incoming(&bad_route).is_err());

        // Encode outgoing PaletteSearchRequest.
        let req_bytes = encode_bridge_outgoing(&BridgeOutgoing::PaletteSearchRequest {
            request_id: Some("ps-1".parse().unwrap()),
            query: "auth".into(),
            limit: 20,
        });
        let decoded_req = NativeToWeb::decode(req_bytes.as_slice()).unwrap();
        assert_eq!(decoded_req.request_id, "ps-1");
        assert!(matches!(
            decoded_req.payload,
            Some(native_to_web::Payload::PaletteSearchRequest(req))
                if req.query == "auth" && req.limit == 20
        ));
    }
}

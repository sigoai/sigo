//! Private edge translation between `sigo.desktop_bridge.v1` protobuf frames and `AccountClient`.
//!
//! No `sigo_protocol` type ever leaves this module (ADR-0087 §9 & §10).

use prost::Message as _;
use sigo_protocol::desktop_bridge::v1::{
    AccountTokenResponse, AccountTokenStatus, BridgeError, CreatedPersonalAccessTokenResult,
    NativeToWeb, SensitiveAccountActionCompleted, SensitiveAccountActionError,
    SensitiveAccountActionResponse, SensitiveActionErrorCode, SessionCleared, WebToNative,
    native_to_web, sensitive_account_action_request, sensitive_account_action_response,
    web_to_native,
};
use sigo_service_client::ServiceError;
use sigo_service_client::account::DeleteUserOutcome;
use sigo_service_client::environments::EnvironmentLinkOutcome;

use crate::client::AccountClient;
use crate::error::{AccountError, BridgeDecodeError};
use crate::jwt::AccountJwt;
use crate::sensitive::{SensitiveAction, SensitiveActionResult};

pub(crate) async fn dispatch_bridge_frame(
    client: &AccountClient,
    frame: &[u8],
) -> Result<Vec<u8>, BridgeDecodeError> {
    let incoming = WebToNative::decode(frame)
        .map_err(|err| BridgeDecodeError::InvalidFrame(err.to_string()))?;
    let request_id = incoming.request_id;
    let active_origin = client.service_origin().as_str().to_owned();

    let payload = match incoming.payload {
        Some(web_to_native::Payload::RequestAccountToken(req)) => {
            if !origin_matches(&req.service_origin, &active_origin) {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            } else {
                match client.account_jwt(req.force_refresh).await {
                    Ok(jwt) => native_to_web::Payload::AccountToken(AccountTokenResponse {
                        status: AccountTokenStatus::Authenticated as i32,
                        service_origin: jwt.service_origin,
                        token: jwt.token.expose_secret().to_owned(),
                        expires_at_ms: jwt.expires_at_ms,
                        account_id: jwt.account_id,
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
                    account_id: jwt.account_id,
                })
            } else {
                match client.begin_sign_in(None, None).await {
                    Ok(_) => native_to_web::Payload::AccountToken(AccountTokenResponse {
                        status: AccountTokenStatus::SignedOut as i32,
                        service_origin: active_origin,
                        token: String::new(),
                        expires_at_ms: 0,
                        account_id: String::new(),
                    }),
                    Err(err) => native_to_web::Payload::Error(BridgeError {
                        code: "sign_in_failed".into(),
                        message: err.to_string(),
                    }),
                }
            }
        }
        Some(web_to_native::Payload::RequestSignOut(req)) => {
            if !origin_matches(&req.service_origin, &active_origin) {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            } else {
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
            }
        }
        Some(web_to_native::Payload::SensitiveAccountAction(req)) => {
            if !origin_matches(&req.service_origin, &active_origin) {
                origin_mismatch_payload(&req.service_origin, &active_origin)
            } else {
                let outcome = handle_sensitive_request(client, req.action).await;
                native_to_web::Payload::SensitiveAccountAction(SensitiveAccountActionResponse {
                    outcome: Some(outcome),
                })
            }
        }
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
            SensitiveAction::LinkEnvironment {
                environment_id: link.environment_id,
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
                    id: pat.id,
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
            account_id: jwt.account_id.clone(),
        })),
    }
    .encode_to_vec()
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

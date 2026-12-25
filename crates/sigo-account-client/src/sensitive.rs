//! Native-confirmed sensitive account operations (ADR-0087 §5, SIGO-1042, SIGO-1050).

use sigo_service_client::account::{AddDeviceLogin, DeleteUserOutcome, format_user_code};
use sigo_service_client::environments::{EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::pat::{CreatedPersonalAccessToken, PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS};

use crate::error::AccountError;
use crate::lifecycle::AccountProfile;
use crate::ports::ConfirmationPrompt;

/// Sensitive account operation requiring explicit native confirmation and the Keychain interactive session.
#[derive(Debug, Clone)]
pub enum SensitiveAction {
    /// Create a personal access token (`POST /api/auth/personal-access-token/create`).
    CreatePersonalAccessToken {
        name: String,
        expires_in_days: Option<u32>,
    },
    /// Link a computer / Environment to the signed-in Account (`POST /v1/account/environments`).
    LinkEnvironment {
        environment_id: String,
        name: String,
        /// Signed proof request when executing the link directly against Service; if `None`,
        /// returns `AccountError::Unsupported` after confirmation only if caller cannot supply proof.
        proof_request: Option<Box<EnvironmentLinkRequest>>,
    },
    /// Approve or deny an RFC 8628 CLI device authorization code (`POST /api/auth/device/{approve,deny}`).
    ApproveDeviceCode { user_code: String, approve: bool },
    /// Issue or cancel an "Add phone" one-time login token (`POST /api/auth/add-device-login/{issue,cancel}`).
    IssueAddDeviceLogin { cancel: bool, token: Option<String> },
    /// Permanently delete the signed-in Account (`POST /api/auth/delete-user`).
    DeleteAccount,
}

/// Outcome of a confirmed sensitive account action.
#[derive(Debug, Clone)]
pub enum SensitiveActionResult {
    CreatedPersonalAccessToken(CreatedPersonalAccessToken),
    EnvironmentLinked {
        environment_id: String,
        outcome: EnvironmentLinkOutcome,
    },
    DeviceCodeDecided {
        user_code: String,
        approved: bool,
    },
    AddDeviceLoginIssued(AddDeviceLogin),
    AddDeviceLoginCancelled,
    AccountDeletion(DeleteUserOutcome),
}

/// Validates sensitive action parameters before showing a native confirmation prompt.
pub fn validate_sensitive_action(action: &SensitiveAction) -> Result<(), AccountError> {
    match action {
        SensitiveAction::CreatePersonalAccessToken {
            name,
            expires_in_days,
        } => {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.len() > 64 {
                return Err(AccountError::InvalidRequest(
                    "Personal access token name must be between 1 and 64 characters.".into(),
                ));
            }
            if let Some(days) = expires_in_days
                && !PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS.contains(days)
            {
                return Err(AccountError::InvalidRequest(format!(
                    "Unsupported expiration duration: {days} days."
                )));
            }
            Ok(())
        }
        SensitiveAction::LinkEnvironment {
            environment_id,
            name,
            ..
        } => {
            if environment_id.trim().is_empty() {
                return Err(AccountError::InvalidRequest(
                    "Environment id must not be empty.".into(),
                ));
            }
            if name.trim().is_empty() {
                return Err(AccountError::InvalidRequest(
                    "Computer name must not be empty.".into(),
                ));
            }
            Ok(())
        }
        SensitiveAction::ApproveDeviceCode { user_code, .. } => {
            let normalized = normalize_user_code(user_code);
            if normalized.len() != 8 || !normalized.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err(AccountError::InvalidRequest(
                    "Device user code must be 8 alphanumeric characters.".into(),
                ));
            }
            Ok(())
        }
        SensitiveAction::IssueAddDeviceLogin { cancel, token } => {
            if *cancel {
                let raw = token.as_deref().unwrap_or("");
                if raw.len() != 43
                    || !raw
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                {
                    return Err(AccountError::InvalidRequest(
                        "Invalid add-device login token to cancel.".into(),
                    ));
                }
            }
            Ok(())
        }
        SensitiveAction::DeleteAccount => Ok(()),
    }
}

/// Builds an explicit native confirmation prompt describing both the operation and target object.
pub fn build_confirmation_prompt(
    action: &SensitiveAction,
    account: &AccountProfile,
    server_host: &str,
) -> ConfirmationPrompt {
    match action {
        SensitiveAction::CreatePersonalAccessToken {
            name,
            expires_in_days,
        } => {
            let trimmed = name.trim();
            let expiry_copy = match expires_in_days {
                Some(days) => format!("expires in {days} days"),
                None => "no expiry".to_owned(),
            };
            ConfirmationPrompt {
                action_kind: "create_personal_access_token".into(),
                title: "Create personal access token".into(),
                message: format!(
                    "Create personal access token \"{trimmed}\" ({expiry_copy}) for {} on {server_host}?",
                    account.name
                ),
                target: trimmed.to_owned(),
                confirm_label: "Create token".into(),
                cancel_label: "Cancel".into(),
                destructive: false,
            }
        }
        SensitiveAction::LinkEnvironment {
            environment_id,
            name,
            ..
        } => {
            let trimmed_name = name.trim();
            ConfirmationPrompt {
                action_kind: "link_environment".into(),
                title: "Link computer".into(),
                message: format!(
                    "Link computer \"{trimmed_name}\" ({environment_id}) to {} on {server_host}?",
                    account.name
                ),
                target: trimmed_name.to_owned(),
                confirm_label: "Link computer".into(),
                cancel_label: "Cancel".into(),
                destructive: false,
            }
        }
        SensitiveAction::ApproveDeviceCode { user_code, approve } => {
            let formatted = format_user_code(&normalize_user_code(user_code));
            if *approve {
                ConfirmationPrompt {
                    action_kind: "approve_device_code".into(),
                    title: "Approve CLI sign-in".into(),
                    message: format!(
                        "Approve sign-in code {formatted} for {} on {server_host}?",
                        account.name
                    ),
                    target: formatted,
                    confirm_label: "Approve".into(),
                    cancel_label: "Cancel".into(),
                    destructive: false,
                }
            } else {
                ConfirmationPrompt {
                    action_kind: "deny_device_code".into(),
                    title: "Deny CLI sign-in".into(),
                    message: format!(
                        "Deny sign-in code {formatted} for {} on {server_host}?",
                        account.name
                    ),
                    target: formatted,
                    confirm_label: "Deny".into(),
                    cancel_label: "Cancel".into(),
                    destructive: false,
                }
            }
        }
        SensitiveAction::IssueAddDeviceLogin { cancel, .. } => {
            if *cancel {
                ConfirmationPrompt {
                    action_kind: "cancel_add_device_login".into(),
                    title: "Cancel Add phone code".into(),
                    message: format!(
                        "Invalidate the active Add phone sign-in code for {} on {server_host}?",
                        account.name
                    ),
                    target: account.name.clone(),
                    confirm_label: "Invalidate code".into(),
                    cancel_label: "Keep active".into(),
                    destructive: false,
                }
            } else {
                ConfirmationPrompt {
                    action_kind: "issue_add_device_login".into(),
                    title: "Add phone".into(),
                    message: format!(
                        "Create a single-use Add phone sign-in QR code for {} on {server_host}?",
                        account.name
                    ),
                    target: account.name.clone(),
                    confirm_label: "Create QR code".into(),
                    cancel_label: "Cancel".into(),
                    destructive: false,
                }
            }
        }
        SensitiveAction::DeleteAccount => ConfirmationPrompt {
            action_kind: "delete_account".into(),
            title: "Delete account".into(),
            message: format!(
                "Permanently delete account {} ({}) on {server_host}? All linked computers and sessions will be revoked.",
                account.name, account.email
            ),
            target: account.email.clone(),
            confirm_label: "Delete account".into(),
            cancel_label: "Cancel".into(),
            destructive: true,
        },
    }
}

pub(crate) fn normalize_user_code(raw: &str) -> String {
    raw.chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-')
        .map(|ch| ch.to_ascii_uppercase())
        .collect()
}

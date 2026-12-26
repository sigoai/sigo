use crate::binding_id::OptionalJsId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::AccountId;

/// Acyclic, secret-free account snapshot exposed from Rust to NSH TSX signals.
///
/// Never carries the Keychain bearer, PKCE verifier, or Account JWT secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AccountSnapshot {
    /// `"signedOut"` | `"signingIn"` | `"signedIn"` | `"failed"`.
    pub phase: AccountStatus,
    pub service_origin: String,
    pub server_host: String,
    pub official: bool,
    pub account_id: OptionalJsId<AccountId>,
    pub account_name: String,
    pub account_email: String,
    pub provider: String,
    pub failure_code: String,
    pub linked_notice_server: String,
    pub linked_notice_account: String,
    /// `"interactiveSession"` | `"personalAccessToken"` | `""`.
    pub credential_source: String,
    /// `false` when signed in via `--agent` personal access token (`DP-040`).
    pub can_manage_personal_access_tokens: bool,
    /// Inline alert message from the most recent self-hosted server validation failure (`DP-047`).
    pub service_switch_error: String,
    /// Discovered Relay origin from `/.well-known/sigo` when switched (`DP-047`).
    pub relay_origin: String,
    pub has_cached_jwt: bool,
    pub jwt_expires_at_ms: i64,
    /// Computers the last sign-out could not reach, until the user has seen the notice.
    pub unreached_computers: Vec<String>,
    #[serde(flatten)]
    pub confirmation: AccountConfirmationSnapshot,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AccountConfirmationSnapshot {
    pub has_pending_confirmation: bool,
    pub confirm_id: u64,
    pub confirm_action_kind: ConfirmationKind,
    pub confirm_title: String,
    pub confirm_message: String,
    pub confirm_target: String,
    pub confirm_label: String,
    pub confirm_cancel_label: String,
    pub confirm_destructive: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum AccountStatus {
    #[default]
    SignedOut,
    SigningIn,
    SignedIn,
    Failed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "snake_case")]
pub enum ConfirmationKind {
    #[default]
    #[prop(rename = "")]
    #[serde(rename = "")]
    None,
    #[prop(rename = "create_personal_access_token")]
    CreatePersonalAccessToken,
    #[prop(rename = "link_environment")]
    LinkEnvironment,
    #[prop(rename = "approve_device_code")]
    ApproveDeviceCode,
    #[prop(rename = "deny_device_code")]
    DenyDeviceCode,
    #[prop(rename = "cancel_add_device_login")]
    CancelAddDeviceLogin,
    #[prop(rename = "issue_add_device_login")]
    IssueAddDeviceLogin,
    #[prop(rename = "delete_account")]
    DeleteAccount,
    #[prop(rename = "owner_sign_out_others")]
    OwnerSignOutOthers,
    #[prop(rename = "owner_revoke_device")]
    OwnerRevokeDevice,
    #[prop(rename = "owner_approve_device")]
    OwnerApproveDevice,
    #[prop(rename = "owner_deny_device")]
    OwnerDenyDevice,
    #[prop(rename = "owner_confirm_device")]
    OwnerConfirmDevice,
    #[prop(rename = "owner_restore_device")]
    OwnerRestoreDevice,
    #[prop(rename = "owner_set_policy")]
    OwnerSetPolicy,
    #[prop(rename = "owner_list_devices")]
    OwnerListDevices,
}

impl From<&str> for ConfirmationKind {
    fn from(value: &str) -> Self {
        match value {
            "create_personal_access_token" => Self::CreatePersonalAccessToken,
            "link_environment" => Self::LinkEnvironment,
            "approve_device_code" => Self::ApproveDeviceCode,
            "deny_device_code" => Self::DenyDeviceCode,
            "cancel_add_device_login" => Self::CancelAddDeviceLogin,
            "issue_add_device_login" => Self::IssueAddDeviceLogin,
            "delete_account" => Self::DeleteAccount,
            "owner_sign_out_others" => Self::OwnerSignOutOthers,
            "owner_revoke_device" => Self::OwnerRevokeDevice,
            "owner_approve_device" => Self::OwnerApproveDevice,
            "owner_deny_device" => Self::OwnerDenyDevice,
            "owner_confirm_device" => Self::OwnerConfirmDevice,
            "owner_restore_device" => Self::OwnerRestoreDevice,
            "owner_set_policy" => Self::OwnerSetPolicy,
            "owner_list_devices" => Self::OwnerListDevices,
            _ => Self::None,
        }
    }
}

use sigo_account_client::{AccountPhase, CredentialSource, DesktopAccountSnapshot, SignInFailure};
use sigo_service_client::{AccountProvider, DEFAULT_SERVICE_ORIGIN};
impl Default for AccountSnapshot {
    fn default() -> Self {
        Self {
            phase: AccountStatus::SignedOut,
            service_origin: DEFAULT_SERVICE_ORIGIN.into(),
            server_host: "api.sigo.sh".into(),
            official: true,
            account_id: OptionalJsId::default(),
            account_name: String::new(),
            account_email: String::new(),
            provider: String::new(),
            failure_code: String::new(),
            linked_notice_server: String::new(),
            linked_notice_account: String::new(),
            credential_source: String::new(),
            can_manage_personal_access_tokens: true,
            service_switch_error: String::new(),
            relay_origin: String::new(),
            has_cached_jwt: false,
            jwt_expires_at_ms: 0,
            unreached_computers: Vec::new(),
            confirmation: AccountConfirmationSnapshot::default(),
        }
    }
}

impl From<DesktopAccountSnapshot> for AccountSnapshot {
    fn from(state: DesktopAccountSnapshot) -> Self {
        let view = &state.view;
        let phase = match view.phase {
            AccountPhase::SignedOut => AccountStatus::SignedOut,
            AccountPhase::SigningIn => AccountStatus::SigningIn,
            AccountPhase::SignedIn => AccountStatus::SignedIn,
            AccountPhase::Failed => AccountStatus::Failed,
        };
        let provider = match view.provider {
            Some(AccountProvider::Github) => "github",
            Some(AccountProvider::Google) => "google",
            Some(AccountProvider::Apple) => "apple",
            None => "",
        };
        let failure_code = match view.failure {
            Some(SignInFailure::SignInFailed) => "sign_in_failed",
            Some(SignInFailure::ServiceUnreachable) => "service_unreachable",
            Some(SignInFailure::KeychainDenied) => "keychain_denied",
            Some(SignInFailure::BrowserUnavailable) => "browser_unavailable",
            Some(SignInFailure::RequestExpired) => "request_expired",
            Some(SignInFailure::ServiceUpdateRequired) => "service_update_required",
            Some(SignInFailure::DesktopUpdateRequired) => "desktop_update_required",
            None => "",
        };
        let credential_source = match view.credential_source {
            Some(CredentialSource::InteractiveSession) => "interactiveSession",
            Some(CredentialSource::PersonalAccessToken) => "personalAccessToken",
            None => "",
        };

        Self {
            phase,
            service_origin: view.service_origin.clone(),
            server_host: view.server_host.clone(),
            official: view.official,
            account_id: view.account.as_ref().map(|a| a.id.clone()).into(),
            account_name: view
                .account
                .as_ref()
                .map(|a| a.name.clone())
                .unwrap_or_default(),
            account_email: view
                .account
                .as_ref()
                .map(|a| a.email.clone())
                .unwrap_or_default(),
            provider: provider.into(),
            failure_code: failure_code.into(),
            linked_notice_server: view
                .linked_notice
                .as_ref()
                .map(|n| n.server.clone())
                .unwrap_or_default(),
            linked_notice_account: view
                .linked_notice
                .as_ref()
                .and_then(|n| n.account_name.clone())
                .unwrap_or_default(),
            credential_source: credential_source.into(),
            can_manage_personal_access_tokens: view.can_manage_personal_access_tokens,
            service_switch_error: state.service_switch_error.unwrap_or_default(),
            relay_origin: state
                .relay_origin
                .map(|origin| origin.as_str().to_owned())
                .unwrap_or_default(),
            has_cached_jwt: view.has_cached_account_jwt,
            jwt_expires_at_ms: view.account_jwt_expires_at_ms.unwrap_or(0),
            unreached_computers: view.unreached_computers.clone(),
            confirmation: state.pending.as_ref().map_or_else(
                AccountConfirmationSnapshot::default,
                |prompt| AccountConfirmationSnapshot {
                    has_pending_confirmation: true,
                    confirm_id: prompt.id,
                    confirm_action_kind: prompt.prompt.action_kind.as_str().into(),
                    confirm_title: prompt.prompt.title.clone(),
                    confirm_message: prompt.prompt.message.clone(),
                    confirm_target: prompt.prompt.target.clone(),
                    confirm_label: prompt.prompt.confirm_label.clone(),
                    confirm_cancel_label: prompt.prompt.cancel_label.clone(),
                    confirm_destructive: prompt.prompt.destructive,
                },
            ),
        }
    }
}

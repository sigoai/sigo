use crate::binding_id::OptionalJsId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::AccountId;

/// Acyclic, secret-free account snapshot exposed from Rust to NSH TSX signals.
///
/// Never carries the Keychain bearer, PKCE verifier, or Account JWT secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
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
    pub has_pending_confirmation: bool,
    pub confirm_id: u64,
    pub confirm_action_kind: String,
    pub confirm_title: String,
    pub confirm_message: String,
    pub confirm_target: String,
    pub confirm_label: String,
    pub confirm_cancel_label: String,
    pub confirm_destructive: bool,
    pub revision: u64,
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

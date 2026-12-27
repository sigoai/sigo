//! One-shot account results. A newly created token crosses the bridge only in
//! the response to its creation request and never enters the account snapshot.

use nsh_core::prelude::{JsObject, PropEnum};
use sigo_service_client::{
    CloudEnvironmentState, CloudEnvironmentSummary, CloudUsageSummary, CreatedPersonalAccessToken,
    DeleteUserOutcome, PersonalAccessTokenSummary,
};
use sigo_types::id::{AccountId, EnvironmentId, PersonalAccessTokenId};

use crate::binding_id::JsId;

#[derive(Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AccountDeletionOutcome {
    Deleted,
    #[prop(rename = "owned_workspaces_require_action")]
    OwnedWorkspacesRequireAction,
    #[prop(rename = "stale_session")]
    StaleSession,
    #[prop(rename = "apple_revoke_failed")]
    AppleRevokeFailed,
}

#[derive(JsObject)]
pub struct AccountDeletionVm {
    pub outcome: AccountDeletionOutcome,
}

impl From<DeleteUserOutcome> for AccountDeletionVm {
    fn from(value: DeleteUserOutcome) -> Self {
        let outcome = match value {
            DeleteUserOutcome::Deleted => AccountDeletionOutcome::Deleted,
            DeleteUserOutcome::OwnedWorkspacesRequireAction(_) => {
                AccountDeletionOutcome::OwnedWorkspacesRequireAction
            }
            DeleteUserOutcome::StaleSession => AccountDeletionOutcome::StaleSession,
            DeleteUserOutcome::AppleRevokeFailed => AccountDeletionOutcome::AppleRevokeFailed,
        };
        Self { outcome }
    }
}

#[derive(JsObject)]
pub struct DeviceCodeDecisionVm {
    pub user_code: String,
    pub approved: bool,
}

#[derive(JsObject)]
pub struct RevokedPersonalAccessTokenVm {
    pub revoked: bool,
}

#[derive(JsObject)]
pub struct PersonalAccessTokenSummaryVm {
    pub id: JsId<PersonalAccessTokenId>,
    pub name: String,
    pub display_prefix: String,
    pub expires_at: Option<i64>,
    pub last_used_at: Option<i64>,
    pub created_at: i64,
}

impl From<PersonalAccessTokenSummary> for PersonalAccessTokenSummaryVm {
    fn from(value: PersonalAccessTokenSummary) -> Self {
        Self {
            id: value.id.into(),
            name: value.name,
            display_prefix: value.display_prefix,
            expires_at: value.expires_at,
            last_used_at: value.last_used_at,
            created_at: value.created_at,
        }
    }
}

#[derive(JsObject)]
pub struct CreatedPersonalAccessTokenVm {
    pub id: JsId<PersonalAccessTokenId>,
    pub name: String,
    pub display_prefix: String,
    pub expires_at: Option<i64>,
    pub created_at: i64,
    pub token: String,
}

impl From<CreatedPersonalAccessToken> for CreatedPersonalAccessTokenVm {
    fn from(value: CreatedPersonalAccessToken) -> Self {
        Self {
            id: value.id.into(),
            name: value.name,
            display_prefix: value.display_prefix,
            expires_at: value.expires_at,
            created_at: value.created_at,
            token: value.token.expose_secret().to_owned(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CloudComputerState {
    Running,
    Hibernated,
    Waking,
}

#[derive(JsObject)]
pub struct CloudEnvironmentUsageVm {
    pub environment_id: JsId<EnvironmentId>,
    pub name: String,
    pub state: CloudComputerState,
    pub active_backup_key: Option<String>,
    pub updated_at: i64,
}

impl From<CloudEnvironmentSummary> for CloudEnvironmentUsageVm {
    fn from(value: CloudEnvironmentSummary) -> Self {
        Self {
            environment_id: value.environment_id.into(),
            name: value.name,
            state: match value.state {
                CloudEnvironmentState::Running => CloudComputerState::Running,
                CloudEnvironmentState::Hibernated => CloudComputerState::Hibernated,
                CloudEnvironmentState::Waking => CloudComputerState::Waking,
            },
            active_backup_key: value.active_backup_key,
            updated_at: value.updated_at,
        }
    }
}

#[derive(JsObject)]
pub struct CloudUsageSummaryVm {
    pub account_id: JsId<AccountId>,
    pub day: String,
    pub plan: String,
    pub limit_seconds: u64,
    pub used_seconds: u64,
    pub remaining_seconds: u64,
    pub usage_ratio: f64,
    pub warning80: bool,
    pub exhausted: bool,
    pub resets_at: String,
    pub environments: Vec<CloudEnvironmentUsageVm>,
}

impl From<CloudUsageSummary> for CloudUsageSummaryVm {
    fn from(value: CloudUsageSummary) -> Self {
        Self {
            account_id: value.account_id.into(),
            day: value.day,
            plan: value.plan,
            limit_seconds: value.limit_seconds,
            used_seconds: value.used_seconds,
            remaining_seconds: value.remaining_seconds,
            usage_ratio: value.usage_ratio,
            warning80: value.warning80,
            exhausted: value.exhausted,
            resets_at: value.resets_at,
            environments: value.environments.into_iter().map(Into::into).collect(),
        }
    }
}

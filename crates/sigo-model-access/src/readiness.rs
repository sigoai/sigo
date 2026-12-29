//! Pure Model readiness and Bot model resolution logic.

use std::collections::HashSet;

use crate::catalog::DetectedCliAgent;
use crate::store::QuotaWindowState;
use serde::{Deserialize, Serialize};
pub use sigo_coding_plans::{ModelReadiness, ModelReadinessFix, ModelReadinessState};
use sigo_coding_plans::{coding_plan_fix, plan_problem};

use super::catalog::{
    CLI_SUBSCRIPTION_KINDS, brain_adapter_for_cli_kind, get_coding_plan_setup, get_model_provider,
    subscription_key_for_cli,
};
use super::store::{StoredCredential, StoredSlotTarget};

pub(crate) struct CodingPlanReadiness {
    pub coding_plan: String,
    pub display_name: String,
    pub readiness: ModelReadiness,
}

/// Sanitized normalized model error matching `NormalizedModelError` in `@sigo/model-access/contract`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{message}")]
#[serde(rename_all = "camelCase")]
pub(crate) struct NormalizedModelError {
    pub kind: String,
    pub code: String,
    pub message: String,
    pub retryable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub billing_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
}

fn checked_at_of(discovery: &[DetectedCliAgent]) -> Option<i64> {
    discovery.iter().map(|agent| agent.updated_at).max()
}

fn resolve_slot_error(
    target: &StoredSlotTarget,
    discovery: &[DetectedCliAgent],
    credentials: &[StoredCredential],
    exhausted_subscriptions: &HashSet<String>,
) -> Option<ModelReadinessState> {
    match target.mode.as_str() {
        "byok_api" | "custom_https" => {
            let credential = if target.credential_id.is_none() {
                credentials
                    .iter()
                    .find(|c| c.mode == target.mode && c.provider == target.provider)
            } else {
                credentials
                    .iter()
                    .find(|c| Some(&c.id) == target.credential_id.as_ref())
            };
            let Some(cred) = credential else {
                return Some(ModelReadinessState::CredentialRejected);
            };
            match cred.status.as_str() {
                "out_of_credit" => Some(ModelReadinessState::LimitReached),
                "invalid_key" => Some(ModelReadinessState::CredentialRejected),
                _ => None,
            }
        }
        "subscription_cli" => {
            let cli_kind = target.cli_kind.as_deref().unwrap_or("claude-code");
            let limited = exhausted_subscriptions.contains(&subscription_key_for_cli(cli_kind));
            plan_problem(cli_kind, discovery, limited)
        }
        _ => Some(ModelReadinessState::NoModel),
    }
}

fn fix_for(
    state: ModelReadinessState,
    target: &StoredSlotTarget,
    quota_windows: &[QuotaWindowState],
    credentials: &[StoredCredential],
) -> Option<ModelReadinessFix> {
    if state == ModelReadinessState::Ready {
        return None;
    }
    if state == ModelReadinessState::CredentialRejected {
        return Some(ModelReadinessFix::ReplaceKey {
            credential_id: target.credential_id.clone(),
        });
    }
    if state == ModelReadinessState::LimitReached
        && (target.mode == "byok_api" || target.mode == "custom_https")
    {
        let credential = if target.credential_id.is_none() {
            credentials
                .iter()
                .find(|c| c.mode == target.mode && c.provider == target.provider)
        } else {
            credentials
                .iter()
                .find(|c| Some(&c.id) == target.credential_id.as_ref())
        };
        let provider_def = credential.and_then(|c| get_model_provider(&c.provider));
        return Some(ModelReadinessFix::AddCredit {
            credential_id: credential
                .map(|c| c.id.clone())
                .or_else(|| target.credential_id.clone()),
            provider_name: provider_def
                .map(|p| p.display_name.to_owned())
                .unwrap_or_default(),
            billing_url: provider_def
                .and_then(|p| p.usage_url)
                .unwrap_or_default()
                .to_owned(),
        });
    }
    if target.mode != "subscription_cli" || state == ModelReadinessState::NoModel {
        return Some(ModelReadinessFix::OpenModelSettings);
    }
    let coding_plan = target.cli_kind.as_deref().unwrap_or("claude-code");
    let sub_key = subscription_key_for_cli(coding_plan);
    let resets_at = quota_windows
        .iter()
        .find(|w| w.subscription_key == sub_key)
        .and_then(|w| w.resets_at);
    Some(coding_plan_fix(state, coding_plan, resets_at))
}

/// Computes `ModelReadiness` for a Bot selection without performing I/O.
pub(crate) fn bot_model_readiness(
    selection: Option<&StoredSlotTarget>,
    discovery: &[DetectedCliAgent],
    credentials: &[StoredCredential],
    quota_windows: &[QuotaWindowState],
) -> ModelReadiness {
    let checked_at = checked_at_of(discovery);
    let Some(target) = selection else {
        return ModelReadiness {
            state: ModelReadinessState::NoModel,
            coding_plan: String::new(),
            credential_id: None,
            fix: Some(ModelReadinessFix::OpenModelSettings),
            checked_at,
        };
    };

    let exhausted: HashSet<String> = quota_windows
        .iter()
        .filter(|w| w.status == "exhausted")
        .map(|w| w.subscription_key.clone())
        .collect();

    let state = resolve_slot_error(target, discovery, credentials, &exhausted)
        .unwrap_or(ModelReadinessState::Ready);

    let coding_plan = if target.mode == "subscription_cli" {
        target
            .cli_kind
            .clone()
            .unwrap_or_else(|| "claude-code".to_owned())
    } else {
        String::new()
    };
    let credential_id = if target.mode == "byok_api" || target.mode == "custom_https" {
        target.credential_id.clone()
    } else {
        None
    };

    ModelReadiness {
        state,
        coding_plan,
        credential_id,
        fix: fix_for(state, target, quota_windows, credentials),
        checked_at,
    }
}

/// Computes readiness of all 3 coding plans in canonical order (`claude-code`, `codex`, `antigravity`).
pub(crate) fn coding_plan_readiness(
    discovery: &[DetectedCliAgent],
    credentials: &[StoredCredential],
    quota_windows: &[QuotaWindowState],
) -> Vec<CodingPlanReadiness> {
    CLI_SUBSCRIPTION_KINDS
        .iter()
        .map(|&coding_plan| {
            let brain = StoredSlotTarget {
                mode: "subscription_cli".to_owned(),
                provider: brain_adapter_for_cli_kind(coding_plan).to_owned(),
                model_id: sigo_types::id::ModelId::from_static(coding_plan),
                credential_id: None,
                cli_kind: Some(coding_plan.to_owned()),
                effort: None,
            };
            let display_name = get_coding_plan_setup(coding_plan)
                .map_or(coding_plan, |s| s.display_name)
                .to_owned();
            CodingPlanReadiness {
                coding_plan: coding_plan.to_owned(),
                display_name,
                readiness: bot_model_readiness(Some(&brain), discovery, credentials, quota_windows),
            }
        })
        .collect()
}

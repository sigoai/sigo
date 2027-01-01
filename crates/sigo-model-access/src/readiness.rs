//! Pure Model readiness and Bot model resolution logic.

use std::collections::HashSet;

use crate::catalog::DetectedCliAgent;
use crate::store::QuotaWindowState;
use serde::{Deserialize, Serialize};
use sigo_types::id::CredentialId;

use super::catalog::{
    CLI_SUBSCRIPTION_KINDS, brain_adapter_for_cli_kind, get_coding_plan_setup, get_model_provider,
    subscription_key_for_cli, subscription_key_for_credential, subscription_key_for_model,
};
use super::store::{StoredCredential, StoredSlotTarget};

/// Readiness of the selected model and its available recovery action.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelReadiness {
    pub state: String,
    pub coding_plan: String,
    pub credential_id: Option<CredentialId>,
    pub fix: Option<ModelReadinessFix>,
    pub checked_at: Option<i64>,
}

/// The action a person can take to restore model availability.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModelReadinessFix {
    Install {
        coding_plan: String,
        command: String,
        guide_url: String,
    },
    SignIn {
        coding_plan: String,
        command: String,
    },
    WaitForReset {
        resets_at: Option<i64>,
    },
    ReplaceKey {
        credential_id: Option<CredentialId>,
    },
    AddCredit {
        credential_id: Option<CredentialId>,
        provider_name: String,
        billing_url: String,
    },
    OpenModelSettings,
}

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
) -> Option<&'static str> {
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
                return Some("credential_rejected");
            };
            if exhausted_subscriptions.contains(&subscription_key_for_credential(&cred.id)) {
                return Some("limit_reached");
            }
            match cred.status.as_str() {
                "out_of_credit" => Some("limit_reached"),
                "invalid_key" => Some("credential_rejected"),
                _ => None,
            }
        }
        "subscription_cli" => {
            let cli_kind = target.cli_kind.as_deref().unwrap_or("claude-code");
            if exhausted_subscriptions.contains(&subscription_key_for_cli(cli_kind))
                || exhausted_subscriptions
                    .contains(&subscription_key_for_model(cli_kind, &target.model_id))
            {
                return Some("limit_reached");
            }
            let agent = discovery.iter().find(|item| item.id.as_str() == cli_kind);
            match agent.map(|a| a.status.as_str()) {
                None | Some("not_found") => Some("not_found"),
                Some("sign_in_required") => Some("sign_in_required"),
                _ => None,
            }
        }
        _ => Some("no_model"),
    }
}

fn coding_plan_fix(state: &str, coding_plan: &str, resets_at: Option<i64>) -> ModelReadinessFix {
    let setup = get_coding_plan_setup(coding_plan);
    match state {
        "not_found" => ModelReadinessFix::Install {
            coding_plan: coding_plan.to_owned(),
            command: setup
                .and_then(|s| s.install_command)
                .unwrap_or_default()
                .to_owned(),
            guide_url: setup
                .map(|s| s.install_guide_url)
                .unwrap_or_default()
                .to_owned(),
        },
        "sign_in_required" => ModelReadinessFix::SignIn {
            coding_plan: coding_plan.to_owned(),
            command: setup
                .map(|s| s.sign_in_command)
                .unwrap_or_default()
                .to_owned(),
        },
        "limit_reached" => ModelReadinessFix::WaitForReset { resets_at },
        _ => ModelReadinessFix::OpenModelSettings,
    }
}

fn fix_for(
    state: &str,
    target: &StoredSlotTarget,
    quota_windows: &[QuotaWindowState],
    credentials: &[StoredCredential],
    now_ms: i64,
) -> Option<ModelReadinessFix> {
    if state == "ready" {
        return None;
    }
    if state == "credential_rejected" {
        return Some(ModelReadinessFix::ReplaceKey {
            credential_id: target.credential_id.clone(),
        });
    }
    if state == "limit_reached" && (target.mode == "byok_api" || target.mode == "custom_https") {
        let credential = if target.credential_id.is_none() {
            credentials
                .iter()
                .find(|c| c.mode == target.mode && c.provider == target.provider)
        } else {
            credentials
                .iter()
                .find(|c| Some(&c.id) == target.credential_id.as_ref())
        };
        // A rate limit ends by itself. Used up credit does not.
        if credential.is_some_and(|c| c.status != "out_of_credit") {
            let key = credential.map(|c| subscription_key_for_credential(&c.id));
            return Some(ModelReadinessFix::WaitForReset {
                resets_at: quota_windows
                    .iter()
                    .find(|w| Some(&w.subscription_key) == key.as_ref())
                    .and_then(QuotaWindowState::known_reset),
            });
        }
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
    if target.mode != "subscription_cli" || state == "no_model" {
        return Some(ModelReadinessFix::OpenModelSettings);
    }
    let coding_plan = target.cli_kind.as_deref().unwrap_or("claude-code");
    let of_plan = subscription_key_for_cli(coding_plan);
    let of_model = subscription_key_for_model(coding_plan, &target.model_id);
    let holding: Vec<_> = quota_windows
        .iter()
        .filter(|w| [&of_plan, &of_model].contains(&&w.subscription_key) && w.is_exhausted(now_ms))
        .map(QuotaWindowState::known_reset)
        .collect();
    // Both have to end, so one without a known end leaves the time open.
    let resets_at = holding
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .and_then(|ends| ends.into_iter().max());
    Some(coding_plan_fix(state, coding_plan, resets_at))
}

/// Computes `ModelReadiness` for a Bot selection without performing I/O.
pub(crate) fn bot_model_readiness(
    selection: Option<&StoredSlotTarget>,
    discovery: &[DetectedCliAgent],
    credentials: &[StoredCredential],
    quota_windows: &[QuotaWindowState],
    now_ms: i64,
) -> ModelReadiness {
    let checked_at = checked_at_of(discovery);
    let Some(target) = selection else {
        return ModelReadiness {
            state: "no_model".to_owned(),
            coding_plan: String::new(),
            credential_id: None,
            fix: Some(ModelReadinessFix::OpenModelSettings),
            checked_at,
        };
    };

    let exhausted: HashSet<String> = quota_windows
        .iter()
        .filter(|w| w.is_exhausted(now_ms))
        .map(|w| w.subscription_key.clone())
        .collect();

    let state = resolve_slot_error(target, discovery, credentials, &exhausted).unwrap_or("ready");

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
        state: state.to_owned(),
        coding_plan,
        credential_id,
        fix: fix_for(state, target, quota_windows, credentials, now_ms),
        checked_at,
    }
}

/// Computes readiness of all 3 coding plans in canonical order (`claude-code`, `codex`, `antigravity`).
pub(crate) fn coding_plan_readiness(
    discovery: &[DetectedCliAgent],
    credentials: &[StoredCredential],
    quota_windows: &[QuotaWindowState],
    now_ms: i64,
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
                readiness: bot_model_readiness(
                    Some(&brain),
                    discovery,
                    credentials,
                    quota_windows,
                    now_ms,
                ),
            }
        })
        .collect()
}

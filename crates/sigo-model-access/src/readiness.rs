//! Pure Model readiness and Bot model resolution logic matching
//! `contexts/model-access/src/domain/{bot-model-resolution,model-readiness}.ts`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use sigo_protocol::model_access::v1::{
    CodingPlanReadiness, DetectedCliAgent, ModelCredentialSummary, ModelReadiness,
    ModelReadinessFix, ModelSlotConfig, ModelSlotTarget, QuotaWindowState,
};

use super::catalog::{
    CLI_SUBSCRIPTION_KINDS, brain_adapter_for_cli_kind, get_coding_plan_setup, get_model_provider,
    subscription_key_for_cli,
};

/// Sanitized normalized model error matching `NormalizedModelError` in `@sigo/model-access/contract`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    target: &ModelSlotTarget,
    discovery: &[DetectedCliAgent],
    credentials: &[ModelCredentialSummary],
    exhausted_subscriptions: &HashSet<String>,
) -> Option<&'static str> {
    match target.mode.as_str() {
        "byok_api" | "custom_https" => {
            let credential = if !target.credential_id.is_empty() {
                credentials.iter().find(|c| c.id == target.credential_id)
            } else {
                credentials
                    .iter()
                    .find(|c| c.mode == target.mode && c.provider == target.provider)
            };
            let Some(cred) = credential else {
                return Some("credential_rejected");
            };
            match cred.status.as_str() {
                "out_of_credit" => Some("limit_reached"),
                "invalid_key" => Some("credential_rejected"),
                _ => None,
            }
        }
        "subscription_cli" => {
            let cli_kind = if target.cli_kind.is_empty() {
                "claude-code"
            } else {
                target.cli_kind.as_str()
            };
            if exhausted_subscriptions.contains(&subscription_key_for_cli(cli_kind)) {
                return Some("limit_reached");
            }
            let agent = discovery.iter().find(|item| item.id == cli_kind);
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
        "not_found" => ModelReadinessFix {
            kind: "install".to_owned(),
            coding_plan: coding_plan.to_owned(),
            command: setup
                .and_then(|s| s.install_command)
                .unwrap_or_default()
                .to_owned(),
            guide_url: setup
                .map(|s| s.install_guide_url)
                .unwrap_or_default()
                .to_owned(),
            has_resets_at: false,
            resets_at: 0,
            credential_id: String::new(),
            provider_name: String::new(),
            billing_url: String::new(),
        },
        "sign_in_required" => ModelReadinessFix {
            kind: "sign_in".to_owned(),
            coding_plan: coding_plan.to_owned(),
            command: setup
                .map(|s| s.sign_in_command)
                .unwrap_or_default()
                .to_owned(),
            guide_url: String::new(),
            has_resets_at: false,
            resets_at: 0,
            credential_id: String::new(),
            provider_name: String::new(),
            billing_url: String::new(),
        },
        "limit_reached" => ModelReadinessFix {
            kind: "wait_for_reset".to_owned(),
            coding_plan: String::new(),
            command: String::new(),
            guide_url: String::new(),
            has_resets_at: resets_at.is_some(),
            resets_at: resets_at.unwrap_or(0),
            credential_id: String::new(),
            provider_name: String::new(),
            billing_url: String::new(),
        },
        _ => open_model_settings_fix(),
    }
}

fn open_model_settings_fix() -> ModelReadinessFix {
    ModelReadinessFix {
        kind: "open_model_settings".to_owned(),
        coding_plan: String::new(),
        command: String::new(),
        guide_url: String::new(),
        has_resets_at: false,
        resets_at: 0,
        credential_id: String::new(),
        provider_name: String::new(),
        billing_url: String::new(),
    }
}

fn fix_for(
    state: &str,
    target: &ModelSlotTarget,
    quota_windows: &[QuotaWindowState],
    credentials: &[ModelCredentialSummary],
) -> Option<ModelReadinessFix> {
    if state == "ready" {
        return None;
    }
    if state == "credential_rejected" {
        return Some(ModelReadinessFix {
            kind: "replace_key".to_owned(),
            coding_plan: String::new(),
            command: String::new(),
            guide_url: String::new(),
            has_resets_at: false,
            resets_at: 0,
            credential_id: target.credential_id.clone(),
            provider_name: String::new(),
            billing_url: String::new(),
        });
    }
    if state == "limit_reached" && (target.mode == "byok_api" || target.mode == "custom_https") {
        let credential = if !target.credential_id.is_empty() {
            credentials.iter().find(|c| c.id == target.credential_id)
        } else {
            credentials
                .iter()
                .find(|c| c.mode == target.mode && c.provider == target.provider)
        };
        let provider_def = credential.and_then(|c| get_model_provider(&c.provider));
        let credential_id = credential
            .map(|c| c.id.clone())
            .unwrap_or_else(|| target.credential_id.clone());
        return Some(ModelReadinessFix {
            kind: "add_credit".to_owned(),
            coding_plan: String::new(),
            command: String::new(),
            guide_url: String::new(),
            has_resets_at: false,
            resets_at: 0,
            credential_id,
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
        return Some(open_model_settings_fix());
    }
    let coding_plan = if target.cli_kind.is_empty() {
        "claude-code"
    } else {
        target.cli_kind.as_str()
    };
    let sub_key = subscription_key_for_cli(coding_plan);
    let resets_at = quota_windows
        .iter()
        .find(|w| w.subscription_key == sub_key)
        .and_then(|w| w.has_resets_at.then_some(w.resets_at));
    Some(coding_plan_fix(state, coding_plan, resets_at))
}

/// Computes `ModelReadiness` for a Bot selection without performing I/O.
pub(crate) fn bot_model_readiness(
    selection: Option<&ModelSlotConfig>,
    discovery: &[DetectedCliAgent],
    credentials: &[ModelCredentialSummary],
    quota_windows: &[QuotaWindowState],
) -> ModelReadiness {
    let checked_at = checked_at_of(discovery);
    let Some(selection) = selection else {
        return ModelReadiness {
            state: "no_model".to_owned(),
            coding_plan: String::new(),
            credential_id: String::new(),
            fix: Some(open_model_settings_fix()),
            has_checked_at: checked_at.is_some(),
            checked_at: checked_at.unwrap_or(0),
        };
    };
    let Some(target) = selection.brain.as_ref() else {
        return ModelReadiness {
            state: "no_model".to_owned(),
            coding_plan: String::new(),
            credential_id: String::new(),
            fix: Some(open_model_settings_fix()),
            has_checked_at: checked_at.is_some(),
            checked_at: checked_at.unwrap_or(0),
        };
    };

    let exhausted: HashSet<String> = quota_windows
        .iter()
        .filter(|w| w.status == "exhausted")
        .map(|w| w.subscription_key.clone())
        .collect();

    let state = resolve_slot_error(target, discovery, credentials, &exhausted).unwrap_or("ready");

    let coding_plan = if target.mode == "subscription_cli" {
        if target.cli_kind.is_empty() {
            "claude-code".to_owned()
        } else {
            target.cli_kind.clone()
        }
    } else {
        String::new()
    };
    let credential_id = if target.mode == "byok_api" || target.mode == "custom_https" {
        target.credential_id.clone()
    } else {
        String::new()
    };

    ModelReadiness {
        state: state.to_owned(),
        coding_plan,
        credential_id,
        fix: fix_for(state, target, quota_windows, credentials),
        has_checked_at: checked_at.is_some(),
        checked_at: checked_at.unwrap_or(0),
    }
}

/// Computes readiness of all 3 coding plans in canonical order (`claude-code`, `codex`, `antigravity`).
pub(crate) fn coding_plan_readiness(
    discovery: &[DetectedCliAgent],
    credentials: &[ModelCredentialSummary],
    quota_windows: &[QuotaWindowState],
) -> Vec<CodingPlanReadiness> {
    CLI_SUBSCRIPTION_KINDS
        .iter()
        .map(|&coding_plan| {
            let brain = ModelSlotTarget {
                mode: "subscription_cli".to_owned(),
                provider: brain_adapter_for_cli_kind(coding_plan).to_owned(),
                model_id: coding_plan.to_owned(),
                credential_id: String::new(),
                cli_kind: coding_plan.to_owned(),
                effort: String::new(),
            };
            let synthetic = ModelSlotConfig {
                bot_id: coding_plan.to_owned(),
                brain: Some(brain.clone()),
                routine_cheap: Some(brain),
                updated_at: 0,
            };
            let display_name = get_coding_plan_setup(coding_plan)
                .map(|s| s.display_name)
                .unwrap_or(coding_plan)
                .to_owned();
            CodingPlanReadiness {
                coding_plan: coding_plan.to_owned(),
                display_name,
                readiness: Some(bot_model_readiness(
                    Some(&synthetic),
                    discovery,
                    credentials,
                    quota_windows,
                )),
            }
        })
        .collect()
}

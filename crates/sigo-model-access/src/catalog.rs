//! Canonical model provider catalog, coding plan metadata, and pure helper functions
//! matching `contexts/model-access/src/{provider-registry,contract-readiness,contract-helpers}.ts`.
use sigo_types::id::ModelId;

pub use sigo_coding_plans::DetectedCliAgent;
pub(crate) use sigo_coding_plans::{
    CLI_SUBSCRIPTION_KINDS, brain_adapter_for_cli_kind, get_coding_plan_setup,
    undiscovered_host_runtimes,
};

/// Canonical default model ID for coding plan targets (decision 0137).
pub(crate) const CODING_PLAN_DEFAULT_MODEL_ID: &str = "default";

/// Legacy placeholder model IDs stored before coding plans supported explicit model selection.
pub(crate) const LEGACY_CODING_PLAN_MODEL_IDS: &[&str] =
    &["claude-sonnet-4-5", "gpt-5-codex", "antigravity-pro"];

/// Normalizes legacy coding plan placeholder IDs to `"default"`.
pub(crate) fn coding_plan_model_id(model_id: ModelId) -> ModelId {
    if LEGACY_CODING_PLAN_MODEL_IDS.contains(&model_id.as_str()) {
        ModelId::from_static(CODING_PLAN_DEFAULT_MODEL_ID)
    } else {
        model_id
    }
}

/// Validates a coding plan thinking effort value (`^\w{1,32}$`).
pub(crate) fn is_valid_effort(effort: &str) -> bool {
    !effort.is_empty()
        && effort.len() <= 32
        && effort
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub(crate) const LISTED_MODEL_PROVIDER_IDS: &[&str] = &[
    "anthropic",
    "openai",
    "google",
    "openrouter",
    "deepseek",
    "kimi",
];

pub(crate) const MODEL_PROVIDER_PROTOCOLS: &[&str] = &["anthropic-messages", "openai-completions"];

pub(crate) const MODEL_ACCESS_MODES: &[&str] = &["subscription_cli", "byok_api", "custom_https"];

pub(crate) const PROVIDER_PROBE_ERROR_CODES: &[&str] = &[
    "invalid_key",
    "out_of_credit",
    "rate_limited",
    "model_unavailable",
    "tool_unsupported",
    "network_error",
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct ModelProviderEndpoint {
    pub base_url: &'static str,
    pub region: Option<&'static str>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ModelProviderDef {
    pub id: &'static str,
    pub display_name: &'static str,
    pub protocol: &'static str,
    pub endpoints: &'static [ModelProviderEndpoint],
    pub usage_url: Option<&'static str>,
    pub supports_balance: bool,
    pub recommended_model: &'static str,
}

pub(crate) const MODEL_PROVIDERS: &[ModelProviderDef] = &[
    ModelProviderDef {
        id: "anthropic",
        display_name: "Anthropic",
        protocol: "anthropic-messages",
        endpoints: &[ModelProviderEndpoint {
            base_url: "https://api.anthropic.com",
            region: None,
        }],
        usage_url: Some("https://console.anthropic.com/settings/billing"),
        supports_balance: false,
        recommended_model: "claude-sonnet-4-6",
    },
    ModelProviderDef {
        id: "openai",
        display_name: "OpenAI",
        protocol: "openai-completions",
        endpoints: &[ModelProviderEndpoint {
            base_url: "https://api.openai.com/v1",
            region: None,
        }],
        usage_url: Some("https://platform.openai.com/settings/organization/billing/overview"),
        supports_balance: false,
        recommended_model: "gpt-5",
    },
    ModelProviderDef {
        id: "google",
        display_name: "Google Gemini",
        protocol: "openai-completions",
        endpoints: &[ModelProviderEndpoint {
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
            region: None,
        }],
        usage_url: Some("https://aistudio.google.com/usage"),
        supports_balance: false,
        recommended_model: "gemini-2.5-pro",
    },
    ModelProviderDef {
        id: "openrouter",
        display_name: "OpenRouter",
        protocol: "openai-completions",
        endpoints: &[ModelProviderEndpoint {
            base_url: "https://openrouter.ai/api/v1",
            region: None,
        }],
        usage_url: Some("https://openrouter.ai/settings/credits"),
        supports_balance: true,
        recommended_model: "anthropic/claude-sonnet-4-6",
    },
    ModelProviderDef {
        id: "deepseek",
        display_name: "DeepSeek",
        protocol: "openai-completions",
        endpoints: &[ModelProviderEndpoint {
            base_url: "https://api.deepseek.com/v1",
            region: None,
        }],
        usage_url: Some("https://platform.deepseek.com/top_up"),
        supports_balance: true,
        recommended_model: "deepseek-chat",
    },
    ModelProviderDef {
        id: "kimi",
        display_name: "Kimi",
        protocol: "openai-completions",
        endpoints: &[
            ModelProviderEndpoint {
                base_url: "https://api.moonshot.ai/v1",
                region: Some("intl"),
            },
            ModelProviderEndpoint {
                base_url: "https://api.moonshot.cn/v1",
                region: Some("cn"),
            },
        ],
        usage_url: Some("https://platform.moonshot.ai/console/pay"),
        supports_balance: true,
        recommended_model: "kimi-k2.5",
    },
    ModelProviderDef {
        id: "custom",
        display_name: "Custom endpoint",
        protocol: "openai-completions",
        endpoints: &[],
        usage_url: None,
        supports_balance: false,
        recommended_model: "",
    },
];

pub(crate) fn get_model_provider(id: &str) -> Option<&'static ModelProviderDef> {
    MODEL_PROVIDERS.iter().find(|p| p.id == id)
}

pub(crate) fn is_listed_provider(id: &str) -> bool {
    LISTED_MODEL_PROVIDER_IDS.contains(&id)
}

pub(crate) fn is_valid_protocol(protocol: &str) -> bool {
    MODEL_PROVIDER_PROTOCOLS.contains(&protocol)
}

pub(crate) fn is_valid_mode(mode: &str) -> bool {
    MODEL_ACCESS_MODES.contains(&mode)
}

pub(crate) fn get_provider_endpoint(
    id: &str,
    region: Option<&str>,
) -> Option<&'static ModelProviderEndpoint> {
    let provider = get_model_provider(id)?;
    if let Some(target_region) = region
        && let Some(found) = provider
            .endpoints
            .iter()
            .find(|ep| ep.region == Some(target_region))
    {
        return Some(found);
    }
    provider.endpoints.first()
}

pub(crate) fn subscription_key_for_cli(cli_kind: &str) -> String {
    format!("cli:{cli_kind}")
}

/// Returns the last four characters of an API key (or the full trimmed value when shorter).
pub(crate) fn extract_key_last4(raw_key: &str) -> String {
    let trimmed = raw_key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 4 {
        trimmed.to_owned()
    } else {
        chars
            .get(chars.len() - 4..)
            .unwrap_or_default()
            .iter()
            .collect()
    }
}

/// Formats a live remaining balance as shown in `DeskModels` (`$12.40 left`, `¥86.20 left`).
pub(crate) fn format_credential_balance(amount: f64, currency: &str) -> String {
    let symbol = if currency == "CNY" { "¥" } else { "$" };
    let clamped = if amount.is_finite() {
        amount.max(0.0)
    } else {
        0.0
    };
    format!("{symbol}{clamped:.2} left")
}

pub(crate) fn pick_recommended_coding_cli(detected: &[DetectedCliAgent]) -> String {
    detected
        .iter()
        .find(|agent| agent.detected)
        .map_or_else(|| "claude-code".to_owned(), |agent| agent.id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_coding_plan_model_ids_normalize_to_default() {
        for legacy in ["claude-sonnet-4-5", "gpt-5-codex", "antigravity-pro"] {
            assert_eq!(
                coding_plan_model_id(legacy.parse().unwrap()).as_str(),
                "default"
            );
        }
        assert_eq!(
            coding_plan_model_id("opus".parse().unwrap()).as_str(),
            "opus"
        );
        assert_eq!(
            coding_plan_model_id("default".parse().unwrap()).as_str(),
            "default"
        );
    }

    #[test]
    fn effort_validation_accepts_only_short_plain_words() {
        for valid in ["low", "medium", "high", "xhigh", "max", "none", "level_2"] {
            assert!(is_valid_effort(valid), "expected valid effort: {valid}");
        }
        let too_long = "a".repeat(33);
        for invalid in ["", "high --yolo", "\"x\"", "low-med", too_long.as_str()] {
            assert!(
                !is_valid_effort(invalid),
                "expected invalid effort: {invalid}"
            );
        }
    }
}

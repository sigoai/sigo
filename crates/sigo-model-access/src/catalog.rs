//! Canonical model provider catalog, coding plan metadata, and pure helper functions
//! matching `contexts/model-access/src/{provider-registry,contract-readiness,contract-helpers}.ts`.
use std::collections::HashMap;
use std::sync::LazyLock;

use serde::Deserialize;
use sigo_types::id::{CliAgentId, CredentialId, ModelId};

/// The listed models of each provider, from the file that Web and Mobile read.
static LISTED_MODELS: LazyLock<HashMap<String, Vec<ListedModel>>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../contexts/model-access/src/listed-models.json"
    ))
    .unwrap_or_default()
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListedModel {
    id: String,
    sees_images: bool,
}

/// Whether the catalog says that this model sees images. One that is not listed does not.
pub(crate) fn listed_model_sees_images(provider: &str, model: &ModelId) -> bool {
    LISTED_MODELS
        .get(provider)
        .and_then(|models| models.iter().find(|listed| listed.id == model.as_str()))
        .is_some_and(|listed| listed.sees_images)
}

/// A coding CLI observed on the local computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedCliAgent {
    pub id: CliAgentId,
    pub binary: String,
    pub display_name: String,
    pub detected: bool,
    pub status: String,
    pub executable_path: String,
    pub version: String,
    pub brain_adapter_kind: String,
    pub coding_run_command: String,
    pub updated_at: i64,
}

/// The first `major.minor.patch` in what a CLI prints for `--version`.
pub(crate) fn release_in(version: &str) -> Option<[u32; 3]> {
    version.split_whitespace().find_map(|word| {
        let release = word.split(['-', '+']).next()?;
        let mut parts = release.trim_start_matches('v').split('.');
        let mut next = || parts.next()?.parse().ok();
        Some([next()?, next()?, next()?])
    })
}

pub(crate) const CLI_SUBSCRIPTION_KINDS: &[&str] = &["claude-code", "codex", "antigravity"];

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

#[derive(Debug, Clone, Copy)]
pub(crate) struct CodingPlanSetup {
    pub id: &'static str,
    pub display_name: &'static str,
    pub install_command: Option<&'static str>,
    pub install_guide_url: &'static str,
    pub sign_in_command: &'static str,
    pub binaries: &'static [&'static str],
    pub login_status_args: &'static str,
    pub brain_adapter_kind: &'static str,
}

impl CodingPlanSetup {
    /// The binary named first in `binaries`, falling back to the setup id when none is listed.
    pub(crate) fn primary_binary(&self) -> &'static str {
        self.binaries.first().copied().unwrap_or(self.id)
    }
}

pub(crate) const CODING_PLAN_SETUPS: &[CodingPlanSetup] = &[
    CodingPlanSetup {
        id: "claude-code",
        display_name: "Claude Code",
        install_command: Some("npm install -g @anthropic-ai/claude-code"),
        install_guide_url: "https://docs.anthropic.com/en/docs/claude-code/setup",
        sign_in_command: "claude auth login",
        binaries: &["claude"],
        login_status_args: "auth status",
        brain_adapter_kind: "claude-agent-sdk",
    },
    CodingPlanSetup {
        id: "codex",
        display_name: "Codex",
        install_command: Some("npm install -g @openai/codex"),
        install_guide_url: "https://developers.openai.com/codex/cli",
        sign_in_command: "codex login",
        binaries: &["codex"],
        login_status_args: "login status",
        brain_adapter_kind: "codex-app-server",
    },
    CodingPlanSetup {
        id: "antigravity",
        display_name: "Antigravity",
        install_command: None,
        install_guide_url: "https://antigravity.google/download",
        sign_in_command: "agy login",
        binaries: &["agy", "antigravity"],
        login_status_args: "login --status",
        brain_adapter_kind: "antigravity-acp",
    },
];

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

pub(crate) fn get_coding_plan_setup(id: &str) -> Option<&'static CodingPlanSetup> {
    CODING_PLAN_SETUPS.iter().find(|c| c.id == id)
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

/// The same for an API key, whose provider can limit how much it is asked.
/// A model of a plan that has a limit of its own.
pub(crate) fn subscription_key_for_model(cli_kind: &str, model: &ModelId) -> String {
    format!("{}:{model}", subscription_key_for_cli(cli_kind))
}

pub(crate) fn subscription_key_for_credential(credential: &CredentialId) -> String {
    format!("credential:{credential}")
}

pub(crate) fn brain_adapter_for_cli_kind(cli_kind: &str) -> &'static str {
    get_coding_plan_setup(cli_kind).map_or("claude-agent-sdk", |s| s.brain_adapter_kind)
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

pub(crate) fn undiscovered_host_runtimes(now_ms: i64) -> Vec<DetectedCliAgent> {
    CODING_PLAN_SETUPS
        .iter()
        .map(|setup| DetectedCliAgent {
            id: CliAgentId::from_static(setup.id),
            binary: setup.primary_binary().to_owned(),
            display_name: setup.display_name.to_owned(),
            detected: false,
            status: "not_found".to_owned(),
            executable_path: String::new(),
            version: String::new(),
            brain_adapter_kind: setup.brain_adapter_kind.to_owned(),
            coding_run_command: setup.primary_binary().to_owned(),
            updated_at: now_ms,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_release_is_read_from_what_each_cli_prints() {
        for (printed, release) in [
            ("2.1.358 (Claude Code)", Some([2, 1, 358])),
            ("codex-cli 0.180.0", Some([0, 180, 0])),
            ("codex-cli 0.181.0-alpha.3", Some([0, 181, 0])),
            ("1.6.5", Some([1, 6, 5])),
            ("2.1", None),
            ("", None),
        ] {
            assert_eq!(release_in(printed), release, "{printed}");
        }
    }

    #[test]
    fn each_listed_model_says_whether_it_sees_images() {
        for provider in MODEL_PROVIDERS {
            let listed = LISTED_MODELS.get(provider.id);
            assert_eq!(listed.is_some(), is_listed_provider(provider.id));
            // The file is the one that the providers here belong to.
            assert!(listed.is_none_or(|models| {
                models
                    .iter()
                    .any(|model| model.id == provider.recommended_model)
            }));
        }
        let sees =
            |provider, model| listed_model_sees_images(provider, &ModelId::from_static(model));
        assert!(sees("anthropic", "claude-sonnet-4-6"));
        assert!(!sees("deepseek", "deepseek-chat"));
        assert!(!sees("anthropic", "claude-unlisted"));
        assert!(!sees("custom", "claude-sonnet-4-6"));
    }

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

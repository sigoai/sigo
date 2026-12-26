//! Provider verification, custom endpoint discovery/probing, and live balance requests.
use sigo_types::id::{CredentialId, ModelId};

use reqwest::header::{AUTHORIZATION, HeaderValue};
use serde_json::Value;
use std::collections::HashSet;

use super::http::build_http_client;
use super::{
    BALANCE_TIMEOUT, CUSTOM_DISCOVERY_TIMEOUT, CustomDiscoverySuccess, CustomProbeSuccess,
    PROVIDER_PROBE_TIMEOUT, ProviderProbeFailure, ProviderProbeSuccess, ToolProbeVerdict,
    build_auth_headers, build_custom_models_url, build_probe_body, build_probe_endpoint_url,
    build_provider_probe_error, classify_provider_probe_http_error, format_credential_balance,
    get_model_provider, get_provider_endpoint, has_tool_call_response, redirect_rejected_error,
    validate_custom_endpoint_url,
};

pub(crate) struct CredentialBalance {
    pub credential_id: CredentialId,
    pub provider: String,
    pub status: String,
    pub amount: Option<f64>,
    pub currency: String,
    pub formatted: String,
}

async fn probe_single_listed_endpoint(
    provider: &str,
    protocol: &str,
    base_url: &str,
    region: Option<&str>,
    api_key: &str,
    model_id: &ModelId,
) -> Result<ProviderProbeSuccess, ProviderProbeFailure> {
    let client = build_http_client().map_err(|error| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        )
        .with_source(crate::error::ModelAccessHttpError(error))
    })?;
    let url = build_probe_endpoint_url(base_url, protocol);
    let headers = build_auth_headers(protocol, Some(api_key), true)?;
    let max_tokens = if provider == "openai" { 16 } else { 1 };
    let body = build_probe_body(protocol, model_id, max_tokens, provider == "openai");

    let response = client
        .post(&url)
        .timeout(PROVIDER_PROBE_TIMEOUT)
        .headers(headers)
        .json(&body)
        .send()
        .await
        .map_err(|error| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "byok_api"),
            )
            .with_source(error)
        })?;

    let status = response.status().as_u16();
    if (300..400).contains(&status) {
        return Err(ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        ));
    }

    let raw_text = response.text().await.unwrap_or_default();
    let parsed_json: Option<Value> = serde_json::from_str(&raw_text).ok();

    if !(200..300).contains(&status) {
        let code = classify_provider_probe_http_error(status, parsed_json.as_ref(), &raw_text);
        return Err(ProviderProbeFailure::new(
            code,
            build_provider_probe_error(code, "byok_api"),
        ));
    }

    let verdict = parsed_json
        .as_ref()
        .map_or(ToolProbeVerdict::Malformed, |val| {
            has_tool_call_response(val, protocol)
        });
    match verdict {
        ToolProbeVerdict::Ok => Ok(ProviderProbeSuccess {
            model_id: model_id.to_owned(),
            region: region.map(ToOwned::to_owned),
        }),
        ToolProbeVerdict::ToolUnsupported => Err(ProviderProbeFailure::new(
            "tool_unsupported",
            build_provider_probe_error("tool_unsupported", "byok_api"),
        )),
        ToolProbeVerdict::Malformed => Err(ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        )),
    }
}

/// Verifies a listed model provider API key before saving (30s timeout, no retries; Kimi tries
/// `intl` then `cn` ONLY on `invalid_key`).
pub(crate) async fn probe_model_provider(
    provider: &str,
    api_key: &str,
    model_id_override: Option<&ModelId>,
    base_url_override: Option<&str>,
) -> Result<ProviderProbeSuccess, ProviderProbeFailure> {
    let Some(def) = get_model_provider(provider) else {
        return Err(ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        ));
    };
    let model_id = model_id_override
        .cloned()
        .unwrap_or_else(|| ModelId::from_static(def.recommended_model));

    let endpoints: Vec<(String, Option<String>)> = if let Some(override_url) = base_url_override {
        vec![(
            override_url.to_owned(),
            def.endpoints
                .first()
                .and_then(|e| e.region)
                .map(ToOwned::to_owned),
        )]
    } else {
        def.endpoints
            .iter()
            .map(|e| (e.base_url.to_owned(), e.region.map(ToOwned::to_owned)))
            .collect()
    };

    let mut last_err = ProviderProbeFailure::new(
        "network_error",
        build_provider_probe_error("network_error", "byok_api"),
    );

    for (base_url, region) in endpoints {
        match probe_single_listed_endpoint(
            provider,
            def.protocol,
            &base_url,
            region.as_deref(),
            api_key,
            &model_id,
        )
        .await
        {
            Ok(ok) => return Ok(ok),
            Err(err) => {
                let try_next = err.error_code == "invalid_key";
                last_err = err;
                if !try_next {
                    return Err(last_err);
                }
            }
        }
    }

    Err(last_err)
}

fn extract_model_ids(payload: &Value) -> Vec<ModelId> {
    let items = payload
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| payload.get("models").and_then(Value::as_array));
    let Some(items) = items else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| item.get("name").and_then(Value::as_str))
            .map_or("", str::trim);
        let Ok(id) = id.parse::<ModelId>() else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        out.push(id);
    }
    out
}

/// Discovers live `/models` from an SSRF-validated custom OpenAI- or Anthropic-compatible HTTPS endpoint.
pub(crate) async fn discover_custom_endpoint_models(
    base_url: &str,
    protocol: &str,
    api_key: Option<&str>,
    allow_loopback_for_tests: bool,
) -> Result<CustomDiscoverySuccess, ProviderProbeFailure> {
    let normalized_url = validate_custom_endpoint_url(base_url, allow_loopback_for_tests)
        .await
        .map_err(|error| ProviderProbeFailure::new("network_error", error))?;

    let client = build_http_client().map_err(|error| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "custom_https"),
        )
        .with_source(crate::error::ModelAccessHttpError(error))
    })?;
    let url = build_custom_models_url(&normalized_url, protocol);
    let headers = build_auth_headers(protocol, api_key, false)?;

    let response = client
        .get(&url)
        .timeout(CUSTOM_DISCOVERY_TIMEOUT)
        .headers(headers)
        .send()
        .await
        .map_err(|error| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "custom_https"),
            )
            .with_source(error)
        })?;

    let status = response.status().as_u16();
    if (300..400).contains(&status) {
        return Err(ProviderProbeFailure::new(
            "network_error",
            redirect_rejected_error(status),
        ));
    }

    let raw_text = response.text().await.unwrap_or_default();
    let parsed_json: Option<Value> = serde_json::from_str(&raw_text).ok();

    if !(200..300).contains(&status) {
        let code = classify_provider_probe_http_error(status, parsed_json.as_ref(), &raw_text);
        return Err(ProviderProbeFailure::new(
            code,
            build_provider_probe_error(code, "custom_https"),
        ));
    }

    let models = parsed_json
        .as_ref()
        .map(extract_model_ids)
        .unwrap_or_default();
    Ok(CustomDiscoverySuccess {
        normalized_url,
        models,
    })
}

/// Verifies tool-calling capability on an SSRF-validated custom HTTPS endpoint before saving.
pub(crate) async fn probe_custom_endpoint(
    base_url: &str,
    protocol: &str,
    api_key: Option<&str>,
    model_id: &ModelId,
    allow_loopback_for_tests: bool,
) -> Result<CustomProbeSuccess, ProviderProbeFailure> {
    let normalized_url = validate_custom_endpoint_url(base_url, allow_loopback_for_tests)
        .await
        .map_err(|error| ProviderProbeFailure::new("network_error", error))?;

    let client = build_http_client().map_err(|error| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "custom_https"),
        )
        .with_source(crate::error::ModelAccessHttpError(error))
    })?;
    let url = build_probe_endpoint_url(&normalized_url, protocol);
    let headers = build_auth_headers(protocol, api_key, true)?;
    let body = build_probe_body(protocol, model_id, 64, false);

    let response = client
        .post(&url)
        .timeout(PROVIDER_PROBE_TIMEOUT)
        .headers(headers)
        .json(&body)
        .send()
        .await
        .map_err(|error| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "custom_https"),
            )
            .with_source(error)
        })?;

    let status = response.status().as_u16();
    if (300..400).contains(&status) {
        return Err(ProviderProbeFailure::new(
            "network_error",
            redirect_rejected_error(status),
        ));
    }

    let raw_text = response.text().await.unwrap_or_default();
    let parsed_json: Option<Value> = serde_json::from_str(&raw_text).ok();

    if !(200..300).contains(&status) {
        let code = classify_provider_probe_http_error(status, parsed_json.as_ref(), &raw_text);
        return Err(ProviderProbeFailure::new(
            code,
            build_provider_probe_error(code, "custom_https"),
        ));
    }

    let verdict = parsed_json
        .as_ref()
        .map_or(ToolProbeVerdict::Malformed, |val| {
            has_tool_call_response(val, protocol)
        });
    match verdict {
        ToolProbeVerdict::Ok => Ok(CustomProbeSuccess { normalized_url }),
        ToolProbeVerdict::ToolUnsupported => Err(ProviderProbeFailure::new(
            "tool_unsupported",
            build_provider_probe_error("tool_unsupported", "custom_https"),
        )),
        ToolProbeVerdict::Malformed => Err(ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "custom_https"),
        )),
    }
}

fn resolve_balance_url(
    provider: &str,
    region: Option<&str>,
    base_url_override: Option<&str>,
) -> Option<String> {
    let base = base_url_override
        .map(ToOwned::to_owned)
        .or_else(|| get_provider_endpoint(provider, region).map(|e| e.base_url.to_owned()))?;
    let trimmed = base.trim_end_matches('/');
    match provider {
        "openrouter" => Some(format!("{trimmed}/credits")),
        "deepseek" => {
            let root = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
            Some(format!("{root}/user/balance"))
        }
        "kimi" => Some(format!("{trimmed}/users/me/balance")),
        _ => None,
    }
}

fn parse_finite_number(val: &Value) -> Option<f64> {
    match val {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn normalize_currency(raw: Option<&str>, fallback: &'static str) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        Some("CNY" | "RMB") => "CNY",
        Some("USD") => "USD",
        _ => fallback,
    }
}

pub(super) fn parse_provider_balance(
    provider: &str,
    region: Option<&str>,
    body: &Value,
) -> Option<(f64, &'static str)> {
    match provider {
        "openrouter" => {
            let data = body.get("data")?;
            let total = parse_finite_number(data.get("total_credits")?)?;
            let usage = parse_finite_number(data.get("total_usage")?)?;
            let remaining = (total - usage).max(0.0);
            Some(((remaining * 100.0).round() / 100.0, "USD"))
        }
        "deepseek" => {
            let infos = body.get("balance_infos")?.as_array()?;
            if infos.is_empty() {
                return None;
            }
            let chosen = infos
                .iter()
                .find(|entry| {
                    entry
                        .get("total_balance")
                        .and_then(parse_finite_number)
                        .is_some_and(|v| v > 0.0)
                })
                .or_else(|| infos.first())?;
            let amount = parse_finite_number(chosen.get("total_balance")?)?;
            let currency =
                normalize_currency(chosen.get("currency").and_then(Value::as_str), "CNY");
            Some(((amount.max(0.0) * 100.0).round() / 100.0, currency))
        }
        "kimi" => {
            let data = body.get("data")?;
            let amount = parse_finite_number(data.get("available_balance")?)?;
            let currency = if region == Some("cn") { "CNY" } else { "USD" };
            Some(((amount.max(0.0) * 100.0).round() / 100.0, currency))
        }
        _ => None,
    }
}

fn balance_status(credential_id: &CredentialId, provider: &str, status: &str) -> CredentialBalance {
    CredentialBalance {
        credential_id: credential_id.clone(),
        provider: provider.to_owned(),
        status: status.to_owned(),
        amount: None,
        currency: String::new(),
        formatted: String::new(),
    }
}

/// Fetches live on-demand balance for OpenRouter, DeepSeek, or Kimi (never persisted).
pub(crate) async fn fetch_credential_balance(
    credential_id: &CredentialId,
    provider: &str,
    api_key: &str,
    region: Option<&str>,
    base_url_override: Option<&str>,
) -> CredentialBalance {
    let Some(def) = get_model_provider(provider) else {
        return balance_status(credential_id, provider, "unsupported");
    };
    if !def.supports_balance || !matches!(provider, "openrouter" | "deepseek" | "kimi") {
        return balance_status(credential_id, provider, "unsupported");
    }

    let Some(url) = resolve_balance_url(provider, region, base_url_override) else {
        return balance_status(credential_id, provider, "unavailable");
    };

    let Ok(auth_val) = HeaderValue::from_str(&format!("Bearer {}", api_key.trim())) else {
        return balance_status(credential_id, provider, "unavailable");
    };
    let Ok(client) = build_http_client() else {
        return balance_status(credential_id, provider, "unavailable");
    };
    let Ok(response) = client
        .get(&url)
        .timeout(BALANCE_TIMEOUT)
        .header(AUTHORIZATION, auth_val)
        .header("Accept", "application/json")
        .send()
        .await
    else {
        return balance_status(credential_id, provider, "unavailable");
    };

    if !response.status().is_success() {
        return balance_status(credential_id, provider, "unavailable");
    }

    let Ok(body) = response.json::<Value>().await else {
        return balance_status(credential_id, provider, "unavailable");
    };

    let Some((amount, currency)) = parse_provider_balance(provider, region, &body) else {
        return balance_status(credential_id, provider, "unavailable");
    };

    CredentialBalance {
        credential_id: credential_id.clone(),
        provider: provider.to_owned(),
        status: "available".to_owned(),
        amount: Some(amount),
        currency: currency.to_owned(),
        formatted: format_credential_balance(amount, currency),
    }
}

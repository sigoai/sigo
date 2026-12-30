//! Provider HTTP verification probes, custom endpoint discovery, and live balance queries.
//!
//! Uses `reqwest` + `rustls` (`aws-lc-rs`, `webpki-roots`, plus optional `NODE_EXTRA_CA_CERTS`
//! PEM certificates for local HTTPS test fixtures) with automatic redirects disabled.
use sigo_types::id::ModelId;

use std::time::Duration;

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use serde_json::{Value, json};

use crate::catalog::{format_credential_balance, get_model_provider, get_provider_endpoint};
use crate::endpoint_guard::validate_custom_endpoint_url;
use crate::readiness::NormalizedModelError;

mod http;
mod requests;
mod sight;

pub(crate) use http::{HttpClientError, build_http_client};
pub(crate) use requests::{
    CredentialBalance, discover_custom_endpoint_models, fetch_credential_balance,
    probe_custom_endpoint, probe_model_provider,
};
pub(crate) use sight::probe_custom_sight;

pub(crate) const PROVIDER_PROBE_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const CUSTOM_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);
pub(crate) const BALANCE_TIMEOUT: Duration = Duration::from_secs(10);

const PROBE_TOOL_NAME: &str = "sigo_probe_echo";
const ANTHROPIC_API_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone)]
pub(crate) struct ProviderProbeSuccess {
    pub model_id: ModelId,
    pub region: Option<String>,
}

#[derive(Debug, thiserror::Error)]
enum ProbeSource {
    #[error("{0}")]
    Client(#[from] crate::error::ModelAccessHttpError),
    #[error("{0}")]
    Request(#[from] reqwest::Error),
    #[error("{0}")]
    Header(#[from] reqwest::header::InvalidHeaderValue),
}

#[derive(Debug, thiserror::Error)]
#[error("{error}")]
pub(crate) struct ProviderProbeFailure {
    pub error_code: String,
    pub error: Box<NormalizedModelError>,
    #[source]
    source: Option<ProbeSource>,
}

impl ProviderProbeFailure {
    pub(crate) fn new(error_code: impl Into<String>, error: NormalizedModelError) -> Self {
        Self {
            error_code: error_code.into(),
            error: Box::new(error),
            source: None,
        }
    }

    fn with_source(mut self, source: impl Into<ProbeSource>) -> Self {
        self.source = Some(source.into());
        self
    }
}

#[derive(Debug, Clone)]
pub(crate) struct CustomDiscoverySuccess {
    pub normalized_url: String,
    pub models: Vec<ModelId>,
}

#[derive(Debug, Clone)]
pub(crate) struct CustomProbeSuccess {
    pub normalized_url: String,
}

pub(crate) fn build_probe_endpoint_url(base_url: &str, protocol: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    if protocol == "anthropic-messages" {
        if trimmed.ends_with("/v1/messages") {
            return trimmed.to_owned();
        }
        if trimmed.ends_with("/v1") {
            return format!("{trimmed}/messages");
        }
        return format!("{trimmed}/v1/messages");
    }
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_owned()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

pub(crate) fn build_custom_models_url(normalized_url: &str, protocol: &str) -> String {
    let trimmed = normalized_url.trim_end_matches('/');
    if protocol == "anthropic-messages" {
        if trimmed.ends_with("/v1/models") {
            return trimmed.to_owned();
        }
        if let Some(prefix) = trimmed.strip_suffix("/v1/messages") {
            return format!("{prefix}/v1/models");
        }
        if trimmed.ends_with("/v1") {
            return format!("{trimmed}/models");
        }
        return format!("{trimmed}/v1/models");
    }
    if trimmed.ends_with("/models") {
        return trimmed.to_owned();
    }
    if let Some(prefix) = trimmed.strip_suffix("/chat/completions") {
        return format!("{prefix}/models");
    }
    format!("{trimmed}/models")
}

fn build_probe_body(
    protocol: &str,
    model_id: &ModelId,
    max_tokens: u32,
    use_completion_tokens: bool,
) -> Value {
    if protocol == "anthropic-messages" {
        return json!({
            "model": model_id,
            "max_tokens": max_tokens,
            "messages": [{ "role": "user", "content": "ping" }],
            "tools": [{
                "name": PROBE_TOOL_NAME,
                "description": "Connectivity and tool-call capability probe.",
                "input_schema": {
                    "type": "object",
                    "properties": { "ok": { "type": "boolean" } },
                    "additionalProperties": false
                }
            }],
            "tool_choice": { "type": "tool", "name": PROBE_TOOL_NAME }
        });
    }

    let mut body = json!({
        "model": model_id,
        "messages": [{ "role": "user", "content": "ping" }],
        "tools": [{
            "type": "function",
            "function": {
                "name": PROBE_TOOL_NAME,
                "description": "Connectivity and tool-call capability probe.",
                "parameters": {
                    "type": "object",
                    "properties": { "ok": { "type": "boolean" } },
                    "additionalProperties": false
                }
            }
        }],
        "tool_choice": { "type": "function", "function": { "name": PROBE_TOOL_NAME } }
    });
    if let Some(obj) = body.as_object_mut() {
        if use_completion_tokens {
            obj.insert("max_completion_tokens".to_owned(), json!(max_tokens));
        } else {
            obj.insert("max_tokens".to_owned(), json!(max_tokens));
        }
    }
    body
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolProbeVerdict {
    Ok,
    ToolUnsupported,
    Malformed,
}

fn has_tool_call_response(body: &Value, protocol: &str) -> ToolProbeVerdict {
    if protocol == "anthropic-messages" {
        let Some(content) = body.get("content").and_then(Value::as_array) else {
            return ToolProbeVerdict::Malformed;
        };
        let has_tool_block = content
            .iter()
            .any(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"));
        let stop_reason = body.get("stop_reason").and_then(Value::as_str);
        if has_tool_block || stop_reason == Some("tool_use") {
            return ToolProbeVerdict::Ok;
        }
        return ToolProbeVerdict::ToolUnsupported;
    }

    let Some(choices) = body.get("choices").and_then(Value::as_array) else {
        return ToolProbeVerdict::Malformed;
    };
    let Some(first) = choices.first() else {
        return ToolProbeVerdict::Malformed;
    };
    let Some(message) = first.get("message").and_then(Value::as_object) else {
        return ToolProbeVerdict::Malformed;
    };
    let has_tool_calls = message
        .get("tool_calls")
        .and_then(Value::as_array)
        .is_some_and(|calls| !calls.is_empty());
    let finish_reason = first.get("finish_reason").and_then(Value::as_str);
    if has_tool_calls || finish_reason == Some("tool_calls") {
        return ToolProbeVerdict::Ok;
    }
    ToolProbeVerdict::ToolUnsupported
}

fn read_string_field(val: &Value, key: &str) -> String {
    match val.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn extract_provider_error(raw: Option<&Value>, raw_text: &str) -> (String, String) {
    let Some(body) = raw else {
        return (String::new(), raw_text.to_owned());
    };
    let candidate = if let Some(arr) = body.as_array() {
        arr.first().unwrap_or(body)
    } else {
        body
    };
    let source = candidate
        .get("error")
        .filter(|v| v.is_object())
        .unwrap_or(candidate);

    let mut detail_reason = String::new();
    if let Some(details) = source.get("details").and_then(Value::as_array) {
        for item in details {
            let r = read_string_field(item, "reason");
            if !r.is_empty() {
                detail_reason = r;
                break;
            }
        }
    }

    let code = {
        let c = read_string_field(source, "code");
        if c.is_empty() { detail_reason } else { c }
    };
    let ty = {
        let t = read_string_field(source, "type");
        if t.is_empty() {
            read_string_field(candidate, "type")
        } else {
            t
        }
    };
    let status = read_string_field(source, "status");
    let message = {
        let m = read_string_field(source, "message");
        if m.is_empty() {
            read_string_field(candidate, "message")
        } else {
            m
        }
    };
    (format!("{code} {ty} {status}"), message)
}

fn contains_any(haystack_lower: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack_lower.contains(needle))
}

fn is_out_of_credit_code(lower: &str) -> bool {
    contains_any(
        lower,
        &[
            "insufficient_quota",
            "exceeded_current_quota_error",
            "insufficient_balance",
            "insufficient_credit",
            "out_of_credit",
            "billing_hard_limit_reached",
            "account_deactivated_billing",
            "payment_required",
        ],
    )
}

fn is_out_of_credit_message(lower: &str) -> bool {
    contains_any(
        lower,
        &[
            "credit balance is too low",
            "insufficient_quota",
            "insufficient quota",
            "exceeded your current quota",
            "exceeded_current_quota_error",
            "insufficient balance",
            "insufficient credit",
            "insufficient funds",
            "out of credit",
            "more credits",
            "add credit",
            "purchase credit",
            "payment required",
            "billing hard limit",
            "recharge",
            "not enough balance",
        ],
    )
}

fn is_invalid_key_text(lower: &str) -> bool {
    contains_any(
        lower,
        &[
            "api_key_invalid",
            "invalid_api_key",
            "invalid_authentication_error",
            "authentication_error",
            "api key not valid",
            "incorrect api key",
            "invalid x-api-key",
            "invalid api key",
            "unauthorized",
        ],
    )
}

fn is_model_unavailable_code(lower: &str) -> bool {
    contains_any(lower, &["model_not_found", "not_found_error"])
}

fn is_model_unavailable_message(lower: &str) -> bool {
    if contains_any(
        lower,
        &[
            "does not have access to model",
            "does not have access to the model",
            "unknown model",
            "invalid model",
        ],
    ) {
        return true;
    }
    if let Some(pos) = lower.find("model") {
        let window = &lower[pos..lower.floor_char_boundary(pos + 64)];
        return contains_any(
            window,
            &[
                "not found",
                "does not exist",
                "not available",
                "unavailable",
                "not supported",
                "tier",
                "permission",
                "access",
            ],
        );
    }
    false
}

fn is_tool_unsupported_message(lower: &str) -> bool {
    if contains_any(
        lower,
        &[
            "does not support tools",
            "does not support function",
            "function calling is not supported",
            "function calling not supported",
        ],
    ) {
        return true;
    }
    if let Some(pos) = lower.find("tool") {
        let window = &lower[pos..lower.floor_char_boundary(pos + 64)];
        return contains_any(
            window,
            &["not supported", "unsupported", "not allowed", "disabled"],
        );
    }
    false
}

fn is_rate_limit_code(lower: &str) -> bool {
    contains_any(
        lower,
        &["rate_limit", "too_many_requests", "overloaded_error"],
    )
}

/// Classifies a non-2xx provider HTTP response into one of the 6 canonical ADR-0070 probe codes.
/// Raw upstream body text is inspected locally and never returned to clients.
pub(crate) fn classify_provider_probe_http_error(
    http_status: u16,
    raw_json: Option<&Value>,
    raw_text: &str,
) -> &'static str {
    let (code_and_type, message) = extract_provider_error(raw_json, raw_text);
    let code_lower = code_and_type.to_ascii_lowercase();
    let msg_lower = message.to_ascii_lowercase();

    if http_status == 402
        || is_out_of_credit_code(&code_lower)
        || is_out_of_credit_message(&msg_lower)
    {
        return "out_of_credit";
    }
    if http_status == 401 {
        return "invalid_key";
    }
    if http_status == 403 {
        if is_model_unavailable_code(&code_lower) || is_model_unavailable_message(&msg_lower) {
            return "model_unavailable";
        }
        return "invalid_key";
    }
    if http_status == 400 && (is_invalid_key_text(&code_lower) || is_invalid_key_text(&msg_lower)) {
        return "invalid_key";
    }
    if http_status == 429 || http_status == 529 || is_rate_limit_code(&code_lower) {
        return "rate_limited";
    }
    if http_status == 404
        || is_model_unavailable_code(&code_lower)
        || is_model_unavailable_message(&msg_lower)
    {
        return "model_unavailable";
    }
    if (http_status == 400 || http_status == 422) && is_tool_unsupported_message(&msg_lower) {
        return "tool_unsupported";
    }
    "network_error"
}

pub(crate) fn build_provider_probe_error(code: &str, billing_mode: &str) -> NormalizedModelError {
    let (kind, message, retryable) = match code {
        "invalid_key" => (
            "auth_failed",
            "The provider did not accept this API key.",
            false,
        ),
        "out_of_credit" => (
            "billing_disabled",
            "This API key has no credit left.",
            false,
        ),
        "rate_limited" => (
            "rate_limited",
            "The provider is rate-limiting requests for this API key.",
            true,
        ),
        "model_unavailable" => (
            "invalid_request",
            "This API key cannot use the selected model.",
            false,
        ),
        "tool_unsupported" => (
            "tool_probe_failed",
            "The model answered without calling tools.",
            false,
        ),
        _ => (
            "transient",
            "Could not reach the provider within 30 seconds.",
            true,
        ),
    };
    NormalizedModelError {
        kind: kind.to_owned(),
        code: code.to_owned(),
        message: message.to_owned(),
        retryable,
        billing_mode: Some(billing_mode.to_owned()),
        resets_at: None,
        http_status: None,
    }
}

fn redirect_rejected_error(http_status: u16) -> NormalizedModelError {
    NormalizedModelError {
        kind: "endpoint_redirect_rejected".to_owned(),
        code: "endpoint_redirect_rejected".to_owned(),
        message: "Custom endpoints must not return HTTP redirects.".to_owned(),
        retryable: false,
        billing_mode: Some("custom_https".to_owned()),
        resets_at: None,
        http_status: Some(http_status),
    }
}

fn build_auth_headers(
    protocol: &str,
    api_key: Option<&str>,
    include_json_content_type: bool,
) -> Result<HeaderMap, ProviderProbeFailure> {
    let mut headers = HeaderMap::new();
    if include_json_content_type {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    let trimmed = api_key.map_or("", str::trim);
    if protocol == "anthropic-messages" {
        headers.insert(
            "anthropic-version",
            HeaderValue::from_static(ANTHROPIC_API_VERSION),
        );
        if !trimmed.is_empty() {
            let val = HeaderValue::from_str(trimmed).map_err(|error| {
                ProviderProbeFailure::new(
                    "invalid_key",
                    build_provider_probe_error("invalid_key", "byok_api"),
                )
                .with_source(error)
            })?;
            headers.insert("x-api-key", val);
        }
    } else if !trimmed.is_empty() {
        let val = HeaderValue::from_str(&format!("Bearer {trimmed}")).map_err(|error| {
            ProviderProbeFailure::new(
                "invalid_key",
                build_provider_probe_error("invalid_key", "byok_api"),
            )
            .with_source(error)
        })?;
        headers.insert(AUTHORIZATION, val);
    }
    Ok(headers)
}

#[cfg(test)]
mod tests {
    use super::requests::parse_provider_balance;
    use super::*;

    #[test]
    fn classifier_accepts_provider_messages_in_any_language() {
        // The 64-byte search window after the keyword ends inside a three-byte character.
        for keyword in ["model", "tools"] {
            let text = format!("{keyword}{}", "\u{4e0d}".repeat(40));
            assert_eq!(
                classify_provider_probe_http_error(400, None, &text),
                "network_error"
            );
        }
    }

    #[test]
    fn probe_error_classifier_matches_canonical_codes() {
        assert_eq!(
            classify_provider_probe_http_error(
                400,
                Some(&json!({"error": {"message": "Your credit balance is too low"}})),
                ""
            ),
            "out_of_credit"
        );
        assert_eq!(
            classify_provider_probe_http_error(401, None, "unauthorized"),
            "invalid_key"
        );
        assert_eq!(
            classify_provider_probe_http_error(429, None, ""),
            "rate_limited"
        );
        assert_eq!(
            classify_provider_probe_http_error(
                404,
                Some(&json!({"error": {"code": "model_not_found"}})),
                ""
            ),
            "model_unavailable"
        );
        assert_eq!(
            classify_provider_probe_http_error(
                400,
                Some(&json!({"error": {"message": "This model does not support tools"}})),
                ""
            ),
            "tool_unsupported"
        );
    }

    #[test]
    fn balance_parsers_handle_openrouter_deepseek_and_kimi() {
        let or = parse_provider_balance(
            "openrouter",
            None,
            &json!({"data": {"total_credits": 25.0, "total_usage": 12.6}}),
        )
        .unwrap();
        assert_eq!(or, (12.4, "USD"));

        let ds = parse_provider_balance(
            "deepseek",
            None,
            &json!({"balance_infos": [{"currency": "CNY", "total_balance": "86.20"}]}),
        )
        .unwrap();
        assert_eq!(ds, (86.2, "CNY"));

        let km = parse_provider_balance(
            "kimi",
            Some("intl"),
            &json!({"data": {"available_balance": 7.5}}),
        )
        .unwrap();
        assert_eq!(km, (7.5, "USD"));
    }
}

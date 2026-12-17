//! Provider HTTP verification probes, custom endpoint discovery, and live balance queries
//! matching `contexts/model-access/src/{domain/provider-probe-errors,infrastructure/{probe-http,provider-probe,custom-discovery,balance-fetch}}.ts`.
//!
//! Uses `reqwest` + `rustls` (`aws-lc-rs`, `webpki-roots`, plus optional `NODE_EXTRA_CA_CERTS`
//! PEM certificates for local HTTPS test fixtures) with automatic redirects disabled.

use std::collections::HashSet;
use std::fs;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::redirect::Policy;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{VerifierBuilderError, WebPkiServerVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as TlsError, SignatureScheme};
use serde_json::{Value, json};
use sigo_protocol::model_access::v1::GetCredentialBalanceResponse;
use thiserror::Error;

use super::catalog::{format_credential_balance, get_model_provider, get_provider_endpoint};
use super::endpoint_guard::validate_custom_endpoint_url;
use super::readiness::NormalizedModelError;

pub const PROVIDER_PROBE_TIMEOUT: Duration = Duration::from_secs(30);
pub const CUSTOM_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);
pub const BALANCE_TIMEOUT: Duration = Duration::from_secs(10);

const PROBE_TOOL_NAME: &str = "sigo_probe_echo";
const ANTHROPIC_API_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone)]
pub struct ProviderProbeSuccess {
    pub model_id: String,
    pub region: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderProbeFailure {
    pub error_code: String,
    pub error: Box<NormalizedModelError>,
}

impl ProviderProbeFailure {
    pub fn new(error_code: impl Into<String>, error: NormalizedModelError) -> Self {
        Self {
            error_code: error_code.into(),
            error: Box::new(error),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CustomDiscoverySuccess {
    pub normalized_url: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CustomProbeSuccess {
    pub normalized_url: String,
}

fn parse_pem_certificates(pem: &str) -> Vec<CertificateDer<'static>> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut certs = Vec::new();
    let mut rest = pem;
    while let Some(start) = rest.find(BEGIN) {
        let after = &rest[start + BEGIN.len()..];
        let Some(end) = after.find(END) else {
            break;
        };
        let b64: String = after[..end]
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        if let Ok(der) = STANDARD.decode(b64.as_bytes()) {
            certs.push(CertificateDer::from(der));
        }
        rest = &after[end + END.len()..];
    }
    certs
}

#[derive(Debug)]
struct ExtraCaCertVerifier {
    inner: Arc<WebPkiServerVerifier>,
    pinned_certs: Vec<CertificateDer<'static>>,
}

impl ServerCertVerifier for ExtraCaCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        match self.inner.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        ) {
            Ok(verified) => Ok(verified),
            Err(err) => {
                // Match Node.js `NODE_EXTRA_CA_CERTS`: accept an exact byte-for-byte pinned
                // self-signed certificate explicitly supplied via `NODE_EXTRA_CA_CERTS` even when
                // OpenSSL marked `basicConstraints: CA:TRUE` (which webpki rejects as CaUsedAsEndEntity).
                if self
                    .pinned_certs
                    .iter()
                    .any(|pinned| pinned.as_ref() == end_entity.as_ref())
                {
                    Ok(ServerCertVerified::assertion())
                } else {
                    Err(err)
                }
            }
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

/// Failure while building the shared model-access HTTP client. Every later call returns it again.
#[derive(Debug, Error)]
pub(crate) enum HttpClientError {
    #[error("failed to configure model access TLS: {0}")]
    Tls(#[from] TlsError),
    #[error("failed to build the model access certificate verifier: {0}")]
    Verifier(#[from] VerifierBuilderError),
    #[error("failed to build the model access HTTP client: {0}")]
    Client(#[from] reqwest::Error),
}

/// Returns the shared client. A build failure is logged once and reported to every caller.
pub(crate) fn build_http_client() -> Result<reqwest::Client, &'static HttpClientError> {
    static CLIENT: OnceLock<Result<reqwest::Client, HttpClientError>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            create_http_client()
                .inspect_err(|err| tracing::error!(%err, "Model access HTTP client is unavailable"))
        })
        .as_ref()
        .cloned()
}

fn create_http_client() -> Result<reqwest::Client, HttpClientError> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let mut extra_certs = Vec::new();
    if let Ok(extra_ca_path) = std::env::var("NODE_EXTRA_CA_CERTS")
        && !extra_ca_path.trim().is_empty()
        && let Ok(pem) = fs::read_to_string(extra_ca_path.trim())
    {
        for cert in parse_pem_certificates(&pem) {
            let _ = root_store.add(cert.clone());
            extra_certs.push(cert);
        }
    }

    let tls_config = if extra_certs.is_empty() {
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth()
    } else {
        let inner = WebPkiServerVerifier::builder_with_provider(
            Arc::new(root_store),
            Arc::clone(&provider),
        )
        .build()?;
        let verifier = Arc::new(ExtraCaCertVerifier {
            inner,
            pinned_certs: extra_certs,
        });
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth()
    };

    Ok(reqwest::Client::builder()
        .redirect(Policy::none())
        .use_preconfigured_tls(tls_config)
        .build()?)
}

pub fn build_probe_endpoint_url(base_url: &str, protocol: &str) -> String {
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

pub fn build_custom_models_url(normalized_url: &str, protocol: &str) -> String {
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
    model_id: &str,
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
pub fn classify_provider_probe_http_error(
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

pub fn build_provider_probe_error(code: &str, billing_mode: &str) -> NormalizedModelError {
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
    let trimmed = api_key.map(str::trim).unwrap_or("");
    if protocol == "anthropic-messages" {
        headers.insert(
            "anthropic-version",
            HeaderValue::from_static(ANTHROPIC_API_VERSION),
        );
        if !trimmed.is_empty() {
            let val = HeaderValue::from_str(trimmed).map_err(|_| {
                ProviderProbeFailure::new(
                    "invalid_key",
                    build_provider_probe_error("invalid_key", "byok_api"),
                )
            })?;
            headers.insert("x-api-key", val);
        }
    } else if !trimmed.is_empty() {
        let val = HeaderValue::from_str(&format!("Bearer {trimmed}")).map_err(|_| {
            ProviderProbeFailure::new(
                "invalid_key",
                build_provider_probe_error("invalid_key", "byok_api"),
            )
        })?;
        headers.insert(AUTHORIZATION, val);
    }
    Ok(headers)
}

async fn probe_single_listed_endpoint(
    provider: &str,
    protocol: &str,
    base_url: &str,
    region: Option<&str>,
    api_key: &str,
    model_id: &str,
) -> Result<ProviderProbeSuccess, ProviderProbeFailure> {
    let client = build_http_client().map_err(|_| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        )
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
        .map_err(|_| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "byok_api"),
            )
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
        .map(|val| has_tool_call_response(val, protocol))
        .unwrap_or(ToolProbeVerdict::Malformed);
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
pub async fn probe_model_provider(
    provider: &str,
    api_key: &str,
    model_id_override: Option<&str>,
    base_url_override: Option<&str>,
) -> Result<ProviderProbeSuccess, ProviderProbeFailure> {
    let Some(def) = get_model_provider(provider) else {
        return Err(ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "byok_api"),
        ));
    };
    let model_id = model_id_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(def.recommended_model);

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
            model_id,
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

fn extract_model_ids(payload: &Value) -> Vec<String> {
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
            .map(str::trim)
            .unwrap_or("");
        if id.is_empty() || id.len() > 200 || !seen.insert(id.to_owned()) {
            continue;
        }
        out.push(id.to_owned());
    }
    out
}

/// Discovers live `/models` from an SSRF-validated custom OpenAI- or Anthropic-compatible HTTPS endpoint.
pub async fn discover_custom_endpoint_models(
    base_url: &str,
    protocol: &str,
    api_key: Option<&str>,
    allow_loopback_for_tests: bool,
) -> Result<CustomDiscoverySuccess, ProviderProbeFailure> {
    let normalized_url = validate_custom_endpoint_url(base_url, allow_loopback_for_tests)
        .await
        .map_err(|error| ProviderProbeFailure::new("network_error", error))?;

    let client = build_http_client().map_err(|_| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "custom_https"),
        )
    })?;
    let url = build_custom_models_url(&normalized_url, protocol);
    let headers = build_auth_headers(protocol, api_key, false)?;

    let response = client
        .get(&url)
        .timeout(CUSTOM_DISCOVERY_TIMEOUT)
        .headers(headers)
        .send()
        .await
        .map_err(|_| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "custom_https"),
            )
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
pub async fn probe_custom_endpoint(
    base_url: &str,
    protocol: &str,
    api_key: Option<&str>,
    model_id: &str,
    allow_loopback_for_tests: bool,
) -> Result<CustomProbeSuccess, ProviderProbeFailure> {
    let normalized_url = validate_custom_endpoint_url(base_url, allow_loopback_for_tests)
        .await
        .map_err(|error| ProviderProbeFailure::new("network_error", error))?;

    let client = build_http_client().map_err(|_| {
        ProviderProbeFailure::new(
            "network_error",
            build_provider_probe_error("network_error", "custom_https"),
        )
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
        .map_err(|_| {
            ProviderProbeFailure::new(
                "network_error",
                build_provider_probe_error("network_error", "custom_https"),
            )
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
        .map(|val| has_tool_call_response(val, protocol))
        .unwrap_or(ToolProbeVerdict::Malformed);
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

fn parse_provider_balance(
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

fn balance_status(
    credential_id: &str,
    provider: &str,
    status: &str,
) -> GetCredentialBalanceResponse {
    GetCredentialBalanceResponse {
        credential_id: credential_id.to_owned(),
        provider: provider.to_owned(),
        status: status.to_owned(),
        has_amount: false,
        amount: 0.0,
        currency: String::new(),
        formatted: String::new(),
    }
}

/// Fetches live on-demand balance for OpenRouter, DeepSeek, or Kimi (never persisted).
pub async fn fetch_credential_balance(
    credential_id: &str,
    provider: &str,
    api_key: &str,
    region: Option<&str>,
    base_url_override: Option<&str>,
) -> GetCredentialBalanceResponse {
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

    GetCredentialBalanceResponse {
        credential_id: credential_id.to_owned(),
        provider: provider.to_owned(),
        status: "available".to_owned(),
        has_amount: true,
        amount,
        currency: currency.to_owned(),
        formatted: format_credential_balance(amount, currency),
    }
}

#[cfg(test)]
mod tests {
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

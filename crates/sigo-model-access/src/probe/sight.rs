//! Asks a custom endpoint once whether its model sees images (ADR-0124).

use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sigo_types::id::ModelId;

use super::{
    build_auth_headers, build_http_client, build_probe_endpoint_url,
    classify_provider_probe_http_error, validate_custom_endpoint_url,
};

/// Together with the check of the key it stays under the 45 seconds that a client waits.
const TIMEOUT: Duration = Duration::from_secs(10);
/// Its left half is blue and its right half is yellow.
const PICTURE: &[u8] = include_bytes!("two-colors.png");
const QUESTION: &str = "Which two colors does this picture have? Answer with their two names only. \
                        If you cannot see a picture, answer: none.";
/// Room for a model that thinks before it answers.
const MAX_TOKENS: u32 = 1024;

/// `None`: the endpoint gave no answer that says it. An endpoint can take a picture and drop it, so
/// only a model that names what is in the picture sees.
pub(crate) async fn probe_custom_sight(
    base_url: &str,
    protocol: &str,
    api_key: Option<&str>,
    model_id: &ModelId,
    allow_loopback_for_tests: bool,
) -> Option<bool> {
    let url = validate_custom_endpoint_url(base_url, allow_loopback_for_tests)
        .await
        .ok()?;
    let response = build_http_client()
        .ok()?
        .post(build_probe_endpoint_url(&url, protocol))
        .timeout(TIMEOUT)
        .headers(build_auth_headers(protocol, api_key, true).ok()?)
        .json(&question(protocol, model_id))
        .send()
        .await
        .ok()?;
    let status = response.status().as_u16();
    let text = response.text().await.ok()?;
    let body: Option<Value> = serde_json::from_str(&text).ok();
    if (200..300).contains(&status) {
        return names_both_colors(&answer(protocol, &body?));
    }
    let refused = matches!(status, 400 | 404 | 415 | 422)
        && !matches!(
            classify_provider_probe_http_error(status, body.as_ref(), &text),
            "invalid_key" | "out_of_credit" | "rate_limited"
        );
    refused.then_some(false)
}

fn question(protocol: &str, model_id: &ModelId) -> Value {
    let data = STANDARD.encode(PICTURE);
    let picture = if protocol == "anthropic-messages" {
        json!({
            "type": "image",
            "source": { "type": "base64", "media_type": "image/png", "data": data }
        })
    } else {
        json!({
            "type": "image_url",
            "image_url": { "url": format!("data:image/png;base64,{data}") }
        })
    };
    json!({
        "model": model_id,
        "max_tokens": MAX_TOKENS,
        "messages": [{
            "role": "user",
            "content": [{ "type": "text", "text": QUESTION }, picture]
        }]
    })
}

/// The words of an answer, whether they come as one text or in parts.
fn answer(protocol: &str, body: &Value) -> String {
    let content = if protocol == "anthropic-messages" {
        body.get("content")
    } else {
        body.pointer("/choices/0/message/content")
    };
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect(),
        _ => String::new(),
    }
}

fn names_both_colors(answer: &str) -> Option<bool> {
    let answer = answer.trim().to_ascii_lowercase();
    (!answer.is_empty()).then(|| answer.contains("blue") && answer.contains("yellow"))
}

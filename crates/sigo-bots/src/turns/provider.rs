//! Brain model providers for `sigo-bots`:
//! - Coding-plan CLI subprocess runner (`claude-agent-sdk`, `codex-app-server`, `antigravity-acp`)
//!   delegated to `turns::adapters` with turn supervision and ephemeral loopback JSON-RPC 2.0 MCP
//!   tool bridge.
//! - Direct HTTP SSE / JSON streaming for BYOK API keys and custom HTTPS endpoints (OpenAI-compatible
//!   and Anthropic Messages) with redirects disabled.
use sigo_types::id::{BotId, CliSessionId, CredentialId, ModelId, ToolCallId};

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_types::secret::SecretString;
use tokio::sync::{mpsc, watch};

use super::adapters::mcp_bridge::McpToolExecutor;
use super::adapters::{invoke_coding_plan_cli, is_quota_text};
use super::http_tools::{HttpApi, message_text};

/// Normalized transcript message passed to a model provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrainMessage {
    pub role: String,
    pub text: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<ToolCallId>,
}

/// Tool schema advertised to providers and the ephemeral MCP bridge.
#[derive(Debug, Clone)]
pub(crate) struct BrainToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Incremental event emitted while a model invocation is streaming.
#[derive(Debug, Clone)]
pub(crate) enum ProviderStreamEvent {
    Thinking,
    TextDelta(String),
    ToolStarted { name: String },
    ToolFinished,
}

/// Tool invocation requested by the model.
#[derive(Debug, Clone)]
pub(crate) struct ModelToolCall {
    pub id: ToolCallId,
    pub name: String,
    pub arguments: Value,
}

/// Structured failure report from a model invocation.
#[derive(Debug, Clone)]
pub(crate) struct ProviderFailure {
    pub failure_code: String,
    pub summary: String,
    pub agent_name: Option<String>,
    pub agent_label: Option<String>,
    pub output_tail: Vec<String>,
    pub is_quota_exhausted: bool,
    pub resets_at: Option<i64>,
}

/// Terminal outcome of one model step.
#[derive(Debug, Clone)]
pub(crate) enum ProviderStepOutcome {
    Completed {
        text: String,
        tool_calls: Vec<ModelToolCall>,
        cli_session_id: Option<CliSessionId>,
    },
    Aborted {
        partial_text: String,
    },
    Failed(ProviderFailure),
}

/// Resolved target for running a model step.
#[derive(Debug, Clone)]
pub enum ResolvedBrainTarget {
    SubscriptionCli {
        adapter: String,
        cli_kind: String,
        executable_path: String,
        model_id: ModelId,
        effort: Option<String>,
    },
    HttpApi {
        credential_id: CredentialId,
        provider: String,
        protocol: String,
        base_url: String,
        api_key: SecretString,
        model_id: ModelId,
    },
}

/// Request for a single model generation step.
#[derive(Clone)]
pub(crate) struct ProviderInvokeRequest {
    pub bot_id: BotId,
    pub target: ResolvedBrainTarget,
    pub system_prompt: String,
    pub messages: Vec<BrainMessage>,
    pub tools: Vec<BrainToolSpec>,
    pub cli_session_id: Option<CliSessionId>,
    pub mode_delta: bool,
    pub mcp_executor: Option<Arc<dyn McpToolExecutor>>,
}

/// Runs one model generation step (Coding plan CLI subprocess or direct HTTP API), streaming
/// incremental events to `event_tx` and honoring cooperative cancellation via `cancel_rx`.
pub(crate) async fn invoke_brain_provider(
    req: ProviderInvokeRequest,
    event_tx: mpsc::Sender<ProviderStreamEvent>,
    cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    match req.target.clone() {
        ResolvedBrainTarget::SubscriptionCli {
            adapter,
            executable_path,
            model_id,
            effort,
            ..
        } => {
            invoke_coding_plan_cli(
                &req,
                &adapter,
                &executable_path,
                &model_id,
                effort.as_deref(),
                event_tx,
                cancel_rx,
            )
            .await
        }
        ResolvedBrainTarget::HttpApi {
            provider,
            protocol,
            base_url,
            api_key,
            model_id,
            ..
        } => {
            invoke_http_provider(
                &req,
                &provider,
                &protocol,
                &base_url,
                api_key.expose_secret(),
                &model_id,
                event_tx,
                cancel_rx,
            )
            .await
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn invoke_http_provider(
    req: &ProviderInvokeRequest,
    provider: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    model_id: &ModelId,
    event_tx: mpsc::Sender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let trimmed_base = base_url.trim_end_matches('/');
    let is_anthropic = protocol == "anthropic-messages" || provider == "anthropic";

    let client = match sigo_model_access::ModelAccessServiceState::http_client() {
        Ok(client) => client,
        Err(err) => {
            return ProviderStepOutcome::Failed(ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: format!("Model request failed: {err}"),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            });
        }
    };

    let api = if is_anthropic {
        HttpApi::AnthropicMessages
    } else {
        HttpApi::OpenAiCompletions
    };
    let mut messages: Vec<Value> = req
        .messages
        .iter()
        .map(|m| {
            let role = if m.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            serde_json::json!({ "role": role, "content": message_text(m) })
        })
        .collect();
    let (url, mut body) = if is_anthropic {
        let endpoint = if trimmed_base.ends_with("/v1") {
            format!("{trimmed_base}/messages")
        } else {
            format!("{trimmed_base}/v1/messages")
        };
        let body = serde_json::json!({
            "model": model_id,
            "max_tokens": 4096,
            "system": req.system_prompt,
            "messages": messages,
        });
        (endpoint, body)
    } else {
        let endpoint = if trimmed_base.ends_with("/chat/completions") {
            trimmed_base.to_owned()
        } else {
            format!("{trimmed_base}/chat/completions")
        };
        if !req.system_prompt.is_empty() {
            messages.insert(
                0,
                serde_json::json!({ "role": "system", "content": req.system_prompt }),
            );
        }
        let body = serde_json::json!({
            "model": model_id,
            "messages": messages,
        });
        (endpoint, body)
    };
    let mut with_tools = !req.tools.is_empty();
    if with_tools && let Some(fields) = body.as_object_mut() {
        fields.insert("tools".to_owned(), api.declare(&req.tools));
    }

    // The first refusal of a request with tools. It is the error to report when the request fails
    // without them too.
    let mut refused = None;
    let (status, content_type, body_text) = loop {
        let mut request = client
            .post(&url)
            .timeout(Duration::from_secs(120))
            .json(&body);
        if is_anthropic {
            request = request.header("anthropic-version", "2023-06-01");
        }
        if !api_key.is_empty() {
            request = if is_anthropic {
                request.header("x-api-key", api_key)
            } else {
                request.bearer_auth(api_key)
            };
        }
        let response = tokio::select! {
            _ = cancel_rx.wait_for(|&v| v) => {
                return ProviderStepOutcome::Aborted { partial_text: String::new() };
            }
            res = request.send() => match res {
                Ok(r) => r,
                Err(err) => {
                    if let Some(first) = refused {
                        break first;
                    }
                    return ProviderStepOutcome::Failed(ProviderFailure {
                        failure_code: "model_error".to_owned(),
                        summary: format!("Model request to {url} failed: {err}"),
                        agent_name: Some(provider.to_owned()),
                        agent_label: None,
                        output_tail: Vec::new(),
                        is_quota_exhausted: false,
                        resets_at: None,
                    });
                }
            }
        };

        let status = response.status();
        if status.is_redirection() {
            if let Some(first) = refused {
                break first;
            }
            return ProviderStepOutcome::Failed(ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: format!("HTTP redirect ({status}) rejected for model endpoint."),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            });
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let body_text = response.text().await.unwrap_or_default();
        // Endpoints say in many ways that their model takes no tools. Such a model can still talk with
        // the owner.
        if with_tools && matches!(status.as_u16(), 400 | 404 | 422) {
            with_tools = false;
            if let Some(fields) = body.as_object_mut() {
                fields.remove("tools");
            }
            refused = Some((status, content_type, body_text));
            continue;
        }
        if let Some(first) = refused {
            if !status.is_success() {
                break first;
            }
            let reason: String = first.2.chars().take(300).collect();
            tracing::warn!(status = %first.0, reason, "The model answered only without tools");
        }
        break (status, content_type, body_text);
    };
    if !status.is_success() {
        let lower_body = body_text.to_ascii_lowercase();
        let is_out_of_credit = status.as_u16() == 402
            || lower_body.contains("credit balance is too low")
            || lower_body.contains("insufficient_quota")
            || lower_body.contains("out of credit")
            || lower_body.contains("billing");
        let is_invalid_key = status.as_u16() == 401
            || (status.as_u16() == 403 && !is_out_of_credit)
            || lower_body.contains("invalid_api_key")
            || lower_body.contains("invalid x-api-key")
            || lower_body.contains("authentication_error");
        let quota = !is_out_of_credit && (status.as_u16() == 429 || is_quota_text(&body_text));
        let failure_code = if is_invalid_key {
            "invalid_key"
        } else if is_out_of_credit {
            "out_of_credit"
        } else if quota {
            "limit_reached"
        } else {
            "model_error"
        };
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: failure_code.to_owned(),
            summary: format!(
                "Provider returned HTTP {}: {}",
                status.as_u16(),
                body_text.chars().take(300).collect::<String>()
            ),
            agent_name: Some(provider.to_owned()),
            agent_label: None,
            output_tail: Vec::new(),
            is_quota_exhausted: quota,
            resets_at: None,
        });
    }

    let (text, tool_calls) = if content_type.contains("text/event-stream")
        || body_text.trim_start().starts_with("event:")
        || body_text.trim_start().starts_with("data:")
    {
        (
            extract_sse_reply_text(&body_text, is_anthropic),
            api.calls_in_events(&body_text),
        )
    } else {
        let Ok(parsed) = serde_json::from_str::<Value>(&body_text) else {
            return ProviderStepOutcome::Failed(ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: "Provider returned invalid JSON.".to_owned(),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            });
        };

        let text = if is_anthropic {
            parsed
                .get("content")
                .and_then(Value::as_array)
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("")
                })
                .unwrap_or_default()
        } else {
            parsed
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|c| c.first())
                .and_then(|c| c.get("message"))
                .and_then(|m| m.get("content"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        (text, api.calls_in(&parsed))
    };

    if !text.is_empty() {
        let _ = event_tx
            .send(ProviderStreamEvent::TextDelta(text.clone()))
            .await;
    }

    ProviderStepOutcome::Completed {
        text,
        tool_calls,
        cli_session_id: None,
    }
}

fn extract_sse_reply_text(body: &str, is_anthropic: bool) -> String {
    let mut out = String::new();
    for line in body.lines() {
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(payload) else {
            continue;
        };
        if is_anthropic {
            if parsed.get("type").and_then(Value::as_str) == Some("content_block_delta")
                && let Some(delta) = parsed.get("delta")
                && delta.get("type").and_then(Value::as_str) == Some("text_delta")
                && let Some(text) = delta.get("text").and_then(Value::as_str)
            {
                out.push_str(text);
            }
        } else if let Some(text) = parsed
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|c| c.first())
            .and_then(|c| c.get("delta"))
            .and_then(|d| d.get("content"))
            .and_then(Value::as_str)
        {
            out.push_str(text);
        }
    }
    out
}

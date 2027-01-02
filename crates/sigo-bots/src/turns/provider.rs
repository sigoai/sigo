//! Brain model providers for `sigo-bots`:
//! - Coding-plan CLI subprocess runner (`claude-agent-sdk`, `codex-app-server`, `antigravity-acp`)
//!   delegated to `turns::adapters` with turn supervision and ephemeral loopback JSON-RPC 2.0 MCP
//!   tool bridge.
//! - Direct HTTP SSE / JSON streaming for BYOK API keys and custom HTTPS endpoints (OpenAI-compatible
//!   and Anthropic Messages) with redirects disabled.
use sigo_types::id::{BotId, CliSessionId, ConversationItemId, CredentialId, ModelId, ToolCallId};

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use sigo_types::secret::SecretString;
use tokio::sync::{mpsc, watch};

use crate::attachments::{Attachment, Attachments, ModelPicture, Sight, SkippedAttachment};
use crate::cli_sessions::SessionsOfTurn;

use super::adapters::codex_server::CodexServers;
use super::adapters::mcp_bridge::McpToolExecutor;
use super::adapters::{invoke_coding_plan_cli, is_quota_text};
use super::http_tools::{HttpApi, StreamedCalls, message_text};
use super::joining::Joining;
use super::state_machine::CONTEXT_FULL;

/// Normalized transcript message passed to a model provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BrainMessage {
    pub role: String,
    pub text: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<ToolCallId>,
    /// What came with the message, in its order.
    pub attachments: Vec<Attachment>,
    pub skipped_attachments: Vec<SkippedAttachment>,
    /// It was said in an Outside conversation, where nothing is the owner's.
    pub outside: bool,
    /// Decided for all messages of a request at once, by `request_images::choose`.
    pub sight: Sight,
}

impl BrainMessage {
    pub(crate) fn new(role: &str, text: String) -> Self {
        Self {
            role: role.to_owned(),
            text,
            tool_name: None,
            tool_call_id: None,
            attachments: Vec::new(),
            skipped_attachments: Vec::new(),
            outside: false,
            sight: Sight::Blind,
        }
    }

    /// The text that the model reads: the words, and after them what Sigo says of each Attachment.
    pub(crate) fn announced_text(&self) -> String {
        crate::attachments::announce(
            &self.text,
            &self.attachments,
            &self.skipped_attachments,
            &self.sight,
            self.outside,
        )
    }
}

/// A message as the model of one request gets it: the text, and after it the pictures in order.
pub(crate) struct ShownMessage {
    pub text: String,
    pub pictures: Vec<ModelPicture>,
}

/// Tool schema advertised to providers and the ephemeral MCP bridge.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct BrainToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Incremental event emitted while a model invocation is streaming.
#[derive(Debug, Clone)]
pub(crate) enum ProviderStreamEvent {
    Thinking,
    /// The model cannot be reached, and its CLI goes on trying. Any other sign of the model ends it.
    Unreachable,
    TextDelta(String),
    ToolStarted,
    ToolFinished,
    /// The model took these messages of the owner into the turn.
    Seen(Vec<ConversationItemId>),
}

/// Tool invocation requested by the model.
#[derive(Debug, Clone)]
pub(crate) struct ModelToolCall {
    pub id: ToolCallId,
    pub name: String,
    pub arguments: Value,
}

/// Why a model gave no answer. Cards keep its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FailureCode {
    ModelError,
    /// The Bot has no model that can be asked.
    ModelAccess,
    LimitReached,
    AuthFailed,
    InvalidKey,
    OutOfCredit,
    ProcessExit,
    IdleTimeout,
    FirstEventTimeout,
    /// The model used a tool that it was not given.
    UnexpectedTool,
    /// The process that a session had from an earlier turn is gone, and nothing of this turn was done. The
    /// caller gives the turn to a new session, so no person reads this.
    SessionLost,
    /// The context has no room for the message.
    ContextFull,
    RoutineConnection,
}

impl FailureCode {
    const ALL: [Self; 13] = [
        Self::ModelError,
        Self::ModelAccess,
        Self::LimitReached,
        Self::AuthFailed,
        Self::InvalidKey,
        Self::OutOfCredit,
        Self::ProcessExit,
        Self::IdleTimeout,
        Self::FirstEventTimeout,
        Self::UnexpectedTool,
        Self::SessionLost,
        Self::ContextFull,
        Self::RoutineConnection,
    ];

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::ModelError => "model_error",
            Self::ModelAccess => "model_access",
            Self::LimitReached => "limit_reached",
            Self::AuthFailed => "auth_failed",
            Self::InvalidKey => "invalid_key",
            Self::OutOfCredit => "out_of_credit",
            Self::ProcessExit => "process_exit",
            Self::IdleTimeout => "idle_timeout",
            Self::FirstEventTimeout => "first_event_timeout",
            Self::UnexpectedTool => "unexpected_tool",
            Self::SessionLost => "session_lost",
            Self::ContextFull => CONTEXT_FULL,
            Self::RoutineConnection => "routine_connection",
        }
    }

    pub(crate) fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|code| code.as_str() == name)
    }

    /// Whether no message can be answered until the limit ends or the owner does something about the plan
    /// or the key.
    pub(crate) const fn is_about_access(self) -> bool {
        matches!(
            self,
            Self::ModelAccess
                | Self::LimitReached
                | Self::AuthFailed
                | Self::InvalidKey
                | Self::OutOfCredit
        )
    }
}

/// Structured failure report from a model invocation.
#[derive(Debug, Clone)]
pub(crate) struct ProviderFailure {
    pub failure_code: FailureCode,
    pub summary: String,
    pub agent_name: Option<String>,
    pub agent_label: Option<String>,
    pub output_tail: Vec<String>,
    pub is_quota_exhausted: bool,
    /// The quota is the one of the model, and the plan goes on with others.
    pub limit_is_of_model: bool,
    pub resets_at: Option<i64>,
    /// The model that failed. The Bot can have another one by now. `None` when none was asked.
    pub target: Option<Box<ResolvedBrainTarget>>,
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct PromptUsage {
    pub input: Option<usize>,
    pub window: Option<usize>,
    /// `input` is the sum over the requests of a run, not the last one.
    pub sums_requests: bool,
}

impl PromptUsage {
    pub(crate) fn observe(&mut self, event: &Value) {
        let usage = event
            .get("usage")
            .or_else(|| event.pointer("/message/usage"))
            .unwrap_or(event);
        let count = |value: &Value| {
            value
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .filter(|n| *n > 0)
        };
        self.window = count(&usage["model_context_window"])
            .or_else(|| count(&usage["context_window"]))
            .or_else(|| count(&event["model_context_window"]))
            .or_else(|| count(&event["context_window"]))
            .or_else(|| {
                event["modelUsage"]
                    .as_object()?
                    .values()
                    .next()
                    .and_then(|m| count(&m["contextWindow"]))
            })
            .or(self.window);
        if let Some(input) =
            count(&usage["prompt_tokens"]).or_else(|| count(&usage["input_tokens"]))
        {
            self.input = Some(
                input
                    .saturating_add(count(&usage["cache_read_input_tokens"]).unwrap_or_default())
                    .saturating_add(
                        count(&usage["cache_creation_input_tokens"]).unwrap_or_default(),
                    ),
            );
        }
    }
}

/// Terminal outcome of one model step.
#[derive(Debug, Clone)]
pub(crate) enum ProviderStepOutcome {
    Completed {
        usage: PromptUsage,
        text: String,
        tool_calls: Vec<ModelToolCall>,
        cli_session_id: Option<CliSessionId>,
    },
    Aborted {
        partial_text: String,
        /// The session that holds the turn up to where it was stopped.
        cli_session_id: Option<CliSessionId>,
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
        sees_images: bool,
    },
    HttpApi {
        credential_id: CredentialId,
        provider: String,
        protocol: String,
        base_url: String,
        api_key: SecretString,
        model_id: ModelId,
        sees_images: bool,
    },
}

impl ResolvedBrainTarget {
    /// As `sigo-model-access` answered it for this turn (ADR-0124).
    pub(crate) const fn sees_images(&self) -> bool {
        match self {
            Self::HttpApi { sees_images, .. } | Self::SubscriptionCli { sees_images, .. } => {
                *sees_images
            }
        }
    }

    /// Whether a limit or a refusal that one of them met holds for the other.
    pub(super) fn is_same_model(&self, other: &Self) -> bool {
        match (self, other) {
            (
                Self::SubscriptionCli {
                    cli_kind, model_id, ..
                },
                Self::SubscriptionCli {
                    cli_kind: other_cli,
                    model_id: other_model,
                    ..
                },
            ) => (cli_kind, model_id) == (other_cli, other_model),
            (
                Self::HttpApi {
                    credential_id,
                    model_id,
                    ..
                },
                Self::HttpApi {
                    credential_id: other_credential,
                    model_id: other_model,
                    ..
                },
            ) => (credential_id, model_id) == (other_credential, other_model),
            _ => false,
        }
    }

    /// ADR-0105. No adapter has a verified minimum version yet, so none establishes isolation.
    pub(super) fn isolated_for_outside(&self) -> bool {
        match self {
            Self::HttpApi { .. } => true,
            Self::SubscriptionCli { .. } => false,
        }
    }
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
    /// `None` when nothing may join the turn.
    pub joining: Option<Arc<dyn Joining>>,
    pub attachments: Arc<Attachments>,
    pub state_dir: PathBuf,
    /// `None` when the CLI must keep no session.
    pub sessions: Option<SessionsOfTurn>,
    pub codex: Arc<CodexServers>,
}

impl ProviderInvokeRequest {
    /// A picture that cannot be loaded is announced as one that is not in the request, and the turn
    /// goes on.
    pub(crate) async fn shown(&self, message: &BrainMessage) -> ShownMessage {
        let mut pictures = Vec::new();
        let mut sight = Sight::Blind;
        if let Sight::Sees(chosen) = &message.sight {
            let mut seen = Vec::new();
            for one in &message.attachments {
                if !chosen.contains(&one.id) {
                    continue;
                }
                match self.attachments.load_for_model(&self.bot_id, one).await {
                    Ok(Some(picture)) => {
                        pictures.push(picture);
                        seen.push(one.id.clone());
                    }
                    Ok(None) => {}
                    Err(error) => {
                        tracing::warn!(%error, id = %one.id, "A model does not get a picture");
                    }
                }
            }
            sight = Sight::Sees(seen);
        }
        let text = crate::attachments::announce(
            &message.text,
            &message.attachments,
            &message.skipped_attachments,
            &sight,
            message.outside,
        );
        ShownMessage { text, pictures }
    }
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
            Box::pin(invoke_coding_plan_cli(
                &req,
                &adapter,
                &executable_path,
                &model_id,
                effort.as_deref(),
                event_tx,
                cancel_rx,
            ))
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
                failure_code: FailureCode::ModelError,
                summary: format!("Model request failed: {err}"),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                limit_is_of_model: false,
                resets_at: None,
                target: None,
            });
        }
    };

    let api = if is_anthropic {
        HttpApi::AnthropicMessages
    } else {
        HttpApi::OpenAiCompletions
    };
    let mut messages: Vec<Value> = Vec::with_capacity(req.messages.len());
    for message in &req.messages {
        let role = if message.role == "assistant" {
            "assistant"
        } else {
            "user"
        };
        let shown = tokio::select! {
            _ = cancel_rx.wait_for(|&v| v) => {
                return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None };
            }
            shown = req.shown(message) => shown,
        };
        let content = api.content(message_text(message, shown.text), &shown.pictures);
        messages.push(serde_json::json!({ "role": role, "content": content }));
    }
    let (url, mut body) = if is_anthropic {
        let endpoint = if trimmed_base.ends_with("/v1") {
            format!("{trimmed_base}/messages")
        } else {
            format!("{trimmed_base}/v1/messages")
        };
        let body = serde_json::json!({
            "model": model_id,
            "stream": true,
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
            "stream": true,
            "stream_options": {"include_usage":true},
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
    let mut refused: Option<(reqwest::StatusCode, String)> = None;
    let mut retry_after: Option<i64> = None;
    let (status, body_text) = loop {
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
                return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None };
            }
            res = request.send() => match res {
                Ok(r) => r,
                Err(err) => {
                    if let Some(first) = refused {
                        break first;
                    }
                    return ProviderStepOutcome::Failed(ProviderFailure {
                        failure_code: FailureCode::ModelError,
                        summary: format!("Model request to {url} failed: {err}"),
                        agent_name: Some(provider.to_owned()),
                        agent_label: None,
                        output_tail: Vec::new(),
                        is_quota_exhausted: false,
                        limit_is_of_model: false,
                        resets_at: None,
                        target: None,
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
                failure_code: FailureCode::ModelError,
                summary: format!("HTTP redirect ({status}) rejected for model endpoint."),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                limit_is_of_model: false,
                resets_at: None,
                target: None,
            });
        }
        if status.is_success() {
            if let Some((first, message)) = refused {
                let reason: String = message.chars().take(300).collect();
                tracing::warn!(status = %first, reason, "The model answered only without tools");
            }
            return read_answer(response, api, provider, event_tx, cancel_rx).await;
        }
        retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()?.trim().parse::<i64>().ok())
            .filter(|seconds| *seconds > 0);
        let body_text = tokio::select! {
            _ = cancel_rx.wait_for(|&v| v) => {
                return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None };
            }
            body = response.text() => body.unwrap_or_default(),
        };
        // Endpoints say in many ways that their model takes no tools. Such a model can still talk with
        // the owner.
        if with_tools && matches!(status.as_u16(), 400 | 404 | 422) {
            with_tools = false;
            if let Some(fields) = body.as_object_mut() {
                fields.remove("tools");
            }
            refused = Some((status, body_text));
            continue;
        }
        break refused.unwrap_or((status, body_text));
    };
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
        FailureCode::InvalidKey
    } else if is_out_of_credit {
        FailureCode::OutOfCredit
    } else if quota {
        FailureCode::LimitReached
    } else {
        FailureCode::ModelError
    };
    ProviderStepOutcome::Failed(ProviderFailure {
        failure_code,
        summary: format!(
            "Provider returned HTTP {}: {}",
            status.as_u16(),
            body_text.chars().take(300).collect::<String>()
        ),
        agent_name: Some(provider.to_owned()),
        agent_label: None,
        output_tail: Vec::new(),
        is_quota_exhausted: quota,
        limit_is_of_model: false,
        resets_at: retry_after.filter(|_| quota).map(|seconds| {
            sigo_types::time::Clock::now(&sigo_types::time::SystemClock)
                .0
                .saturating_add(seconds.saturating_mul(1000))
        }),
        target: None,
    })
}

const MAX_EVENT_BYTES: usize = 4 * 1024 * 1024;

fn model_error(provider: &str, summary: &str) -> ProviderStepOutcome {
    ProviderStepOutcome::Failed(ProviderFailure {
        failure_code: FailureCode::ModelError,
        summary: summary.to_owned(),
        agent_name: Some(provider.to_owned()),
        agent_label: None,
        output_tail: Vec::new(),
        is_quota_exhausted: false,
        limit_is_of_model: false,
        resets_at: None,
        target: None,
    })
}

async fn read_answer(
    mut response: reqwest::Response,
    api: HttpApi,
    provider: &str,
    event_tx: mpsc::Sender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let mut streaming = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("text/event-stream"));
    let mut pending = Vec::new();
    let mut text = String::new();
    let mut calls = StreamedCalls::default();
    let mut usage = PromptUsage::default();
    let mut complete = false;
    loop {
        let chunk = tokio::select! {
            _ = cancel_rx.wait_for(|&v| v) => {
                return ProviderStepOutcome::Aborted { partial_text: text, cli_session_id: None };
            }
            chunk = response.chunk() => chunk,
        };
        let chunk = match chunk {
            Ok(Some(chunk)) => chunk,
            Ok(None) if complete => return finished(text, calls.finish(), usage),
            Ok(None) if !streaming => break,
            Ok(None) | Err(_) => return model_error(provider, "The model response ended early."),
        };
        pending.extend_from_slice(&chunk);
        // Some compatible endpoints omit the SSE content type.
        if !streaming {
            let start = pending.trim_ascii_start();
            streaming = start.starts_with(b"event:") || start.starts_with(b"data:");
            if !streaming {
                continue;
            }
        }
        let mut lines = pending.split_inclusive(|byte| *byte == b'\n');
        let mut consumed = 0;
        for line in &mut lines {
            if line.len() > MAX_EVENT_BYTES {
                return model_error(provider, "The model sent an oversized stream event.");
            }
            if !line.ends_with(b"\n") {
                break;
            }
            consumed += line.len();
            let Some(data) = line.strip_prefix(b"data:") else {
                continue;
            };
            if data.trim_ascii() == b"[DONE]" {
                return finished(text, calls.finish(), usage);
            }
            let Ok(event) = serde_json::from_slice::<Value>(data) else {
                return model_error(provider, "The model sent an invalid stream event.");
            };
            if event.get("error").is_some()
                || event.get("type").and_then(Value::as_str) == Some("error")
            {
                return model_error(provider, "The model reported an error during its reply.");
            }
            usage.observe(&event);
            calls.record(api, &event);
            if let Some(delta) = text_delta(api, &event) {
                text.push_str(delta);
                let _ = event_tx
                    .send(ProviderStreamEvent::TextDelta(delta.to_owned()))
                    .await;
            }
            if event.get("type").and_then(Value::as_str) == Some("message_stop") {
                return finished(text, calls.finish(), usage);
            }
            complete |= event
                .pointer("/choices/0/finish_reason")
                .is_some_and(Value::is_string);
        }
        pending.drain(..consumed);
    }

    let Ok(parsed) = serde_json::from_slice::<Value>(&pending) else {
        return model_error(provider, "Provider returned invalid JSON.");
    };
    let text = if api == HttpApi::AnthropicMessages {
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
    if !text.is_empty() {
        let _ = event_tx
            .send(ProviderStreamEvent::TextDelta(text.clone()))
            .await;
    }

    usage.observe(&parsed);
    finished(text, api.calls_in(&parsed), usage)
}

fn finished(
    text: String,
    tool_calls: Vec<ModelToolCall>,
    usage: PromptUsage,
) -> ProviderStepOutcome {
    ProviderStepOutcome::Completed {
        usage,
        text,
        tool_calls,
        cli_session_id: None,
    }
}

fn text_delta(api: HttpApi, event: &Value) -> Option<&str> {
    match api {
        HttpApi::AnthropicMessages
            if event.get("type")?.as_str()? == "content_block_delta"
                && event.pointer("/delta/type")?.as_str()? == "text_delta" =>
        {
            event.pointer("/delta/text")?.as_str()
        }
        HttpApi::AnthropicMessages => None,
        HttpApi::OpenAiCompletions => event.pointer("/choices/0/delta/content")?.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use crate::turns::adapters::cli_sees_images;

    #[test]
    fn a_coding_plan_sees_images_from_the_version_that_was_probed() {
        for (adapter, cli_version, sees) in [
            ("claude-agent-sdk", Some([2, 1, 358]), true),
            ("claude-agent-sdk", Some([2, 1, 0]), true),
            ("claude-agent-sdk", Some([2, 0, 99]), false),
            ("claude-agent-sdk", None, false),
            ("codex-app-server", Some([0, 180, 0]), true),
            ("codex-app-server", Some([0, 170, 0]), false),
            ("codex-app-server", None, false),
            ("antigravity-acp", Some([1, 6, 5]), false),
        ] {
            assert_eq!(
                cli_sees_images(adapter, cli_version),
                sees,
                "{adapter} {cli_version:?}"
            );
        }
    }
}

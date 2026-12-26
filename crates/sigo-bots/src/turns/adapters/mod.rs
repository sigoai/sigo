//! Coding-plan CLI subprocess adapters (`claude-agent-sdk`, `codex-app-server`,
//! `antigravity-acp`), turn supervision deadlines, error classification, and ephemeral loopback
//! MCP bridge (ADR-0032, ADR-0057, ADR-0072, SIGO-869).
use sigo_types::id::{CliSessionId, ModelId, ToolCallId};

pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod codex;
pub(crate) mod mcp_bridge;

use std::collections::HashSet;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
#[cfg(unix)]
use sigo_platform::process::{Signal, signal_process_group};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};

use self::antigravity::build_antigravity_args;
use self::claude::{
    ClaudeStreamDecoder, MAX_CLAUDE_EVENT_BYTES, build_claude_args, extract_claude_assistant_text,
};
use self::codex::build_codex_args;
use self::mcp_bridge::{CliMcpBridge, McpToolExecutor};
use crate::turns::provider::{
    BrainMessage, ModelToolCall, ProviderFailure, ProviderInvokeRequest, ProviderStepOutcome,
    ProviderStreamEvent,
};
use sigo_model_access::ModelAccessServiceState;

pub(crate) const STDERR_TAIL_LINES: usize = 20;
pub(crate) const DISABLED_NATIVE_TOOLS: &str =
    "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,KillShell,Task";

/// Default deadlines for a coding-plan CLI turn.
pub(crate) const DEFAULT_FIRST_EVENT_TIMEOUT_MS: u64 = 120_000;
pub(crate) const DEFAULT_IDLE_TIMEOUT_MS: u64 = 600_000;

/// Environment overrides used by black-box supervision tests to exercise timeouts deterministically.
pub(crate) const ENV_CLI_FIRST_EVENT_TIMEOUT_MS: &str = "SIGO_CLI_FIRST_EVENT_TIMEOUT_MS";
pub(crate) const ENV_CLI_IDLE_TIMEOUT_MS: &str = "SIGO_CLI_IDLE_TIMEOUT_MS";

/// Deadlines governing a single Coding plan CLI subprocess turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CliTurnDeadlines {
    pub first_event_ms: u64,
    pub idle_ms: u64,
}

impl Default for CliTurnDeadlines {
    fn default() -> Self {
        Self {
            first_event_ms: DEFAULT_FIRST_EVENT_TIMEOUT_MS,
            idle_ms: DEFAULT_IDLE_TIMEOUT_MS,
        }
    }
}

impl CliTurnDeadlines {
    pub(crate) fn from_env() -> Self {
        let first_event_ms = std::env::var(ENV_CLI_FIRST_EVENT_TIMEOUT_MS)
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map_or(DEFAULT_FIRST_EVENT_TIMEOUT_MS, |v| v.max(50));
        let idle_ms = std::env::var(ENV_CLI_IDLE_TIMEOUT_MS)
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map_or(DEFAULT_IDLE_TIMEOUT_MS, |v| v.max(50));
        Self {
            first_event_ms,
            idle_ms,
        }
    }
}

/// Token usage reported by a Coding plan CLI turn, including prompt cache read/write counts.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CliTurnUsage {
    pub input: u64,
    pub output: u64,
    pub cache_read: Option<u64>,
    pub cache_write: Option<u64>,
}

/// Formats the prompt text sent to a coding-plan CLI.
pub(crate) fn format_prompt_payload(
    mode_delta: bool,
    system_prompt: &str,
    messages: &[BrainMessage],
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !mode_delta && !system_prompt.is_empty() {
        parts.push(format!("<system>\n{system_prompt}\n</system>"));
    }
    for msg in messages {
        match msg.role.as_str() {
            "user" => parts.push(format!("[User]: {}", msg.text)),
            "assistant" => parts.push(format!("[Assistant]: {}", msg.text)),
            _ => {
                let name = msg.tool_name.as_deref().unwrap_or("tool");
                let call_id = msg.tool_call_id.as_ref().map_or("", |id| id.as_str());
                parts.push(format!("[ToolResult {name} ({call_id})]: {}", msg.text));
            }
        }
    }
    parts.join("\n\n")
}

pub(crate) fn is_default_model_placeholder(adapter: &str, model_id: &ModelId) -> bool {
    let norm = model_id.as_str().trim().to_ascii_lowercase();
    if norm.is_empty() || norm == "default" {
        return true;
    }
    if adapter == "codex-app-server" && matches!(norm.as_str(), "gpt-5-codex" | "codex-mini") {
        return true;
    }
    if adapter == "antigravity-acp"
        && matches!(
            norm.as_str(),
            "antigravity-default" | "antigravity-pro" | "antigravity-flash"
        )
    {
        return true;
    }
    false
}

pub(crate) fn build_cli_args(
    adapter: &str,
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    mcp_config_path: Option<&Path>,
    prompt: &str,
) -> Vec<String> {
    match adapter {
        "claude-agent-sdk" => build_claude_args(
            model_id,
            effort,
            mode_delta,
            cli_session_id,
            mcp_config_path,
        ),
        "codex-app-server" => build_codex_args(model_id, effort, mode_delta, cli_session_id),
        _ => build_antigravity_args(model_id, effort, mode_delta, cli_session_id, prompt),
    }
}

pub(crate) fn agent_display_name(adapter: &str) -> &'static str {
    match adapter {
        "claude-agent-sdk" => "Claude Code",
        "codex-app-server" => "Codex",
        "antigravity-acp" => "Antigravity",
        _ => "The Bot model",
    }
}

pub(crate) fn agent_default_executable(adapter: &str) -> &'static str {
    match adapter {
        "claude-agent-sdk" => "claude",
        "codex-app-server" => "codex",
        "antigravity-acp" => "agy",
        _ => "agent",
    }
}

pub(crate) fn is_quota_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("quota exhausted")
        || lower.contains("quota exceeded")
        || lower.contains("quota limit")
        || lower.contains("insufficient_quota")
        || lower.contains("5-hour limit")
        || lower.contains("5 hour limit")
        || lower.contains("weekly limit")
        || lower.contains("usage limit")
}

pub(crate) fn is_auth_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("not logged in")
        || lower.contains("please run /login")
        || lower.contains("authentication_failed")
        || lower.contains("unauthorized")
        || lower.contains("invalid api key")
}

/// Detects whether a failed `--resume` / `exec resume` / `--conversation` invocation failed
/// because the provider's persisted CLI session is missing, expired, or invalid.
pub(crate) fn is_session_resume_error_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("session not found")
        || lower.contains("no conversation found")
        || lower.contains("conversation not found")
        || lower.contains("thread not found")
        || lower.contains("invalid session")
        || lower.contains("unknown session")
        || lower.contains("session expired")
        || lower.contains("cannot resume")
        || lower.contains("failed to resume")
        || lower.contains("could not resume")
        || lower.contains("no such session")
        || lower.contains("no such thread")
        || lower.contains("no such conversation")
        || lower.contains("session_not_found")
        || lower.contains("invalid_session")
}

pub(crate) fn parse_usage_object(raw: Option<&Value>) -> Option<CliTurnUsage> {
    let obj = raw?.as_object()?;
    let input_tokens = obj.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let output_tokens = obj
        .get("output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read_tokens = obj
        .get("cached_input_tokens")
        .or_else(|| obj.get("cache_read_tokens"))
        .or_else(|| obj.get("cache_read_input_tokens"))
        .and_then(Value::as_u64);
    let cache_write_tokens = obj
        .get("cache_write_input_tokens")
        .or_else(|| obj.get("cache_creation_input_tokens"))
        .and_then(Value::as_u64);
    Some(CliTurnUsage {
        input: input_tokens,
        output: output_tokens,
        cache_read: cache_read_tokens,
        cache_write: cache_write_tokens,
    })
}

fn parse_resets_at(obj: &Value) -> Option<i64> {
    let raw = obj
        .get("resetsAt")
        .or_else(|| obj.get("resets_at"))
        .and_then(Value::as_i64)?;
    if raw <= 0 {
        return None;
    }
    // Accept either Unix seconds or Unix milliseconds.
    if raw < 10_000_000_000 {
        Some(raw.saturating_mul(1000))
    } else {
        Some(raw)
    }
}

fn deadline_message(is_idle: bool, wait_ms: u64) -> String {
    let seconds = wait_ms.saturating_add(500).div_euclid(1000).max(1);
    if is_idle {
        format!("No output for {seconds}s, so Sigo stopped the agent.")
    } else {
        format!("No first reply within {seconds}s, so Sigo stopped the agent.")
    }
}

fn classify_error_code(msg: &str) -> (&'static str, bool) {
    if is_quota_text(msg) {
        ("limit_reached", true)
    } else if is_auth_text(msg) {
        ("auth_failed", false)
    } else {
        ("model_error", false)
    }
}

/// Runs one supervised Coding plan CLI turn (`claude`, `codex`, `agy`), exposing declared tools
/// through `CliMcpBridge`, enforcing first-event/idle deadlines, and streaming incremental events.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
#[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
pub(crate) async fn invoke_coding_plan_cli(
    req: &ProviderInvokeRequest,
    adapter: &str,
    executable_path: &str,
    model_id: &ModelId,
    effort: Option<&str>,
    deadlines: CliTurnDeadlines,
    mcp_executor: Option<Arc<dyn McpToolExecutor>>,
    event_tx: mpsc::Sender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let agent_name = agent_display_name(adapter).to_owned();
    let agent_label = Path::new(executable_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| agent_default_executable(adapter))
        .to_owned();

    let mcp_bridge = if req.tools.is_empty() {
        None
    } else {
        CliMcpBridge::start(req.tools.clone(), mcp_executor)
            .await
            .ok()
    };

    let allowed_tool_names: HashSet<&str> = req.tools.iter().map(|t| t.name.as_str()).collect();
    let prompt = format_prompt_payload(req.mode_delta, &req.system_prompt, &req.messages);
    let args = build_cli_args(
        adapter,
        model_id,
        effort,
        req.mode_delta,
        req.cli_session_id.as_ref(),
        mcp_bridge.as_ref().map(|b| b.config_path.as_path()),
        &prompt,
    );

    let mut cmd = provider_command(executable_path, &args, mcp_bridge.as_ref());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            if let Some(b) = mcp_bridge {
                b.close();
            }
            return ProviderStepOutcome::Failed(ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: format!("Failed to start {agent_name}: {err}"),
                agent_name: Some(agent_name),
                agent_label: Some(agent_label),
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            });
        }
    };

    let child_pid = child.id();

    if let Some(mut stdin) = child.stdin.take() {
        if adapter == "claude-agent-sdk" || adapter == "codex-app-server" {
            let mut bytes = prompt.into_bytes();
            bytes.push(b'\n');
            let _ = stdin.write_all(&bytes).await;
            let _ = stdin.shutdown().await;
        }
        drop(stdin);
    }

    let mut stderr_tasks = tokio::task::JoinSet::new();
    if let Some(stderr) = child.stderr.take() {
        stderr_tasks.spawn(async move {
            let mut buf = String::new();
            let mut reader = BufReader::new(stderr);
            let _ = reader.read_to_string(&mut buf).await;
            buf
        });
    }

    let stdout = child.stdout.take();
    let mut accumulated_text = String::new();
    let mut tool_calls: Vec<ModelToolCall> = Vec::new();
    let mut captured_session_id = req.cli_session_id.clone();
    let mut captured_usage: Option<CliTurnUsage> = None;
    let mut saw_first_content_event = false;
    let mut saw_claude_partial = false;
    let mut terminal_error: Option<(&'static str, String, bool, Option<i64>)> = None;
    let mut terminal_done = false;
    let mut aborted = *cancel_rx.borrow();
    let mut timed_out: Option<(&'static str, String)> = None;
    let is_claude = adapter == "claude-agent-sdk";
    let mut claude = ClaudeStreamDecoder::default();

    if aborted {
        signal_child(child_pid, adapter);
    }

    if let Some(stdout) = stdout {
        let mut reader = BufReader::new(stdout);
        let mut line_buf = Vec::new();
        loop {
            line_buf.clear();
            let wait_ms = if saw_first_content_event {
                deadlines.idle_ms
            } else {
                deadlines.first_event_ms
            };
            let read_res = tokio::select! {
                _ = cancel_rx.wait_for(|&v| v), if !aborted => {
                    aborted = true;
                    signal_child(child_pid, adapter);
                    break;
                }
                () = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                    let is_idle = saw_first_content_event;
                    let code = if is_idle { "idle_timeout" } else { "first_event_timeout" };
                    timed_out = Some((code, deadline_message(is_idle, wait_ms)));
                    signal_child(child_pid, adapter);
                    kill_child_group(child_pid);
                    let _ = child.start_kill();
                    break;
                }
                res = reader.read_until(b'\n', &mut line_buf) => res,
            };
            let n = match read_res {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            if is_claude && n > MAX_CLAUDE_EVENT_BYTES {
                terminal_error = Some((
                    "model_error",
                    "Claude CLI produced an invalid or oversized stream event.".to_owned(),
                    false,
                    None,
                ));
                let _ = child.start_kill();
                break;
            }
            let line = String::from_utf8_lossy(&line_buf);
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
                if is_claude {
                    terminal_error = Some((
                        "model_error",
                        "Claude CLI produced an invalid or oversized stream event.".to_owned(),
                        false,
                        None,
                    ));
                    let _ = child.start_kill();
                    break;
                }
                saw_first_content_event = true;
                accumulated_text.push_str(trimmed);
                let _ = event_tx
                    .send(ProviderStreamEvent::TextDelta(trimmed.to_owned()))
                    .await;
                continue;
            };

            if let Some(sid) = obj
                .get("session_id")
                .or_else(|| obj.get("cliSessionId"))
                .or_else(|| obj.get("thread_id"))
                .or_else(|| obj.get("conversation_id"))
                .and_then(Value::as_str)
                && !sid.is_empty()
            {
                captured_session_id = sid.parse().ok();
            }

            // Antigravity (`agy --output-format stream-json`) envelope format: `{ event: ... }`.
            if let Some(agy_event) = obj.get("event").and_then(Value::as_str) {
                if agy_event == "step_update" {
                    if let Some(step) = obj.get("step_update") {
                        let step_type = step.get("step_type").and_then(Value::as_str).unwrap_or("");
                        if step_type == "agent_response"
                            && let Some(delta) = step.get("text_delta").and_then(Value::as_str)
                            && !delta.is_empty()
                        {
                            saw_first_content_event = true;
                            accumulated_text.push_str(delta);
                            let _ = event_tx
                                .send(ProviderStreamEvent::TextDelta(delta.to_owned()))
                                .await;
                        } else if step_type == "thinking" {
                            saw_first_content_event = true;
                            let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                        }
                    }
                    continue;
                }
                if agy_event == "result" {
                    if let Some(res) = obj.get("result") {
                        if let Some(cid) = res.get("conversation_id").and_then(Value::as_str)
                            && !cid.is_empty()
                        {
                            captured_session_id = cid.parse().ok();
                        }
                        let status = res
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("SUCCESS");
                        if status == "SUCCESS" {
                            if accumulated_text.is_empty()
                                && let Some(resp_text) = res.get("response").and_then(Value::as_str)
                                && !resp_text.is_empty()
                            {
                                accumulated_text.push_str(resp_text);
                                let _ = event_tx
                                    .send(ProviderStreamEvent::TextDelta(resp_text.to_owned()))
                                    .await;
                            }
                            if let Some(usage) = parse_usage_object(res.get("usage")) {
                                captured_usage = Some(usage);
                            }
                            saw_first_content_event = true;
                            terminal_done = true;
                        } else {
                            let msg = res
                                .get("error")
                                .or_else(|| res.get("response"))
                                .and_then(Value::as_str)
                                .unwrap_or("Antigravity CLI failed")
                                .to_owned();
                            let (code, quota) = classify_error_code(&msg);
                            let resets_at = parse_resets_at(res).or_else(|| parse_resets_at(&obj));
                            terminal_error = Some((code, msg, quota, resets_at));
                        }
                    }
                    continue;
                }
                if agy_event == "init" {
                    if let Some(cid) = obj
                        .get("init")
                        .and_then(|i| i.get("conversation_id"))
                        .and_then(Value::as_str)
                        && !cid.is_empty()
                    {
                        captured_session_id = cid.parse().ok();
                    }
                    continue;
                }
            }

            let ev_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
            if matches!(ev_type, "system" | "thread.started" | "turn.started") {
                continue;
            }
            if is_claude
                && obj
                    .get("parent_tool_use_id")
                    .and_then(Value::as_str)
                    .is_some()
            {
                continue;
            }

            if is_claude && ev_type == "stream_event" {
                saw_claude_partial = true;
                if let Some(ev) = claude.take_partial(&obj) {
                    saw_first_content_event = true;
                    if let ProviderStreamEvent::TextDelta(ref d) = ev {
                        accumulated_text.push_str(d);
                    }
                    let _ = event_tx.send(ev).await;
                }
                continue;
            }
            if is_claude && ev_type == "user" {
                for ev in claude.take_user(&obj) {
                    saw_first_content_event = true;
                    let _ = event_tx.send(ev).await;
                }
                continue;
            }

            match ev_type {
                "text_delta" => {
                    if let Some(delta) = obj.get("delta").and_then(Value::as_str)
                        && !delta.is_empty()
                    {
                        saw_first_content_event = true;
                        accumulated_text.push_str(delta);
                        let _ = event_tx
                            .send(ProviderStreamEvent::TextDelta(delta.to_owned()))
                            .await;
                    }
                }
                "assistant" => {
                    if obj.get("is_api_error_message").and_then(Value::as_bool) == Some(true)
                        || obj.get("error").and_then(Value::as_str).is_some()
                    {
                        let msg = extract_claude_assistant_text(&obj)
                            .or_else(|| {
                                obj.get("error")
                                    .and_then(Value::as_str)
                                    .map(ToOwned::to_owned)
                            })
                            .unwrap_or_else(|| "CLI assistant error".to_owned());
                        let (code, quota) = classify_error_code(&msg);
                        terminal_error = Some((code, msg, quota, parse_resets_at(&obj)));
                        continue;
                    }
                    if is_claude {
                        for ev in claude.take_assistant(&obj) {
                            saw_first_content_event = true;
                            if let ProviderStreamEvent::TextDelta(ref d) = ev {
                                accumulated_text.push_str(d);
                            }
                            let _ = event_tx.send(ev).await;
                        }
                    } else if let Some(text) = extract_claude_assistant_text(&obj)
                        && !text.is_empty()
                    {
                        saw_first_content_event = true;
                        accumulated_text.push_str(&text);
                        let _ = event_tx.send(ProviderStreamEvent::TextDelta(text)).await;
                    }
                }
                "item.started" => {
                    if let Some(item) = obj.get("item")
                        && item.get("type").and_then(Value::as_str) == Some("reasoning")
                    {
                        saw_first_content_event = true;
                        let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                    }
                }
                "item.completed" => {
                    if let Some(item) = obj.get("item") {
                        let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
                        if item_type == "agent_message"
                            && let Some(text) = item.get("text").and_then(Value::as_str)
                        {
                            saw_first_content_event = true;
                            accumulated_text.push_str(text);
                            let _ = event_tx
                                .send(ProviderStreamEvent::TextDelta(text.to_owned()))
                                .await;
                        } else if item_type == "reasoning" {
                            saw_first_content_event = true;
                            let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                        }
                    }
                }
                "tool_call" => {
                    if let Some((call_id, name)) = native_tool_ids(&obj) {
                        if !allowed_tool_names.is_empty() && !allowed_tool_names.contains(name) {
                            terminal_error = Some((
                                "model_error",
                                format!(
                                    "Disallowed native tool \"{name}\" blocked on Bot brain path."
                                ),
                                false,
                                None,
                            ));
                            let _ = child.start_kill();
                            break;
                        }
                        saw_first_content_event = true;
                        let arguments = obj
                            .get("arguments")
                            .cloned()
                            .filter(Value::is_object)
                            .unwrap_or_else(|| serde_json::json!({}));
                        tool_calls.push(ModelToolCall {
                            id: call_id,
                            name: name.to_owned(),
                            arguments,
                        });
                    }
                }
                "turn.completed" => {
                    if let Some(usage) = parse_usage_object(obj.get("usage")) {
                        captured_usage = Some(usage);
                    }
                    saw_first_content_event = true;
                    terminal_done = true;
                }
                "turn.failed" => {
                    let msg = obj
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("Codex turn failed")
                        .to_owned();
                    let (code, quota) = classify_error_code(&msg);
                    let resets_at = obj
                        .get("error")
                        .and_then(parse_resets_at)
                        .or_else(|| parse_resets_at(&obj));
                    terminal_error = Some((code, msg, quota, resets_at));
                }
                "result" => {
                    if obj.get("is_error").and_then(Value::as_bool) == Some(true) {
                        let msg = obj
                            .get("result")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(ToOwned::to_owned)
                            .or_else(|| {
                                obj.get("errors").and_then(Value::as_array).map(|arr| {
                                    arr.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                })
                            })
                            .unwrap_or_else(|| "CLI provider error".to_owned());
                        let (code, quota) = classify_error_code(&msg);
                        terminal_error = Some((code, msg, quota, parse_resets_at(&obj)));
                    } else {
                        if accumulated_text.is_empty()
                            && let Some(res_text) = obj.get("result").and_then(Value::as_str)
                            && !res_text.is_empty()
                        {
                            accumulated_text.push_str(res_text);
                            let _ = event_tx
                                .send(ProviderStreamEvent::TextDelta(res_text.to_owned()))
                                .await;
                        }
                        if let Some(usage) = parse_usage_object(obj.get("usage")) {
                            captured_usage = Some(usage);
                        }
                        saw_first_content_event = true;
                        terminal_done = true;
                    }
                }
                "error" => {
                    let msg = obj
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("CLI provider error")
                        .to_owned();
                    let resets_at = parse_resets_at(&obj);
                    let (code, quota) = classify_error_code(&msg);
                    terminal_error = Some((code, msg, quota, resets_at));
                }
                _ => {}
            }
        }
    }

    if is_claude {
        for ev in claude.finish_tools() {
            let _ = event_tx.send(ev).await;
        }
    }

    let wait_timeout = if timed_out.is_some() {
        Duration::from_millis(500)
    } else {
        Duration::from_secs(3)
    };
    let status = if let Ok(Ok(s)) = tokio::time::timeout(wait_timeout, child.wait()).await {
        Some(s)
    } else {
        kill_child_group(child_pid);
        let _ = child.start_kill();
        child.wait().await.ok()
    };

    let stderr_text = if let Ok(Some(Ok(text))) =
        tokio::time::timeout(Duration::from_millis(500), stderr_tasks.join_next()).await
    {
        text
    } else {
        stderr_tasks.abort_all();
        String::new()
    };

    if let Some(b) = mcp_bridge {
        b.close();
    }

    if aborted || *cancel_rx.borrow() {
        return ProviderStepOutcome::Aborted {
            partial_text: accumulated_text,
        };
    }

    let output_tail: Vec<String> = stderr_text
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .rev()
        .take(STDERR_TAIL_LINES)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(ToOwned::to_owned)
        .collect();

    if let Some((code, msg)) = timed_out {
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: code.to_owned(),
            summary: msg,
            agent_name: Some(agent_name),
            agent_label: Some(agent_label),
            output_tail,
            is_quota_exhausted: false,
            resets_at: None,
        });
    }

    if let Some((code, msg, is_quota, resets_at)) = terminal_error {
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: code.to_owned(),
            summary: msg,
            agent_name: Some(agent_name),
            agent_label: Some(agent_label),
            output_tail,
            is_quota_exhausted: is_quota,
            resets_at,
        });
    }

    let exit_code = status.and_then(|s| s.code());
    if !terminal_done && exit_code.is_some_and(|c| c != 0) {
        let code = exit_code.unwrap_or(1);
        let when = if saw_first_content_event {
            " mid-answer"
        } else {
            " before its first reply"
        };
        let quota = is_quota_text(&stderr_text);
        let auth = !quota && is_auth_text(&stderr_text);
        let failure_code = if quota {
            "limit_reached"
        } else if auth {
            "auth_failed"
        } else {
            "process_exit"
        };
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: failure_code.to_owned(),
            summary: format!("{agent_name} exited with code {code}{when}."),
            agent_name: Some(agent_name),
            agent_label: Some(agent_label),
            output_tail,
            is_quota_exhausted: quota,
            resets_at: None,
        });
    }

    if !terminal_done && saw_claude_partial {
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: "model_error".to_owned(),
            summary: "Claude CLI stream ended before its result.".to_owned(),
            agent_name: Some(agent_name),
            agent_label: Some(agent_label),
            output_tail,
            is_quota_exhausted: false,
            resets_at: None,
        });
    }

    if let Some(ref usage) = captured_usage {
        tracing::debug!(
            bot_id = %req.bot_id,
            adapter,
            mode_delta = req.mode_delta,
            input_tokens = usage.input,
            output_tokens = usage.output,
            cache_read_tokens = ?usage.cache_read,
            cache_write_tokens = ?usage.cache_write,
            "Coding plan CLI turn completed"
        );
    }

    ProviderStepOutcome::Completed {
        text: accumulated_text,
        tool_calls,
        cli_session_id: captured_session_id,
    }
}

fn provider_command(
    executable_path: &str,
    args: &[String],
    mcp_bridge: Option<&CliMcpBridge>,
) -> Command {
    let mut env = ModelAccessServiceState::login_shell_environment();
    if let Some(parent) = Path::new(executable_path).parent().and_then(|p| p.to_str()) {
        let base_path = env
            .get("PATH")
            .cloned()
            .unwrap_or_else(|| "/usr/bin:/bin".to_owned());
        env.insert("PATH".to_owned(), format!("{parent}:{base_path}"));
    }
    env.insert("SIGO_BRAIN_MODE".to_owned(), "1".to_owned());
    env.insert(
        "SIGO_DISABLED_TOOLS".to_owned(),
        DISABLED_NATIVE_TOOLS.to_owned(),
    );
    if let Some(bridge) = mcp_bridge {
        env.insert("SIGO_MCP_URL".to_owned(), bridge.url.clone());
        env.insert(
            "SIGO_MCP_TOKEN".to_owned(),
            bridge.token.expose_secret().to_owned(),
        );
        env.insert(
            "SIGO_MCP_CONFIG".to_owned(),
            bridge.config_path.to_string_lossy().into_owned(),
        );
    }

    let mut cmd = Command::new(executable_path);
    cmd.args(args)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    cmd
}

fn native_tool_ids(value: &Value) -> Option<(ToolCallId, &str)> {
    let call_id = value.get("id")?.as_str()?.parse().ok()?;
    let name = value.get("name")?.as_str()?;
    Some((call_id, name))
}

fn signal_child(pid: Option<u32>, adapter: &str) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        let signal = if adapter == "claude-agent-sdk" || adapter == "codex-app-server" {
            Signal::Interrupt
        } else {
            Signal::Terminate
        };
        // The child leads its own process group. It may have exited already.
        let _ = signal_process_group(pid, signal);
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, adapter);
    }
}

fn kill_child_group(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        let _ = signal_process_group(pid, Signal::Kill);
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_quota_auth_and_session_resume_errors() {
        assert!(is_quota_text("You hit your 5-hour limit on Claude."));
        assert!(is_quota_text("Weekly limit reached"));
        assert!(is_auth_text("Not logged in. Please run /login."));
        assert!(is_session_resume_error_text(
            "Error: No conversation found with session ID sess_123"
        ));
        assert!(is_session_resume_error_text("Thread not found: thread_9"));
        assert!(!is_session_resume_error_text("error: stream disconnected"));
    }

    #[test]
    fn parses_prompt_cache_usage_fields() {
        let u = parse_usage_object(Some(&serde_json::json!({
            "input_tokens": 120,
            "output_tokens": 45,
            "cache_read_input_tokens": 9000,
            "cache_creation_input_tokens": 500
        })))
        .unwrap();
        assert_eq!(u.input, 120);
        assert_eq!(u.output, 45);
        assert_eq!(u.cache_read, Some(9000));
        assert_eq!(u.cache_write, Some(500));
    }
}

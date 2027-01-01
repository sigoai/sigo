//! Coding-plan CLI subprocess adapters (`claude-agent-sdk`, `codex-app-server`,
//! `antigravity-acp`), turn supervision deadlines, error classification, and ephemeral loopback
//! MCP bridge (ADR-0032, ADR-0057, ADR-0072, SIGO-869).
use sigo_types::id::{CliSessionId, ModelId, ToolCallId};

pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod codex;
pub(crate) mod launch;
pub(crate) mod mcp_bridge;
mod prompt;

use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;
#[cfg(unix)]
use sigo_platform::process::{Signal, signal_process_group};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, watch};

use self::antigravity::build_antigravity_args;
use self::claude::{
    ClaudeStreamDecoder, MAX_CLAUDE_EVENT_BYTES, build_claude_args, denied_at_start, denied_calls,
    extract_claude_assistant_text,
};
use self::codex::build_codex_args;
use self::launch::{TurnDirectory, provider_command};
use self::mcp_bridge::{CliMcpBridge, MCP_SERVER_NAME};
use self::prompt::Prompt;
use crate::cli_sessions::UsedSessions;
use crate::turns::provider::{
    ModelToolCall, ProviderFailure, ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent,
};

/// The minimum verified [major, minor, patch] for an Outside conversation.
/// None means the adapter is confined to the Bot conversation. A successful
/// launch alone is insufficient. See the real CLI verification in ADR-0032.
#[must_use]
pub fn minimum_isolated_cli_version(adapter: &str) -> Option<[u32; 3]> {
    match adapter {
        "claude-agent-sdk" => claude::MINIMUM_ISOLATED_VERSION,
        "codex-app-server" => codex::MINIMUM_ISOLATED_VERSION,
        "antigravity-acp" => antigravity::MINIMUM_ISOLATED_VERSION,
        _ => None,
    }
}

/// The version from which the model of an adapter was seen to get pictures with a prompt (ADR-0124).
fn minimum_seeing_cli_version(adapter: &str) -> Option<[u32; 3]> {
    match adapter {
        "claude-agent-sdk" => claude::MINIMUM_SEEING_VERSION,
        "antigravity-acp" => antigravity::MINIMUM_SEEING_VERSION,
        "codex-app-server" => codex::MINIMUM_SEEING_VERSION,
        _ => None,
    }
}

/// Whether an adapter gives images to its model, with the CLI version that was detected. Without a
/// version it does not.
#[must_use]
pub fn cli_sees_images(adapter: &str, version: Option<[u32; 3]>) -> bool {
    version
        .zip(minimum_seeing_cli_version(adapter))
        .is_some_and(|(installed, minimum)| installed >= minimum)
}

pub(crate) const UNEXPECTED_TOOL: &str = "unexpected_tool";
pub(crate) const STDERR_TAIL_LINES: usize = 20;
pub(crate) const DISABLED_NATIVE_TOOLS: &str =
    "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,KillShell,Task";

/// Default deadlines for a coding-plan CLI turn.
pub(crate) const DEFAULT_FIRST_EVENT_TIMEOUT_MS: u64 = 120_000;
pub(crate) const DEFAULT_IDLE_TIMEOUT_MS: u64 = 600_000;

/// How long a CLI may still write after the event that ends its turn.
const LAST_WORDS_MS: u64 = 2_000;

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

fn build_cli_args(
    adapter: &str,
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    mcp_bridge: Option<&CliMcpBridge>,
    prompt: &Prompt,
) -> Vec<String> {
    match adapter {
        "claude-agent-sdk" => build_claude_args(
            model_id,
            effort,
            mode_delta,
            cli_session_id,
            mcp_bridge.map(|bridge| bridge.config_path.as_path()),
        ),
        "codex-app-server" => build_codex_args(
            model_id,
            effort,
            mode_delta,
            cli_session_id,
            mcp_bridge.map(|bridge| bridge.url.as_str()),
            prompt,
        ),
        _ => build_antigravity_args(model_id, effort, mode_delta, cli_session_id, &prompt.text()),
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

#[derive(Default)]
struct CliOutput {
    usage: super::provider::PromptUsage,
    accumulated_text: String,
    tool_calls: Vec<ModelToolCall>,
    captured_session_id: Option<CliSessionId>,
    captured_usage: Option<CliTurnUsage>,
    saw_first_content_event: bool,
    saw_claude_partial: bool,
    terminal_error: Option<(&'static str, String, bool, Option<i64>)>,
    terminal_done: bool,
    claude: ClaudeStreamDecoder,
}

impl CliOutput {
    /// How long the CLI may take for its next line.
    fn next_line_within_ms(&self, deadlines: CliTurnDeadlines) -> u64 {
        if self.terminal_done {
            LAST_WORDS_MS
        } else if self.saw_first_content_event {
            deadlines.idle_ms
        } else {
            deadlines.first_event_ms
        }
    }

    async fn accept_antigravity(
        &mut self,
        obj: &Value,
        event_tx: &mpsc::Sender<ProviderStreamEvent>,
    ) -> bool {
        // Antigravity (`agy --output-format stream-json`) envelope format: `{ event: ... }`.
        if let Some(agy_event) = obj.get("event").and_then(Value::as_str) {
            if agy_event == "step_update" {
                if let Some(step) = obj.get("step_update") {
                    let step_type = step.get("step_type").and_then(Value::as_str).unwrap_or("");
                    if step_type == "agent_response"
                        && let Some(delta) = step.get("text_delta").and_then(Value::as_str)
                        && !delta.is_empty()
                    {
                        self.saw_first_content_event = true;
                        self.accumulated_text.push_str(delta);
                    } else if step_type == "thinking" {
                        self.saw_first_content_event = true;
                        let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                    }
                }
                return true;
            }
            if agy_event == "result" {
                if let Some(res) = obj.get("result") {
                    if let Some(cid) = res.get("conversation_id").and_then(Value::as_str)
                        && !cid.is_empty()
                    {
                        self.captured_session_id = cid.parse().ok();
                    }
                    let status = res
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("SUCCESS");
                    if status == "SUCCESS" {
                        if self.accumulated_text.is_empty()
                            && let Some(resp_text) = res.get("response").and_then(Value::as_str)
                            && !resp_text.is_empty()
                        {
                            self.accumulated_text.push_str(resp_text);
                        }
                        self.usage.observe(res);
                        if let Some(usage) = parse_usage_object(res.get("usage")) {
                            self.captured_usage = Some(usage);
                        }
                        self.saw_first_content_event = true;
                        self.terminal_done = true;
                    } else {
                        let msg = res
                            .get("error")
                            .or_else(|| res.get("response"))
                            .and_then(Value::as_str)
                            .unwrap_or("Antigravity CLI failed")
                            .to_owned();
                        let (code, quota) = classify_error_code(&msg);
                        let resets_at = parse_resets_at(res).or_else(|| parse_resets_at(obj));
                        self.terminal_error = Some((code, msg, quota, resets_at));
                    }
                }
                return true;
            }
            if agy_event == "init" {
                if let Some(cid) = obj
                    .get("init")
                    .and_then(|i| i.get("conversation_id"))
                    .and_then(Value::as_str)
                    && !cid.is_empty()
                {
                    self.captured_session_id = cid.parse().ok();
                }
                return true;
            }
        }

        false
    }

    async fn accept_event(
        &mut self,
        obj: &Value,
        is_claude: bool,
        allowed_tool_names: &HashSet<&str>,
        event_tx: &mpsc::Sender<ProviderStreamEvent>,
    ) -> bool {
        self.usage.observe(obj);
        let ev_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
        if is_claude && ev_type == "system" {
            let denied = denied_at_start(obj, allowed_tool_names);
            self.refuse_denied(&denied);
            return denied.is_empty();
        }
        if matches!(ev_type, "system" | "thread.started" | "turn.started") {
            return true;
        }
        if is_claude
            && obj
                .get("parent_tool_use_id")
                .and_then(Value::as_str)
                .is_some()
        {
            return true;
        }

        if is_claude && ev_type == "stream_event" {
            self.saw_claude_partial = true;
            if let Some(ev) = self.claude.take_partial(obj) {
                self.saw_first_content_event = true;
                if let ProviderStreamEvent::TextDelta(d) = ev {
                    self.accumulated_text.push_str(&d);
                } else {
                    let _ = event_tx.send(ev).await;
                }
            }
            return true;
        }
        if is_claude && ev_type == "user" {
            for ev in self.claude.take_user(obj) {
                self.saw_first_content_event = true;
                let _ = event_tx.send(ev).await;
            }
            return true;
        }

        match ev_type {
            "text_delta" => {
                if let Some(delta) = obj.get("delta").and_then(Value::as_str)
                    && !delta.is_empty()
                {
                    self.saw_first_content_event = true;
                    self.accumulated_text.push_str(delta);
                }
            }
            "assistant" => {
                if obj.get("is_api_error_message").and_then(Value::as_bool) == Some(true)
                    || obj.get("error").and_then(Value::as_str).is_some()
                {
                    let msg = extract_claude_assistant_text(obj)
                        .or_else(|| {
                            obj.get("error")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned)
                        })
                        .unwrap_or_else(|| "CLI assistant error".to_owned());
                    let (code, quota) = classify_error_code(&msg);
                    self.terminal_error = Some((code, msg, quota, parse_resets_at(obj)));
                    return true;
                }
                if is_claude {
                    for ev in self.claude.take_assistant(obj) {
                        self.saw_first_content_event = true;
                        if let ProviderStreamEvent::TextDelta(d) = ev {
                            self.accumulated_text.push_str(&d);
                        } else {
                            let _ = event_tx.send(ev).await;
                        }
                    }
                } else if let Some(text) = extract_claude_assistant_text(obj)
                    && !text.is_empty()
                {
                    self.saw_first_content_event = true;
                    self.accumulated_text.push_str(&text);
                }
            }
            "item.started" => {
                if let Some(item) = obj.get("item")
                    && item.get("type").and_then(Value::as_str) == Some("reasoning")
                {
                    self.saw_first_content_event = true;
                    let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                }
            }
            "item.completed" => {
                if let Some(item) = obj.get("item") {
                    let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
                    if item_type == "agent_message"
                        && let Some(text) = item.get("text").and_then(Value::as_str)
                    {
                        self.saw_first_content_event = true;
                        self.accumulated_text.push_str(text);
                    } else if item_type == "reasoning" {
                        self.saw_first_content_event = true;
                        let _ = event_tx.send(ProviderStreamEvent::Thinking).await;
                    }
                }
            }
            "tool_call" => {
                if let Some((call_id, name)) = native_tool_ids(obj) {
                    self.saw_first_content_event = true;
                    let arguments = obj
                        .get("arguments")
                        .cloned()
                        .filter(Value::is_object)
                        .unwrap_or_else(|| serde_json::json!({}));
                    self.tool_calls.push(ModelToolCall {
                        id: call_id,
                        name: name.to_owned(),
                        arguments,
                    });
                }
            }
            "turn.completed" => {
                if let Some(usage) = parse_usage_object(obj.get("usage")) {
                    self.captured_usage = Some(usage);
                }
                self.saw_first_content_event = true;
                self.terminal_done = true;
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
                    .or_else(|| parse_resets_at(obj));
                self.terminal_error = Some((code, msg, quota, resets_at));
            }
            "result" => {
                let denied = denied_calls(obj);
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
                    self.terminal_error = Some((code, msg, quota, parse_resets_at(obj)));
                } else if !denied.is_empty() {
                    self.refuse_denied(&denied);
                } else {
                    if self.accumulated_text.is_empty()
                        && let Some(res_text) = obj.get("result").and_then(Value::as_str)
                        && !res_text.is_empty()
                    {
                        self.accumulated_text.push_str(res_text);
                    }
                    if let Some(usage) = parse_usage_object(obj.get("usage")) {
                        self.captured_usage = Some(usage);
                    }
                    self.saw_first_content_event = true;
                    self.terminal_done = true;
                }
            }
            "error" => {
                let msg = obj
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("CLI provider error")
                    .to_owned();
                let resets_at = parse_resets_at(obj);
                let (code, quota) = classify_error_code(&msg);
                self.terminal_error = Some((code, msg, quota, resets_at));
            }
            _ => {}
        }
        true
    }
}

impl CliOutput {
    /// A Bot without its tools would only say that it cannot do anything.
    fn refuse_denied(&mut self, denied: &[String]) {
        if !denied.is_empty() {
            let message = denied_message(denied);
            self.terminal_error = Some(("model_error", message, false, None));
        }
    }
}

fn denied_message(denied: &[String]) -> String {
    format!(
        "Claude Code's settings do not let this Bot use {}. Remove the deny rule, hook or \
         permission mode that blocks the MCP server \"{MCP_SERVER_NAME}\", then try again.",
        denied.join(", ")
    )
}

fn keep_no_session(adapter: &str, args: &mut Vec<String>) -> std::io::Result<()> {
    match adapter {
        "codex-app-server" => args.insert(1, "--ephemeral".to_owned()),
        "claude-agent-sdk" => args.push("--no-session-persistence".to_owned()),
        _ => {
            return Err(std::io::Error::other(
                "This CLI cannot disable session persistence.",
            ));
        }
    }
    Ok(())
}

/// Runs one supervised Coding plan CLI turn (`claude`, `codex`, `agy`), exposing declared tools
/// through `CliMcpBridge`, enforcing first-event/idle deadlines, and streaming incremental events.
pub(crate) async fn invoke_coding_plan_cli(
    req: &ProviderInvokeRequest,
    adapter: &str,
    executable_path: &str,
    model_id: &ModelId,
    effort: Option<&str>,
    event_tx: mpsc::Sender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let prompt = tokio::select! {
        _ = cancel_rx.wait_for(|&v| v) => {
            return ProviderStepOutcome::Aborted { partial_text: String::new() };
        }
        prompt = Prompt::of(req) => prompt,
    };
    let deadlines = CliTurnDeadlines::from_env();
    let agent_name = agent_display_name(adapter).to_owned();
    let agent_label = Path::new(executable_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| agent_default_executable(adapter))
        .to_owned();

    let start_failed = |err: std::io::Error| {
        ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: "model_error".to_owned(),
            summary: format!("Failed to start {agent_name}: {err}"),
            agent_name: Some(agent_name.clone()),
            agent_label: Some(agent_label.clone()),
            output_tail: Vec::new(),
            is_quota_exhausted: false,
            resets_at: None,
        })
    };
    let directory = match TurnDirectory::create(&req.state_dir) {
        Ok(directory) => directory,
        Err(err) => return start_failed(err),
    };
    let mcp_bridge = if req.tools.is_empty() {
        None
    } else {
        match CliMcpBridge::start(req.tools.clone(), req.mcp_executor.clone()).await {
            Ok(bridge) => Some(bridge),
            Err(err) => return start_failed(err),
        }
    };

    // A later tool event can invalidate the whole answer. Keep text private until finish_done
    // publishes the verified reply. Progress events can still reach the owner immediately.
    let allowed_tool_names: HashSet<&str> = req.tools.iter().map(|t| t.name.as_str()).collect();
    if adapter == "claude-agent-sdk" && !allowed_tool_names.is_empty() {
        match claude::owner_denials(&allowed_tool_names).await {
            Ok(denied) if denied.is_empty() => {}
            Ok(denied) => return start_failed(std::io::Error::other(denied_message(&denied))),
            Err(err) => return start_failed(err),
        }
    }
    let mut args = build_cli_args(
        adapter,
        model_id,
        effort,
        req.mode_delta,
        req.cli_session_id.as_ref(),
        mcp_bridge.as_ref(),
        &prompt,
    );

    if adapter == "codex-app-server"
        && let Err(err) = codex::write_pictures(&prompt, &directory.0).await
    {
        return start_failed(err);
    }

    if req.sessions.is_none()
        && let Err(err) = keep_no_session(adapter, &mut args)
    {
        return start_failed(err);
    }
    let mut cmd = provider_command(executable_path, &args, mcp_bridge.as_ref());
    if adapter == "claude-agent-sdk" {
        claude::set_environment(&mut cmd, &directory.0);
    }
    let mut child = match cmd.current_dir(&directory.0).spawn() {
        Ok(c) => c,
        Err(err) => return start_failed(err),
    };

    let child_pid = child.id();
    let mut sessions = UsedSessions::new(req.sessions.as_ref(), adapter);
    sessions.note(req.cli_session_id.as_ref()).await;

    let input = match adapter {
        "claude-agent-sdk" => claude::user_message(&prompt),
        "codex-app-server" => codex::prompt_text(&prompt),
        _ => String::new(),
    };
    // Pictures do not fit into the pipe. Written beside the reading, they hold up neither a stop nor
    // a deadline when the CLI does not read them.
    let mut stdin_tasks = tokio::task::JoinSet::new();
    if let Some(mut stdin) = child.stdin.take() {
        stdin_tasks.spawn(async move {
            let _ = stdin.write_all(input.as_bytes()).await;
            let _ = stdin.shutdown().await;
        });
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
    let mut output = CliOutput {
        captured_session_id: req.cli_session_id.clone(),
        ..CliOutput::default()
    };
    let mut aborted = *cancel_rx.borrow();
    let mut timed_out: Option<(&'static str, String)> = None;
    let is_claude = adapter == "claude-agent-sdk";

    if aborted {
        signal_child(child_pid, adapter);
    }

    if let Some(stdout) = stdout {
        let mut reader = BufReader::new(stdout);
        let mut line_buf = Vec::new();
        loop {
            line_buf.clear();
            let wait_ms = output.next_line_within_ms(deadlines);
            let read_res = tokio::select! {
                _ = cancel_rx.wait_for(|&v| v), if !aborted => {
                    aborted = true;
                    signal_child(child_pid, adapter);
                    break;
                }
                () = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                    // The answer is whole. Some CLIs stay for minutes to send reports of their own.
                    if output.terminal_done {
                        break;
                    }
                    let is_idle = output.saw_first_content_event;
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
                output.terminal_error = Some((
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
                    output.terminal_error = Some((
                        "model_error",
                        "Claude CLI produced an invalid or oversized stream event.".to_owned(),
                        false,
                        None,
                    ));
                    let _ = child.start_kill();
                    break;
                }
                output.saw_first_content_event = true;
                output.accumulated_text.push_str(trimmed);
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
                output.captured_session_id = sid.parse().ok();
                sessions.note(output.captured_session_id.as_ref()).await;
            }
            if unexpected_tool(adapter, &obj, &allowed_tool_names) {
                output.terminal_error = Some((
                    UNEXPECTED_TOOL,
                    "The agent used a tool outside this turn. Choose another model and try again."
                        .to_owned(),
                    false,
                    None,
                ));
                kill_child_group(child_pid);
                let _ = child.start_kill();
                break;
            }
            if output.accept_antigravity(&obj, &event_tx).await {
                continue;
            }
            if !output
                .accept_event(&obj, is_claude, &allowed_tool_names, &event_tx)
                .await
            {
                let _ = child.start_kill();
                break;
            }
        }
    }

    if is_claude {
        for ev in output.claude.finish_tools() {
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
    sessions.end().await;

    output.finish(
        req,
        adapter,
        CliExit {
            agent_name,
            agent_label,
            stderr_text,
            exit_code: status.and_then(|s| s.code()),
            timed_out,
            aborted: aborted || *cancel_rx.borrow(),
        },
    )
}

struct CliExit {
    agent_name: String,
    agent_label: String,
    stderr_text: String,
    exit_code: Option<i32>,
    timed_out: Option<(&'static str, String)>,
    aborted: bool,
}

impl CliOutput {
    fn finish(
        self,
        req: &ProviderInvokeRequest,
        adapter: &str,
        exit: CliExit,
    ) -> ProviderStepOutcome {
        let CliExit {
            agent_name,
            agent_label,
            stderr_text,
            exit_code,
            timed_out,
            aborted,
        } = exit;
        let CliOutput {
            accumulated_text,
            tool_calls,
            captured_session_id,
            captured_usage,
            saw_claude_partial,
            saw_first_content_event,
            terminal_error,
            terminal_done,
            ..
        } = self;
        if aborted && !matches!(terminal_error, Some((UNEXPECTED_TOOL, ..))) {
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
                output_tail: if code == UNEXPECTED_TOOL {
                    Vec::new()
                } else {
                    output_tail
                },
                is_quota_exhausted: is_quota,
                resets_at,
            });
        }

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
            usage: self.usage,
            text: accumulated_text,
            tool_calls,
            cli_session_id: captured_session_id,
        }
    }
}

fn unexpected_tool(adapter: &str, event: &Value, allowed: &HashSet<&str>) -> bool {
    if event["type"] == "tool_call" {
        return !native_tool_ids(event).is_some_and(|(_, name)| allowed.contains(name));
    }
    match adapter {
        "codex-app-server" => codex::unexpected_tool(event, allowed),
        "claude-agent-sdk" => claude::unexpected_tool(event, allowed),
        _ => antigravity::unexpected_tool(event),
    }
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

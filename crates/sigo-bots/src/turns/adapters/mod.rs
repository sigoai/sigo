//! Coding-plan CLI subprocess adapters (`claude-agent-sdk`, `codex-app-server`,
//! `antigravity-acp`), turn supervision deadlines, error classification, and loopback MCP bridge
//! (ADR-0032, ADR-0057, ADR-0072, SIGO-869).
use sigo_types::id::{CliSessionId, ModelId, ToolCallId};

pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod codex;
pub(crate) mod codex_server;
pub(crate) mod kept;
pub(crate) mod launch;
pub(crate) mod mcp_bridge;
mod prompt;
pub(crate) mod session;

use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
#[cfg(unix)]
use sigo_platform::process::{Signal, signal_process_group};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

use self::antigravity::build_antigravity_args;
use self::claude::{
    ClaudeStreamDecoder, MAX_CLAUDE_EVENT_BYTES, build_claude_args, denied_at_start, denied_calls,
    extract_claude_assistant_text,
};
use self::codex_server::CodexServers;
use self::mcp_bridge::{CliMcpBridge, MCP_SERVER_NAME};
use self::prompt::Prompt;
use self::session::{CliSession, Launch, SessionEvent};
use crate::cli_sessions::{SessionsOfTurn, UsedSessions};
use crate::turns::provider::{
    FailureCode, ModelToolCall, ProviderFailure, ProviderInvokeRequest, ProviderStepOutcome,
    ProviderStreamEvent,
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

/// Whether the owner may read an answer before it is complete. Only when the program tells a call that it
/// refused from one that ran, or any text could belong to an answer that has to be withdrawn.
pub(crate) fn shows_text_as_written(adapter: &str) -> bool {
    match adapter {
        "claude-agent-sdk" => claude::SHOWS_TEXT_AS_WRITTEN,
        "codex-app-server" => codex::SHOWS_TEXT_AS_WRITTEN,
        "antigravity-acp" => antigravity::SHOWS_TEXT_AS_WRITTEN,
        _ => false,
    }
}

pub(crate) const STDERR_TAIL_LINES: usize = 20;
pub(crate) const DISABLED_NATIVE_TOOLS: &str =
    "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,KillShell,Task";

/// Default deadlines for a coding-plan CLI turn.
pub(crate) const DEFAULT_FIRST_EVENT_TIMEOUT_MS: u64 = 120_000;
pub(crate) const DEFAULT_IDLE_TIMEOUT_MS: u64 = 600_000;
/// How long a CLI may try to reach its model. Claude Code gives up by itself after about as long, and Codex never
/// does.
pub(crate) const DEFAULT_UNREACHABLE_TIMEOUT_MS: u64 = 180_000;

/// Environment overrides used by black-box supervision tests to exercise timeouts deterministically.
pub(crate) const ENV_CLI_FIRST_EVENT_TIMEOUT_MS: &str = "SIGO_CLI_FIRST_EVENT_TIMEOUT_MS";
pub(crate) const ENV_CLI_IDLE_TIMEOUT_MS: &str = "SIGO_CLI_IDLE_TIMEOUT_MS";
pub(crate) const ENV_CLI_UNREACHABLE_TIMEOUT_MS: &str = "SIGO_CLI_UNREACHABLE_TIMEOUT_MS";

/// Deadlines governing a single Coding plan CLI subprocess turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CliTurnDeadlines {
    pub first_event_ms: u64,
    pub idle_ms: u64,
    pub unreachable: Duration,
}

impl Default for CliTurnDeadlines {
    fn default() -> Self {
        Self {
            first_event_ms: DEFAULT_FIRST_EVENT_TIMEOUT_MS,
            idle_ms: DEFAULT_IDLE_TIMEOUT_MS,
            unreachable: Duration::from_millis(DEFAULT_UNREACHABLE_TIMEOUT_MS),
        }
    }
}

impl CliTurnDeadlines {
    pub(crate) fn from_env() -> Self {
        let chosen = |name: &str, default: u64| {
            let value = std::env::var(name).ok();
            let value = value.and_then(|value| value.trim().parse::<u64>().ok());
            value.map_or(default, |value| value.max(50))
        };
        Self {
            first_event_ms: chosen(
                ENV_CLI_FIRST_EVENT_TIMEOUT_MS,
                DEFAULT_FIRST_EVENT_TIMEOUT_MS,
            ),
            idle_ms: chosen(ENV_CLI_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS),
            unreachable: Duration::from_millis(chosen(
                ENV_CLI_UNREACHABLE_TIMEOUT_MS,
                DEFAULT_UNREACHABLE_TIMEOUT_MS,
            )),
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
    launch: &Launch,
    resume: Option<&CliSessionId>,
    mcp_bridge: Option<&CliMcpBridge>,
    prompt: &Prompt,
) -> Vec<String> {
    let (model_id, effort) = (&launch.model_id, launch.effort.as_deref());
    match launch.adapter.as_str() {
        "claude-agent-sdk" => build_claude_args(
            model_id,
            effort,
            resume.is_some(),
            resume,
            mcp_bridge.and_then(|bridge| bridge.config_path.as_deref()),
        ),
        _ => build_antigravity_args(model_id, effort, resume.is_some(), resume, &prompt.text()),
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

fn classify_error_code(msg: &str) -> (FailureCode, bool) {
    if is_quota_text(msg) {
        (FailureCode::LimitReached, true)
    } else if is_auth_text(msg) {
        (FailureCode::AuthFailed, false)
    } else {
        (FailureCode::ModelError, false)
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
    terminal_error: Option<(FailureCode, String, bool, Option<i64>)>,
    /// What Codex knows of the limit in `terminal_error`.
    met_limit: codex_server::MetLimit,
    terminal_done: bool,
    /// The one that Codex writes.
    message: codex::Message,
    /// How many tools of Codex run.
    open_calls: usize,
    /// What nobody has read yet.
    events: VecDeque<ProviderStreamEvent>,
    claude: ClaudeStreamDecoder,
    /// What sets the next text apart from the one before it.
    before_next_text: &'static str,
    /// Where the text begins that came after the last message that joined. What stands before it is in the
    /// conversation, above that message.
    after_joined: usize,
    unreachable: Option<Unreachable>,
}

/// The CLI has not reached its model since, and tries again.
struct Unreachable {
    since: Instant,
    /// The owner was told.
    is_told: bool,
}

impl CliOutput {
    /// The CLI did not reach the model and tries again. The first time is not worth a word: most often the next
    /// try works.
    fn is_unreachable(&mut self) {
        match &mut self.unreachable {
            Some(known) if known.is_told => {}
            Some(known) => {
                known.is_told = true;
                self.events.push_back(ProviderStreamEvent::Unreachable);
            }
            none => {
                *none = Some(Unreachable {
                    since: Instant::now(),
                    is_told: false,
                });
            }
        }
    }

    /// The model answers.
    fn is_reached(&mut self) {
        if self.unreachable.take().is_some_and(|known| known.is_told) {
            self.events.push_back(ProviderStreamEvent::Thinking);
        }
    }

    fn say(&mut self, text: &str) {
        self.is_reached();
        // The decoder sets a later message of the model apart already.
        let gap = std::mem::take(&mut self.before_next_text);
        let gap = if text.starts_with('\n') { "" } else { gap };
        let text = format!("{gap}{text}");
        self.accumulated_text.push_str(&text);
        let event = ProviderStreamEvent::TextDelta(text);
        self.events.push_back(event);
    }

    /// What is said next stands apart from what was said before.
    fn begin_paragraph(&mut self) {
        if self.accumulated_text.len() > self.after_joined {
            self.before_next_text = "\n\n";
        }
    }

    /// The model has taken a message in, so it begins another text.
    fn answers_another_message(&mut self) {
        self.after_joined = self.accumulated_text.len();
        self.before_next_text = "";
        self.message = codex::Message::default();
        self.claude.begins_another_text();
    }

    fn happened(&mut self, event: ProviderStreamEvent) {
        self.saw_first_content_event = true;
        self.is_reached();
        match event {
            ProviderStreamEvent::TextDelta(text) => self.say(&text),
            event => self.events.push_back(event),
        }
    }

    /// Whether the session holds all of the turn and can take the next one.
    fn can_go_on(&self, stopped: bool) -> bool {
        self.captured_session_id.is_some()
            && (stopped || (self.terminal_done && self.terminal_error.is_none()))
    }

    fn accept_antigravity(&mut self, obj: &Value) -> bool {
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
                        self.say(delta);
                    } else if step_type == "thinking" {
                        self.happened(ProviderStreamEvent::Thinking);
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
                            self.say(resp_text);
                        }
                        self.usage.observe(res);
                        self.usage.sums_requests = true;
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

    fn accept_event(
        &mut self,
        obj: &Value,
        is_claude: bool,
        allowed_tool_names: &HashSet<&str>,
    ) -> bool {
        let ev_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
        let last_request = self
            .usage
            .input
            .filter(|_| is_claude && ev_type == "result");
        self.usage.observe(obj);
        // The messages of Claude tell what each request had, and its result the sum of them.
        self.usage.sums_requests = !is_claude || ev_type == "result" && last_request.is_none();
        self.usage.input = last_request.or(self.usage.input);
        if is_claude && ev_type == "system" {
            // With a status the service answered, so the connection is not what is missing.
            if obj["subtype"] == "api_retry" && obj["error_status"].is_null() {
                self.is_unreachable();
            }
            let denied = denied_at_start(obj, allowed_tool_names);
            self.refuse_denied(&denied);
            return denied.is_empty();
        }
        if ev_type == "system" {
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
            self.is_reached();
            if let Some(ev) = self.claude.take_partial(obj) {
                self.happened(ev);
            }
            return true;
        }
        if is_claude && ev_type == "user" {
            for ev in self.claude.take_user(obj) {
                self.happened(ev);
            }
            return true;
        }

        match ev_type {
            "text_delta" => {
                if let Some(delta) = obj.get("delta").and_then(Value::as_str)
                    && !delta.is_empty()
                {
                    self.saw_first_content_event = true;
                    self.say(delta);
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
                        self.happened(ev);
                    }
                } else if let Some(text) = extract_claude_assistant_text(obj)
                    && !text.is_empty()
                {
                    self.saw_first_content_event = true;
                    self.say(&text);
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
                        self.say(res_text);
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
            self.terminal_error = Some((FailureCode::ModelError, message, false, None));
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
        "claude-agent-sdk" => args.push("--no-session-persistence".to_owned()),
        _ => {
            return Err(std::io::Error::other(
                "This CLI cannot disable session persistence.",
            ));
        }
    }
    Ok(())
}

/// Runs one supervised turn of a Coding plan CLI (`claude`, `codex`, `agy`) and streams its events. It
/// goes on in the process that the conversation kept from its last turn when that one holds the session.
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
            return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None };
        }
        prompt = Prompt::of(req, adapter != "codex-app-server") => prompt,
    };
    let shows_text = shows_text_as_written(adapter);
    let launch = Launch {
        adapter: adapter.to_owned(),
        executable_path: executable_path.to_owned(),
        model_id: model_id.clone(),
        effort: effort.map(ToOwned::to_owned),
        system_prompt: Launch::instructions(adapter, req.system_prompt.clone()),
        tools: req.tools.clone(),
        persists: req.sessions.is_some(),
        state_dir: req.state_dir.clone(),
    };
    let resume = req
        .cli_session_id
        .as_ref()
        .filter(|id| req.mode_delta && !id.as_str().is_empty());
    let (mut sessions, kept) = UsedSessions::begin(req.sessions.as_ref(), &launch, resume).await;
    let is_codex = launch.is_codex();
    let mut session = kept.unwrap_or_else(|| CliSession::new(launch, &req.codex));
    let started = tokio::select! {
        // Codex can take long to open a thread and to take a turn. What is half done is closed with the session.
        _ = cancel_rx.wait_for(|&v| v), if is_codex => None,
        started = session.start_turn(resume, &prompt, req.mcp_executor.clone()) => Some(started),
    };
    let Some(started) = started else {
        session.close().await;
        return ProviderStepOutcome::Aborted {
            partial_text: String::new(),
            cli_session_id: None,
        };
    };
    if let Err(err) = started {
        Box::pin(sessions.end(session)).await;
        let (agent_name, agent_label) = agent_names(adapter, executable_path);
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: FailureCode::ModelError,
            summary: format!("Failed to start {agent_name}: {err}"),
            agent_name: Some(agent_name),
            agent_label: Some(agent_label),
            output_tail: Vec::new(),
            is_quota_exhausted: false,
            limit_is_of_model: false,
            resets_at: None,
            target: None,
        });
    }
    let mut stopped = false;
    // One can have come before the first tool.
    let mut may_wait = true;
    let outcome = loop {
        if let Some(joining) = &req.joining
            && may_wait
            && session.takes_messages()
        {
            match joining.send_next().await {
                Some(waiting) => {
                    let prompt = Prompt::joining(req, &waiting.messages).await;
                    session.send(waiting.from, &prompt);
                }
                None => may_wait = false,
            }
            continue;
        }
        let arrived = async {
            match &req.joining {
                Some(joining) => joining.arrived().await,
                None => std::future::pending().await,
            }
        };
        let event = tokio::select! {
            _ = cancel_rx.wait_for(|&v| v), if !stopped => {
                stopped = true;
                session.stop();
                continue;
            }
            () = arrived => {
                may_wait = true;
                continue;
            }
            event = session.next_event() => event,
        };
        match event {
            SessionEvent::Taken(from) => {
                if let Some(joining) = &req.joining {
                    let seen = joining.taken(&from).await;
                    let _ = event_tx.send(ProviderStreamEvent::Seen(seen)).await;
                }
            }
            SessionEvent::Session(id) => sessions.note(Some(&id)).await,
            // `Open` makes the loop ask again what waits.
            SessionEvent::Open => {}
            // The owner gets this text with the finished answer.
            SessionEvent::Progress(ProviderStreamEvent::TextDelta(_)) if !shows_text => {}
            SessionEvent::Progress(event) => {
                let _ = event_tx.send(event).await;
            }
            SessionEvent::Ended(outcome) => break outcome,
        }
    };
    Box::pin(sessions.end(session)).await;
    outcome
}

/// Starts what the next turn of a conversation needs, unless it is there: a thread of Codex or a process
/// of Claude Code, of which at most one waits for its first turn. No model is asked. The turn does without it when this fails, and then says why it
/// cannot run.
pub(crate) async fn prepare_session(
    launch: Launch,
    resume: Option<&CliSessionId>,
    sessions: &SessionsOfTurn,
    servers: &Arc<CodexServers>,
) {
    let (mut used, kept) = UsedSessions::begin(Some(sessions), &launch, resume).await;
    let session = if let Some(kept) = kept {
        kept
    } else {
        if !launch.is_codex() {
            sessions.close_ahead().await;
        }
        let mut session = CliSession::new(launch, servers);
        match session.prepare(resume).await {
            Ok(opened) => used.note(opened.as_ref()).await,
            Err(error) => {
                tracing::debug!(%error, "A CLI is not ready before the next message");
            }
        }
        session
    };
    used.end(session).await;
}

fn agent_names(adapter: &str, executable_path: &str) -> (String, String) {
    let label = Path::new(executable_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| agent_default_executable(adapter));
    (agent_display_name(adapter).to_owned(), label.to_owned())
}

/// What comes of a turn whose process is gone without an answer.
#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum WhenLost {
    #[default]
    Fails,
    /// No tool started in it and the owner read no text, and the process had a turn before it or ended
    /// because of another conversation. So a new session can take the turn.
    StartsAgain,
    /// It did something, and Sigo ended the process because of another conversation that shared it.
    EndedByAnother,
}

/// How a turn ended, beside what the CLI wrote.
#[derive(Default)]
struct CliExit {
    output_tail: Vec<String>,
    /// `None` while the process goes on, and when Sigo does not know it.
    status: Option<ExitStatus>,
    timed_out: Option<(FailureCode, String)>,
    stopped: bool,
    when_lost: WhenLost,
    /// The next turn can go on in the session.
    session_stays: bool,
}

impl CliOutput {
    fn finish(self, launch: &Launch, exit: CliExit) -> ProviderStepOutcome {
        let adapter = launch.adapter.as_str();
        let (agent_name, agent_label) = agent_names(adapter, &launch.executable_path);
        let CliExit {
            output_tail,
            status,
            timed_out,
            stopped,
            when_lost,
            session_stays,
        } = exit;
        let CliOutput {
            mut accumulated_text,
            after_joined,
            tool_calls,
            captured_session_id,
            captured_usage,
            saw_claude_partial,
            saw_first_content_event,
            terminal_error,
            met_limit,
            terminal_done,
            ..
        } = self;
        let text = accumulated_text.split_off(after_joined);
        if stopped && !matches!(terminal_error, Some((FailureCode::UnexpectedTool, ..))) {
            return ProviderStepOutcome::Aborted {
                partial_text: text,
                cli_session_id: captured_session_id.filter(|_| session_stays),
            };
        }

        let failed =
            |code: FailureCode, summary: String, is_quota_exhausted, resets_at, output_tail| {
                ProviderStepOutcome::Failed(ProviderFailure {
                    failure_code: code,
                    summary,
                    agent_name: Some(agent_name.clone()),
                    agent_label: Some(agent_label),
                    output_tail,
                    is_quota_exhausted,
                    limit_is_of_model: met_limit.is_of_model,
                    resets_at,
                    target: None,
                })
            };
        // Since its last turn the process can have died, and the owner can have signed in again.
        let is_stale = match &terminal_error {
            None => !terminal_done && timed_out.is_none(),
            Some((code, ..)) => *code == FailureCode::AuthFailed,
        };
        if when_lost == WhenLost::StartsAgain && is_stale {
            let summary = format!("{agent_name} did not go on with its session.");
            return failed(FailureCode::SessionLost, summary, false, None, output_tail);
        }

        if let Some((code, msg)) = timed_out {
            return failed(code, msg, false, None, output_tail);
        }

        if let Some((code, msg, is_quota, resets_at)) = terminal_error {
            let output_tail = if code == FailureCode::UnexpectedTool {
                Vec::new()
            } else {
                output_tail
            };
            return failed(code, msg, is_quota, resets_at, output_tail);
        }

        if when_lost == WhenLost::EndedByAnother && !terminal_done {
            let summary = format!(
                "{agent_name} was stopped because of a problem in another conversation. Look at what was \
                 done here before you try again."
            );
            return failed(FailureCode::ProcessExit, summary, false, None, Vec::new());
        }

        if !terminal_done && let Some(status) = status.filter(|status| !status.success()) {
            let when = if saw_first_content_event {
                " mid-answer"
            } else {
                " before its first reply"
            };
            let stderr_text = output_tail.join("\n");
            let quota = is_quota_text(&stderr_text);
            let auth = !quota && is_auth_text(&stderr_text);
            let failure_code = if quota {
                FailureCode::LimitReached
            } else if auth {
                FailureCode::AuthFailed
            } else {
                FailureCode::ProcessExit
            };
            let summary = match status.code() {
                Some(code) => format!("{agent_name} exited with code {code}{when}."),
                None => format!("{agent_name} was ended{when}."),
            };
            return failed(failure_code, summary, quota, None, output_tail);
        }

        if !terminal_done && saw_claude_partial {
            let summary = "Claude CLI stream ended before its result.".to_owned();
            return failed(FailureCode::ModelError, summary, false, None, output_tail);
        }

        if let Some(ref usage) = captured_usage {
            tracing::debug!(
                adapter,
                input_tokens = usage.input,
                output_tokens = usage.output,
                cache_read_tokens = ?usage.cache_read,
                cache_write_tokens = ?usage.cache_write,
                "Coding plan CLI turn completed"
            );
        }

        ProviderStepOutcome::Completed {
            usage: self.usage,
            text,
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
        // `ForeignCalls` follows these through the turn.
        "claude-agent-sdk" => false,
        _ => antigravity::unexpected_tool(event),
    }
}

fn native_tool_ids(value: &Value) -> Option<(ToolCallId, &str)> {
    let call_id = value.get("id")?.as_str()?.parse().ok()?;
    let name = value.get("name")?.as_str()?;
    Some((call_id, name))
}

fn signal_child(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        // The child leads its own process group. It may have exited already.
        let _ = signal_process_group(pid, Signal::Terminate);
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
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

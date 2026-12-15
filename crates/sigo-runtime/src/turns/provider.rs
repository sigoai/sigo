//! Brain model providers for `sigo-runtime`:
//! - Coding-plan CLI subprocess runner (`claude-agent-sdk`, `codex-app-server`, `antigravity-acp`)
//!   with ephemeral loopback JSON-RPC 2.0 MCP tool bridge and Claude/Codex/Agy stream decoders.
//! - Direct HTTP SSE streaming for BYOK API keys and custom HTTPS endpoints (OpenAI-compatible
//!   and Anthropic Messages) with redirects disabled.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

use crate::model_access::discovery::login_shell_environment;

const STDERR_TAIL_LINES: usize = 20;
const MAX_CLAUDE_EVENT_BYTES: usize = 4 * 1024 * 1024;
const DISABLED_NATIVE_TOOLS: &str =
    "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,KillShell,Task";

/// Normalized transcript message passed to a model provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrainMessage {
    pub role: String,
    pub text: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<String>,
}

/// Tool schema advertised to providers and the ephemeral MCP bridge.
#[derive(Debug, Clone)]
pub struct BrainToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Incremental event emitted while a model invocation is streaming.
#[derive(Debug, Clone)]
pub enum ProviderStreamEvent {
    Thinking,
    TextDelta(String),
    ToolStarted { id: String, name: String },
    ToolFinished { id: String, name: String },
}

/// Tool invocation requested by the model.
#[derive(Debug, Clone)]
pub struct ModelToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

/// Structured failure report from a model invocation.
#[derive(Debug, Clone)]
pub struct ProviderFailure {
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
pub enum ProviderStepOutcome {
    Completed {
        text: String,
        tool_calls: Vec<ModelToolCall>,
        cli_session_id: Option<String>,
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
        model_id: String,
    },
    HttpApi {
        provider: String,
        protocol: String,
        base_url: String,
        api_key: String,
        model_id: String,
    },
}

/// Request for a single model generation step.
#[derive(Debug, Clone)]
pub struct ProviderInvokeRequest {
    pub bot_id: String,
    pub target: ResolvedBrainTarget,
    pub system_prompt: String,
    pub messages: Vec<BrainMessage>,
    pub tools: Vec<BrainToolSpec>,
    pub cli_session_id: Option<String>,
    pub mode_delta: bool,
}

/// Ephemeral loopback MCP HTTP bridge handle (auto-cleans temp config on drop/close).
struct CliMcpBridge {
    url: String,
    token: String,
    config_path: PathBuf,
    shutdown_tx: Option<watch::Sender<bool>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl CliMcpBridge {
    async fn start(tools: Vec<BrainToolSpec>) -> std::io::Result<Self> {
        let mut token_bytes = [0u8; 32];
        let rng = SystemRandom::new();
        let _ = rng.fill(&mut token_bytes);
        let token = URL_SAFE_NO_PAD.encode(token_bytes);

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let url = format!("http://127.0.0.1:{port}/mcp");

        let config_path =
            std::env::temp_dir().join(format!("sigo-mcp-{}.json", Uuid::new_v4().simple()));
        let config_body = serde_json::json!({
            "mcpServers": {
                "sigo": {
                    "type": "http",
                    "url": url,
                    "headers": {
                        "Authorization": format!("Bearer {token}"),
                    }
                }
            }
        });
        write_private_json(&config_path, &config_body)?;

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let token_arc = Arc::new(token.clone());
        let tools_arc = Arc::new(tools);
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.wait_for(|&v| v) => break,
                    accept = listener.accept() => {
                        let Ok((stream, _)) = accept else { break };
                        let token_clone = Arc::clone(&token_arc);
                        let tools_clone = Arc::clone(&tools_arc);
                        tokio::spawn(async move {
                            let _ = handle_mcp_http_conn(stream, &token_clone, &tools_clone).await;
                        });
                    }
                }
            }
        });

        Ok(Self {
            url,
            token,
            config_path,
            shutdown_tx: Some(shutdown_tx),
            task: Some(task),
        })
    }

    async fn close(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        if let Some(task) = self.task.take() {
            task.abort();
            let _ = task.await;
        }
        let _ = fs::remove_file(&self.config_path);
    }
}

impl Drop for CliMcpBridge {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        if let Some(task) = self.task.take() {
            task.abort();
        }
        let _ = fs::remove_file(&self.config_path);
    }
}

fn write_private_json(path: &Path, value: &Value) -> std::io::Result<()> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(path)?;
    #[cfg(unix)]
    let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    let raw = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".to_owned());
    file.write_all(raw.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

async fn handle_mcp_http_conn(
    mut stream: tokio::net::TcpStream,
    expected_token: &str,
    tools: &[BrainToolSpec],
) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let header_end;
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > 2 * 1024 * 1024 {
            return Ok(());
        }
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
    }

    let (method, path, content_length, auth_header) = {
        let head = String::from_utf8_lossy(&buf[..header_end]);
        let mut lines = head.lines();
        let req_line = lines.next().unwrap_or("");
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_owned();
        let path = parts.next().unwrap_or("").to_owned();

        let mut content_length = 0usize;
        let mut auth_header = String::new();
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case("content-length") {
                    content_length = v.trim().parse::<usize>().unwrap_or(0);
                } else if k.eq_ignore_ascii_case("authorization") {
                    auth_header = v.trim().to_owned();
                }
            }
        }
        (method, path, content_length, auth_header)
    };
    if content_length > 1024 * 1024 {
        write_http_json(&mut stream, 400, &serde_json::json!({"error": "too_large"})).await?;
        return Ok(());
    }
    while buf.len() < header_end + content_length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }

    if path != "/mcp" {
        write_http_json(&mut stream, 404, &serde_json::json!({"error": "not_found"})).await?;
        return Ok(());
    }
    if auth_header != format!("Bearer {expected_token}") {
        write_http_json(
            &mut stream,
            401,
            &serde_json::json!({"error": "unauthorized"}),
        )
        .await?;
        return Ok(());
    }
    if method != "POST" {
        write_http_json(
            &mut stream,
            405,
            &serde_json::json!({"error": "method_not_allowed"}),
        )
        .await?;
        return Ok(());
    }

    let body_slice = &buf[header_end..buf.len().min(header_end + content_length)];
    let Ok(rpc) = serde_json::from_slice::<Value>(body_slice) else {
        write_http_json(
            &mut stream,
            400,
            &serde_json::json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}),
        )
        .await?;
        return Ok(());
    };
    let id = rpc.get("id").cloned().unwrap_or(Value::Null);
    let rpc_method = rpc.get("method").and_then(Value::as_str).unwrap_or("");

    let resp = match rpc_method {
        "initialize" => serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-03-26",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "sigo-bot-tools", "version": "1.0.0" }
            }
        }),
        "tools/list" => {
            let tool_list: Vec<Value> = tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "name": t.name,
                        "description": t.description,
                        "inputSchema": t.parameters,
                    })
                })
                .collect();
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tool_list }
            })
        }
        m if m.starts_with("notifications/") => {
            let raw = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            stream.write_all(raw.as_bytes()).await?;
            return Ok(());
        }
        _ => serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {rpc_method}") }
        }),
    };
    write_http_json(&mut stream, 200, &resp).await
}

async fn write_http_json(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    body: &Value,
) -> std::io::Result<()> {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(&payload).await?;
    Ok(())
}

/// Formats prompt text matching `packages/pi-brain-adapter/src/cli-subprocess-format.ts`.
pub fn format_prompt_payload(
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
                let call_id = msg.tool_call_id.as_deref().unwrap_or("");
                parts.push(format!("[ToolResult {name} ({call_id})]: {}", msg.text));
            }
        }
    }
    parts.join("\n\n")
}

fn is_default_model_placeholder(adapter: &str, model_id: &str) -> bool {
    let norm = model_id.trim().to_ascii_lowercase();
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
    model_id: &str,
    mode_delta: bool,
    cli_session_id: Option<&str>,
    mcp_config_path: Option<&Path>,
    prompt: &str,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder(adapter, model_id);
    if adapter == "claude-agent-sdk" {
        let mut args = vec![
            "--print".to_owned(),
            "--output-format".to_owned(),
            "stream-json".to_owned(),
            "--verbose".to_owned(),
            "--include-partial-messages".to_owned(),
            "--tools".to_owned(),
            String::new(),
            "--disallowedTools".to_owned(),
            DISABLED_NATIVE_TOOLS.to_owned(),
        ];
        if include_model {
            args.push("--model".to_owned());
            args.push(model_id.to_owned());
        }
        if let Some(cfg) = mcp_config_path {
            args.push("--strict-mcp-config".to_owned());
            args.push("--mcp-config".to_owned());
            args.push(cfg.to_string_lossy().into_owned());
        }
        if mode_delta && let Some(sid) = cli_session_id {
            args.push("--resume".to_owned());
            args.push(sid.to_owned());
        }
        return args;
    }

    if adapter == "codex-app-server" {
        if mode_delta && let Some(sid) = cli_session_id {
            let mut args = vec![
                "exec".to_owned(),
                "resume".to_owned(),
                "--json".to_owned(),
                "--skip-git-repo-check".to_owned(),
            ];
            if include_model {
                args.push("--model".to_owned());
                args.push(model_id.to_owned());
            }
            args.push(sid.to_owned());
            args.push("-".to_owned());
            return args;
        }
        let mut args = vec![
            "exec".to_owned(),
            "--json".to_owned(),
            "--skip-git-repo-check".to_owned(),
            "--sandbox".to_owned(),
            "read-only".to_owned(),
        ];
        if include_model {
            args.push("--model".to_owned());
            args.push(model_id.to_owned());
        }
        args.push("-".to_owned());
        return args;
    }

    let mut args = vec!["--output-format".to_owned(), "stream-json".to_owned()];
    if mode_delta && let Some(sid) = cli_session_id {
        args.push("--conversation".to_owned());
        args.push(sid.to_owned());
    }
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_owned());
    }
    args.push(format!("--print={prompt}"));
    args
}

fn agent_display_name(adapter: &str) -> &'static str {
    match adapter {
        "claude-agent-sdk" => "Claude Code",
        "codex-app-server" => "Codex",
        "antigravity-acp" => "Antigravity",
        _ => "The Bot model",
    }
}

fn agent_default_executable(adapter: &str) -> &'static str {
    match adapter {
        "claude-agent-sdk" => "claude",
        "codex-app-server" => "codex",
        "antigravity-acp" => "agy",
        _ => "agent",
    }
}

fn is_quota_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("quota exhausted")
        || lower.contains("quota exceeded")
        || lower.contains("insufficient_quota")
        || lower.contains("5-hour limit")
        || lower.contains("5 hour limit")
        || lower.contains("weekly limit")
        || lower.contains("usage limit")
}

/// Stateful decoder for Claude Code `--output-format stream-json --include-partial-messages`.
#[derive(Default)]
struct ClaudeStreamDecoder {
    active_message_id: Option<String>,
    streamed_text: HashMap<(String, usize), String>,
    complete_block_count: HashMap<String, usize>,
    open_tools: HashMap<String, String>,
}

impl ClaudeStreamDecoder {
    fn take_partial(&mut self, envelope: &Value) -> Option<ProviderStreamEvent> {
        let wire = envelope.get("event")?;
        let ev_type = wire.get("type").and_then(Value::as_str)?;
        if ev_type == "message_start" {
            if let Some(id) = wire
                .get("message")
                .and_then(|m| m.get("id"))
                .and_then(Value::as_str)
            {
                self.active_message_id = Some(id.to_owned());
            }
            return None;
        }
        let msg_id = envelope
            .get("api_message_id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| self.active_message_id.clone());

        if ev_type == "content_block_start" {
            let index = wire.get("index").and_then(Value::as_u64)? as usize;
            let block = wire.get("content_block")?;
            let block_type = block.get("type").and_then(Value::as_str)?;
            if block_type == "tool_use" {
                let id = block.get("id").and_then(Value::as_str)?.to_owned();
                let name = block.get("name").and_then(Value::as_str)?.to_owned();
                if self.open_tools.contains_key(&id) {
                    return None;
                }
                self.open_tools.insert(id.clone(), name.clone());
                return Some(ProviderStreamEvent::ToolStarted { id, name });
            }
            if block_type == "thinking" {
                return Some(ProviderStreamEvent::Thinking);
            }
            if block_type == "text" {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_deref(), index, text);
            }
        }
        if ev_type == "content_block_delta" {
            let index = wire.get("index").and_then(Value::as_u64)? as usize;
            let delta = wire.get("delta")?;
            if delta.get("type").and_then(Value::as_str) == Some("text_delta") {
                let text = delta.get("text").and_then(Value::as_str).unwrap_or("");
                return self.append_text(msg_id.as_deref(), index, text);
            }
        }
        None
    }

    fn append_text(
        &mut self,
        msg_id: Option<&str>,
        index: usize,
        delta: &str,
    ) -> Option<ProviderStreamEvent> {
        let id = msg_id?;
        if delta.is_empty() {
            return None;
        }
        let completed = self.complete_block_count.get(id).copied().unwrap_or(0);
        if index < completed {
            return None;
        }
        let entry = self
            .streamed_text
            .entry((id.to_owned(), index))
            .or_default();
        entry.push_str(delta);
        Some(ProviderStreamEvent::TextDelta(delta.to_owned()))
    }

    fn take_assistant(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
        let mut out = Vec::new();
        if let Some(text) = envelope.get("text").and_then(Value::as_str) {
            if !text.is_empty() {
                out.push(ProviderStreamEvent::TextDelta(text.to_owned()));
            }
            return out;
        }
        let Some(message) = envelope.get("message") else {
            return out;
        };
        let Some(content) = message.get("content").and_then(Value::as_array) else {
            return out;
        };
        let msg_id = message
            .get("id")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| self.active_message_id.clone());
        let start_index = msg_id
            .as_deref()
            .and_then(|id| self.complete_block_count.get(id).copied())
            .unwrap_or(0);
        if let Some(ref id) = msg_id {
            *self.complete_block_count.entry(id.clone()).or_insert(0) += content.len();
        }
        for (offset, block) in content.iter().enumerate() {
            if block.get("type").and_then(Value::as_str) != Some("text") {
                continue;
            }
            let Some(text) = block.get("text").and_then(Value::as_str) else {
                continue;
            };
            let index = start_index + offset;
            let prefix = msg_id
                .as_ref()
                .and_then(|id| self.streamed_text.remove(&(id.clone(), index)))
                .unwrap_or_default();
            if let Some(suffix) = text.strip_prefix(&prefix) {
                if !suffix.is_empty() {
                    out.push(ProviderStreamEvent::TextDelta(suffix.to_owned()));
                }
            } else if !text.is_empty() {
                out.push(ProviderStreamEvent::TextDelta(text.to_owned()));
            }
        }
        out
    }

    fn take_user(&mut self, envelope: &Value) -> Vec<ProviderStreamEvent> {
        let mut out = Vec::new();
        let Some(content) = envelope
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            return out;
        };
        for block in content {
            if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let Some(id) = block.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            if let Some(name) = self.open_tools.remove(id) {
                out.push(ProviderStreamEvent::ToolFinished {
                    id: id.to_owned(),
                    name,
                });
            }
        }
        out
    }

    fn finish_tools(&mut self) -> Vec<ProviderStreamEvent> {
        self.open_tools
            .drain()
            .map(|(id, name)| ProviderStreamEvent::ToolFinished { id, name })
            .collect()
    }
}

/// Runs one model generation step (CLI subprocess or direct HTTP SSE), streaming incremental
/// events to `event_tx` and honoring cooperative cancellation via `cancel_rx`.
pub async fn invoke_brain_provider(
    req: ProviderInvokeRequest,
    event_tx: mpsc::UnboundedSender<ProviderStreamEvent>,
    cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    match req.target.clone() {
        ResolvedBrainTarget::SubscriptionCli {
            adapter,
            executable_path,
            model_id,
            ..
        } => {
            invoke_cli_provider(
                &req,
                &adapter,
                &executable_path,
                &model_id,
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
        } => {
            invoke_http_provider(
                &req, &provider, &protocol, &base_url, &api_key, &model_id, event_tx, cancel_rx,
            )
            .await
        }
    }
}

async fn invoke_cli_provider(
    req: &ProviderInvokeRequest,
    adapter: &str,
    executable_path: &str,
    model_id: &str,
    event_tx: mpsc::UnboundedSender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let agent_name = agent_display_name(adapter).to_owned();
    let agent_label = Path::new(executable_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| agent_default_executable(adapter))
        .to_owned();

    let mcp_bridge = if !req.tools.is_empty() {
        CliMcpBridge::start(req.tools.clone()).await.ok()
    } else {
        None
    };

    let prompt = format_prompt_payload(req.mode_delta, &req.system_prompt, &req.messages);
    let args = build_cli_args(
        adapter,
        model_id,
        req.mode_delta,
        req.cli_session_id.as_deref(),
        mcp_bridge.as_ref().map(|b| b.config_path.as_path()),
        &prompt,
    );

    let mut env = login_shell_environment();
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
    if let Some(ref bridge) = mcp_bridge {
        env.insert("SIGO_MCP_URL".to_owned(), bridge.url.clone());
        env.insert("SIGO_MCP_TOKEN".to_owned(), bridge.token.clone());
        env.insert(
            "SIGO_MCP_CONFIG".to_owned(),
            bridge.config_path.to_string_lossy().into_owned(),
        );
    }

    let mut cmd = Command::new(executable_path);
    cmd.args(&args)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            if let Some(b) = mcp_bridge {
                b.close().await;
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

    let stderr_handle = child.stderr.take().map(|stderr| {
        tokio::spawn(async move {
            let mut buf = String::new();
            let mut reader = BufReader::new(stderr);
            let _ = reader.read_to_string(&mut buf).await;
            buf
        })
    });

    let stdout = child.stdout.take();
    let mut accumulated_text = String::new();
    let mut tool_calls: Vec<ModelToolCall> = Vec::new();
    let mut captured_session_id = req.cli_session_id.clone();
    let mut saw_first_event = false;
    let mut saw_claude_partial = false;
    let mut terminal_error: Option<(String, bool, Option<i64>)> = None;
    let mut terminal_done = false;
    let mut aborted = *cancel_rx.borrow();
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
            let read_res = tokio::select! {
                _ = cancel_rx.wait_for(|&v| v), if !aborted => {
                    aborted = true;
                    signal_child(child_pid, adapter);
                    break;
                }
                res = reader.read_until(b'\n', &mut line_buf) => res,
            };
            let n = match read_res {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => break,
            };
            if is_claude && n > MAX_CLAUDE_EVENT_BYTES {
                terminal_error = Some((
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
                        "Claude CLI produced an invalid or oversized stream event.".to_owned(),
                        false,
                        None,
                    ));
                    let _ = child.start_kill();
                    break;
                }
                saw_first_event = true;
                accumulated_text.push_str(trimmed);
                let _ = event_tx.send(ProviderStreamEvent::TextDelta(trimmed.to_owned()));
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
                captured_session_id = Some(sid.to_owned());
            }

            // Antigravity (`agy --output-format stream-json`) events.
            if let Some(agy_event) = obj.get("event").and_then(Value::as_str) {
                if agy_event == "step_update" {
                    if let Some(step) = obj.get("step_update")
                        && step.get("step_type").and_then(Value::as_str) == Some("agent_response")
                        && let Some(delta) = step.get("text_delta").and_then(Value::as_str)
                        && !delta.is_empty()
                    {
                        saw_first_event = true;
                        accumulated_text.push_str(delta);
                        let _ = event_tx.send(ProviderStreamEvent::TextDelta(delta.to_owned()));
                    }
                    continue;
                }
                if agy_event == "result" {
                    if let Some(res) = obj.get("result") {
                        if let Some(cid) = res.get("conversation_id").and_then(Value::as_str) {
                            captured_session_id = Some(cid.to_owned());
                        }
                        let status = res
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("SUCCESS");
                        if status != "SUCCESS" {
                            let msg = res
                                .get("error")
                                .or_else(|| res.get("response"))
                                .and_then(Value::as_str)
                                .unwrap_or("Antigravity CLI failed")
                                .to_owned();
                            let quota = is_quota_text(&msg);
                            terminal_error = Some((msg, quota, None));
                        } else {
                            if accumulated_text.is_empty()
                                && let Some(resp_text) = res.get("response").and_then(Value::as_str)
                                && !resp_text.is_empty()
                            {
                                saw_first_event = true;
                                accumulated_text.push_str(resp_text);
                                let _ = event_tx
                                    .send(ProviderStreamEvent::TextDelta(resp_text.to_owned()));
                            }
                            terminal_done = true;
                        }
                    }
                    continue;
                }
                if agy_event == "init" {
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
                    if let ProviderStreamEvent::TextDelta(ref d) = ev {
                        saw_first_event = true;
                        accumulated_text.push_str(d);
                    }
                    let _ = event_tx.send(ev);
                }
                continue;
            }
            if is_claude && ev_type == "user" {
                for ev in claude.take_user(&obj) {
                    let _ = event_tx.send(ev);
                }
                continue;
            }

            match ev_type {
                "text_delta" => {
                    if let Some(delta) = obj.get("delta").and_then(Value::as_str)
                        && !delta.is_empty()
                    {
                        saw_first_event = true;
                        accumulated_text.push_str(delta);
                        let _ = event_tx.send(ProviderStreamEvent::TextDelta(delta.to_owned()));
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
                        let quota = is_quota_text(&msg);
                        terminal_error = Some((msg, quota, None));
                        continue;
                    }
                    if is_claude {
                        for ev in claude.take_assistant(&obj) {
                            if let ProviderStreamEvent::TextDelta(ref d) = ev {
                                saw_first_event = true;
                                accumulated_text.push_str(d);
                            }
                            let _ = event_tx.send(ev);
                        }
                    } else if let Some(text) = extract_claude_assistant_text(&obj)
                        && !text.is_empty()
                    {
                        saw_first_event = true;
                        accumulated_text.push_str(&text);
                        let _ = event_tx.send(ProviderStreamEvent::TextDelta(text));
                    }
                }
                "item.completed" => {
                    if let Some(item) = obj.get("item")
                        && item.get("type").and_then(Value::as_str) == Some("agent_message")
                        && let Some(text) = item.get("text").and_then(Value::as_str)
                    {
                        saw_first_event = true;
                        accumulated_text.push_str(text);
                        let _ = event_tx.send(ProviderStreamEvent::TextDelta(text.to_owned()));
                    }
                }
                "tool_call" => {
                    if let (Some(id), Some(name)) = (
                        obj.get("id").and_then(Value::as_str),
                        obj.get("name").and_then(Value::as_str),
                    ) {
                        saw_first_event = true;
                        let arguments = obj
                            .get("arguments")
                            .cloned()
                            .filter(Value::is_object)
                            .unwrap_or_else(|| serde_json::json!({}));
                        tool_calls.push(ModelToolCall {
                            id: id.to_owned(),
                            name: name.to_owned(),
                            arguments,
                        });
                    }
                }
                "turn.completed" => {
                    terminal_done = true;
                }
                "turn.failed" => {
                    let msg = obj
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("Codex turn failed")
                        .to_owned();
                    let quota = is_quota_text(&msg);
                    terminal_error = Some((msg, quota, None));
                }
                "result" => {
                    if obj.get("is_error").and_then(Value::as_bool) == Some(true) {
                        let msg = obj
                            .get("result")
                            .and_then(Value::as_str)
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
                        let quota = is_quota_text(&msg);
                        terminal_error = Some((msg, quota, None));
                    } else {
                        if accumulated_text.is_empty()
                            && let Some(res_text) = obj.get("result").and_then(Value::as_str)
                            && !res_text.is_empty()
                        {
                            saw_first_event = true;
                            accumulated_text.push_str(res_text);
                            let _ =
                                event_tx.send(ProviderStreamEvent::TextDelta(res_text.to_owned()));
                        }
                        terminal_done = true;
                    }
                }
                "error" => {
                    let msg = obj
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("CLI provider error")
                        .to_owned();
                    let resets_at = obj.get("resetsAt").and_then(Value::as_i64);
                    let quota = is_quota_text(&msg);
                    terminal_error = Some((msg, quota, resets_at));
                }
                _ => {}
            }
        }
    }

    if is_claude {
        for ev in claude.finish_tools() {
            let _ = event_tx.send(ev);
        }
    }

    let status = match tokio::time::timeout(Duration::from_secs(3), child.wait()).await {
        Ok(Ok(s)) => Some(s),
        _ => {
            let _ = child.start_kill();
            child.wait().await.ok()
        }
    };

    let stderr_text = if let Some(h) = stderr_handle {
        h.await.unwrap_or_default()
    } else {
        String::new()
    };

    if let Some(b) = mcp_bridge {
        b.close().await;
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

    if let Some((msg, is_quota, resets_at)) = terminal_error {
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: if is_quota {
                "limit_reached".to_owned()
            } else {
                "model_error".to_owned()
            },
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
        let when = if saw_first_event {
            " mid-answer"
        } else {
            " before its first reply"
        };
        let quota = is_quota_text(&stderr_text);
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: if quota {
                "limit_reached".to_owned()
            } else {
                "process_exit".to_owned()
            },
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

    ProviderStepOutcome::Completed {
        text: accumulated_text,
        tool_calls,
        cli_session_id: captured_session_id,
    }
}

fn signal_child(pid: Option<u32>, adapter: &str) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        let sig = if adapter == "claude-agent-sdk" || adapter == "codex-app-server" {
            libc::SIGINT
        } else {
            libc::SIGTERM
        };
        // SAFETY: `pid` is a live child process spawned by this process.
        unsafe {
            libc::kill(pid as libc::pid_t, sig);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, adapter);
    }
}

fn extract_claude_assistant_text(obj: &Value) -> Option<String> {
    if let Some(t) = obj.get("text").and_then(Value::as_str) {
        return Some(t.to_owned());
    }
    let content = obj
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)?;
    let mut parts = String::new();
    for block in content {
        if block.get("type").and_then(Value::as_str) == Some("text")
            && let Some(t) = block.get("text").and_then(Value::as_str)
        {
            parts.push_str(t);
        }
    }
    (!parts.is_empty()).then_some(parts)
}

#[allow(clippy::too_many_arguments)]
async fn invoke_http_provider(
    req: &ProviderInvokeRequest,
    provider: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    model_id: &str,
    event_tx: mpsc::UnboundedSender<ProviderStreamEvent>,
    mut cancel_rx: watch::Receiver<bool>,
) -> ProviderStepOutcome {
    let client = match reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            return ProviderStepOutcome::Failed(ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: format!("Failed to initialize HTTP client: {err}"),
                agent_name: Some(provider.to_owned()),
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            });
        }
    };

    let trimmed_base = base_url.trim_end_matches('/');
    let is_anthropic = protocol == "anthropic-messages" || provider == "anthropic";

    let (url, request_builder) = if is_anthropic {
        let endpoint = if trimmed_base.ends_with("/v1") {
            format!("{trimmed_base}/messages")
        } else {
            format!("{trimmed_base}/v1/messages")
        };
        let msgs: Vec<Value> = req
            .messages
            .iter()
            .map(|m| {
                let role = if m.role == "assistant" {
                    "assistant"
                } else {
                    "user"
                };
                serde_json::json!({ "role": role, "content": m.text })
            })
            .collect();
        let body = serde_json::json!({
            "model": model_id,
            "max_tokens": 4096,
            "system": req.system_prompt,
            "messages": msgs,
        });
        let rb = client
            .post(&endpoint)
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body);
        (endpoint, rb)
    } else {
        let endpoint = if trimmed_base.ends_with("/chat/completions") {
            trimmed_base.to_owned()
        } else {
            format!("{trimmed_base}/chat/completions")
        };
        let mut msgs = Vec::new();
        if !req.system_prompt.is_empty() {
            msgs.push(serde_json::json!({ "role": "system", "content": req.system_prompt }));
        }
        for m in &req.messages {
            let role = if m.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            msgs.push(serde_json::json!({ "role": role, "content": m.text }));
        }
        let body = serde_json::json!({
            "model": model_id,
            "messages": msgs,
        });
        let rb = client.post(&endpoint).bearer_auth(api_key).json(&body);
        (endpoint, rb)
    };

    let response = tokio::select! {
        _ = cancel_rx.wait_for(|&v| v) => {
            return ProviderStepOutcome::Aborted { partial_text: String::new() };
        }
        res = request_builder.send() => match res {
            Ok(r) => r,
            Err(err) => {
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
    let body_text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let quota = status.as_u16() == 429 || is_quota_text(&body_text);
        return ProviderStepOutcome::Failed(ProviderFailure {
            failure_code: if quota {
                "limit_reached".to_owned()
            } else {
                "model_error".to_owned()
            },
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

    if !text.is_empty() {
        let _ = event_tx.send(ProviderStreamEvent::TextDelta(text.clone()));
    }

    ProviderStepOutcome::Completed {
        text,
        tool_calls: Vec::new(),
        cli_session_id: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_stream_decoder_does_not_duplicate_streamed_text() {
        let mut decoder = ClaudeStreamDecoder::default();
        assert!(
            decoder
                .take_partial(&serde_json::json!({
                    "type": "stream_event",
                    "event": { "type": "message_start", "message": { "id": "msg_1" } }
                }))
                .is_none()
        );
        let ev1 = decoder.take_partial(&serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Hello " } }
        }));
        assert!(matches!(ev1, Some(ProviderStreamEvent::TextDelta(ref s)) if s == "Hello "));
        let ev2 = decoder.take_partial(&serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "world" } }
        }));
        assert!(matches!(ev2, Some(ProviderStreamEvent::TextDelta(ref s)) if s == "world"));

        let assistant = decoder.take_assistant(&serde_json::json!({
            "type": "assistant",
            "message": { "id": "msg_1", "content": [{ "type": "text", "text": "Hello world" }] }
        }));
        assert!(assistant.is_empty());
    }
}

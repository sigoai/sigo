//! Ephemeral loopback HTTP JSON-RPC 2.0 MCP tool bridge for Coding plan subprocesses (ADR-0032).
//!
//! Binds exclusively to `127.0.0.1:0`, authenticates every request with a 32-byte CSPRNG Bearer
//! token verified in constant time, writes a `0600` temporary `--mcp-config` file for strict
//! isolation, and routes `tools/call` strictly to declared Sigo Bot / Connector tools.
use sigo_types::id::ToolCallId;

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinSet;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::turns::provider::BrainToolSpec;

/// The bridge as the command line programs know it.
pub(crate) const MCP_SERVER_NAME: &str = "sigo";
/// The environment variable with [`CliMcpBridge::token`].
pub(crate) const MCP_TOKEN_ENV: &str = "SIGO_MCP_TOKEN";

const MAX_MCP_HEADER_BYTES: usize = 64 * 1024;
const MAX_MCP_BODY_BYTES: usize = 1024 * 1024;

/// Result returned by executing a declared tool through `CliMcpBridge`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpToolCallResult {
    pub text: String,
    pub is_error: bool,
}

/// Async executor wired by `TurnEngine` to handle MCP `tools/call` invocations from CLI subprocesses.
pub(crate) trait McpToolExecutor: Send + Sync {
    fn execute<'a>(
        &'a self,
        call_id: &'a ToolCallId,
        name: &'a str,
        arguments: Value,
    ) -> BoxFuture<'a, McpToolCallResult>;
}

/// Fallback executor when a caller invokes the CLI provider without a live tool runtime.
struct UnavailableToolExecutor;

impl McpToolExecutor for UnavailableToolExecutor {
    fn execute<'a>(
        &'a self,
        _call_id: &'a ToolCallId,
        name: &'a str,
        _arguments: Value,
    ) -> BoxFuture<'a, McpToolCallResult> {
        let name = name.to_owned();
        Box::pin(async move {
            McpToolCallResult {
                text: format!("Tool \"{name}\" is unavailable on this runtime."),
                is_error: true,
            }
        })
    }
}

/// Ephemeral loopback MCP HTTP bridge handle (auto-cleans temp `0600` config on `close` or `Drop`).
pub(crate) struct CliMcpBridge {
    pub url: String,
    pub token: SecretString,
    pub config_path: PathBuf,
    shutdown_tx: Option<watch::Sender<bool>>,
    tasks: Arc<std::sync::Mutex<JoinSet<()>>>,
}

struct BridgeState {
    token: SecretString,
    tools: Vec<BrainToolSpec>,
    allowed_names: HashSet<String>,
    executor: Arc<dyn McpToolExecutor>,
    call_seq: AtomicU64,
}

impl CliMcpBridge {
    pub(crate) async fn start(
        tools: Vec<BrainToolSpec>,
        executor: Option<Arc<dyn McpToolExecutor>>,
    ) -> std::io::Result<Self> {
        let mut token_bytes = Zeroizing::new([0u8; 32]);
        let rng = SystemRandom::new();
        if rng.fill(token_bytes.as_mut_slice()).is_err() {
            let u1 = Uuid::new_v4();
            let u2 = Uuid::new_v4();
            for (slot, &byte) in token_bytes
                .iter_mut()
                .zip(u1.as_bytes().iter().chain(u2.as_bytes()))
            {
                *slot = byte;
            }
        }
        let token = SecretString::new(URL_SAFE_NO_PAD.encode(token_bytes.as_slice()));

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let url = format!("http://127.0.0.1:{port}/mcp");

        let config_path =
            std::env::temp_dir().join(format!("sigo-mcp-{}.json", Uuid::new_v4().simple()));
        let config_body = serde_json::json!({
            "mcpServers": {
                MCP_SERVER_NAME: {
                    "type": "http",
                    "url": url,
                    "headers": {
                        "Authorization": format!("Bearer {}", token.expose_secret()),
                    }
                }
            }
        });
        write_private_json(&config_path, &config_body)?;

        let allowed_names: HashSet<String> = tools.iter().map(|t| t.name.clone()).collect();
        let state = Arc::new(BridgeState {
            token: token.clone(),
            tools,
            allowed_names,
            executor: executor.unwrap_or_else(|| Arc::new(UnavailableToolExecutor)),
            call_seq: AtomicU64::new(0),
        });

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let tasks: Arc<std::sync::Mutex<JoinSet<()>>> =
            Arc::new(std::sync::Mutex::new(JoinSet::new()));
        {
            let tasks_for_accept = Arc::clone(&tasks);
            let mut set = tasks.lock_unpoisoned();
            set.spawn(async move {
                loop {
                    tokio::select! {
                        _ = shutdown_rx.wait_for(|&v| v) => break,
                        accept = listener.accept() => {
                            let Ok((stream, _)) = accept else { break };
                            let st = Arc::clone(&state);
                            tasks_for_accept.lock_unpoisoned().spawn(async move {
                                let _ = handle_mcp_http_conn(stream, st).await;
                            });
                        }
                    }
                }
            });
        }

        Ok(Self {
            url,
            token,
            config_path,
            shutdown_tx: Some(shutdown_tx),
            tasks,
        })
    }

    pub(crate) fn close(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        self.tasks.lock_unpoisoned().abort_all();
        let _ = fs::remove_file(&self.config_path);
    }
}

impl Drop for CliMcpBridge {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        self.tasks.lock_unpoisoned().abort_all();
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

/// Constant-time comparison to avoid timing side channels on Bearer tokens.
fn matches_bearer_token(auth_header: &str, expected_token: &str) -> bool {
    let Some(candidate) = auth_header.strip_prefix("Bearer ") else {
        return false;
    };
    let a = candidate.trim().as_bytes();
    let b = expected_token.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn handle_mcp_http_conn(
    mut stream: tokio::net::TcpStream,
    state: Arc<BridgeState>,
) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end;
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(chunk.get(..n).unwrap_or_default());
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > MAX_MCP_HEADER_BYTES {
            write_http_json(
                &mut stream,
                400,
                &serde_json::json!({"error": "headers_too_large"}),
            )
            .await?;
            return Ok(());
        }
    }

    let (method, path, content_length, auth_header) = {
        let head = String::from_utf8_lossy(buf.get(..header_end).unwrap_or_default());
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
                    v.trim().clone_into(&mut auth_header);
                }
            }
        }
        (method, path, content_length, auth_header)
    };

    if path != "/mcp" {
        write_http_json(&mut stream, 404, &serde_json::json!({"error": "not_found"})).await?;
        return Ok(());
    }
    if !matches_bearer_token(&auth_header, state.token.expose_secret()) {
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
    if content_length > MAX_MCP_BODY_BYTES {
        write_http_json(&mut stream, 400, &serde_json::json!({"error": "too_large"})).await?;
        return Ok(());
    }

    while buf.len() < header_end + content_length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(chunk.get(..n).unwrap_or_default());
        if buf.len() > header_end + MAX_MCP_BODY_BYTES {
            write_http_json(&mut stream, 400, &serde_json::json!({"error": "too_large"})).await?;
            return Ok(());
        }
    }

    let body_slice = buf
        .get(header_end..buf.len().min(header_end + content_length))
        .unwrap_or_default();
    let Ok(rpc) = serde_json::from_slice::<Value>(body_slice) else {
        write_http_json(
            &mut stream,
            400,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": "Parse error" }
            }),
        )
        .await?;
        return Ok(());
    };

    let Some(rpc_obj) = rpc.as_object() else {
        write_http_json(
            &mut stream,
            400,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32600, "message": "Invalid JSON-RPC request" }
            }),
        )
        .await?;
        return Ok(());
    };
    if rpc_obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || rpc_obj.get("method").and_then(Value::as_str).is_none()
    {
        write_http_json(
            &mut stream,
            400,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32600, "message": "Invalid JSON-RPC request" }
            }),
        )
        .await?;
        return Ok(());
    }

    let id = rpc_obj.get("id").cloned().unwrap_or(Value::Null);
    let rpc_method = rpc_obj
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();

    if rpc_method.starts_with("notifications/") {
        let raw = "HTTP/1.1 202 Accepted\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        stream.write_all(raw.as_bytes()).await?;
        return Ok(());
    }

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
            let tool_list: Vec<Value> = state
                .tools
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
        "tools/call" => {
            let params = rpc_obj.get("params").and_then(Value::as_object);
            let name = params
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if name.is_empty() || !state.allowed_names.contains(name) {
                let display = if name.is_empty() { "(missing)" } else { name };
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32601,
                        "message": format!("Tool \"{display}\" is not declared in Sigo's BotToolPack."),
                    }
                })
            } else {
                let args = params
                    .and_then(|p| p.get("arguments"))
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                let seq = state.call_seq.fetch_add(1, Ordering::Relaxed) + 1;
                let mut hex_buf = Uuid::encode_buffer();
                let hex = Uuid::new_v4().simple().encode_lower(&mut hex_buf);
                let call_id = format!("mcp_{seq}_{}", &hex[..8])
                    .parse()
                    .map_err(std::io::Error::other)?;
                let result = state.executor.execute(&call_id, name, args).await;
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": result.text }],
                        "isError": result.is_error,
                    }
                })
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    struct EchoExecutor;

    impl McpToolExecutor for EchoExecutor {
        fn execute<'a>(
            &'a self,
            call_id: &'a ToolCallId,
            name: &'a str,
            arguments: Value,
        ) -> BoxFuture<'a, McpToolCallResult> {
            let text = format!("{name}({call_id}): {arguments}");
            Box::pin(async move {
                McpToolCallResult {
                    text,
                    is_error: false,
                }
            })
        }
    }

    #[tokio::test]
    async fn mcp_bridge_enforces_bearer_auth_allowlist_and_executes_tools() {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let tools = vec![BrainToolSpec {
            name: "sigo_echo".to_owned(),
            description: "Echo arguments".to_owned(),
            parameters: serde_json::json!({"type": "object", "properties": {}}),
        }];
        let bridge = CliMcpBridge::start(tools, Some(Arc::new(EchoExecutor)))
            .await
            .expect("bridge starts");

        #[cfg(unix)]
        {
            let mode = fs::metadata(&bridge.config_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let client = reqwest::Client::new();

        // Missing auth -> 401
        let unauth = client
            .post(&bridge.url)
            .json(&serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

        // Wrong token -> 401
        let wrong = client
            .post(&bridge.url)
            .header("Authorization", "Bearer wrong-token")
            .json(&serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong.status().as_u16(), 401);

        // Valid tools/list
        let list_resp: Value = client
            .post(&bridge.url)
            .header(
                "Authorization",
                format!("Bearer {}", bridge.token.expose_secret()),
            )
            .json(&serde_json::json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            list_resp["result"]["tools"][0]["name"].as_str(),
            Some("sigo_echo")
        );

        // Undeclared tool -> -32601
        let denied_resp: Value = client
            .post(&bridge.url)
            .header(
                "Authorization",
                format!("Bearer {}", bridge.token.expose_secret()),
            )
            .json(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "Bash", "arguments": { "cmd": "rm -rf /" } }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(denied_resp["error"]["code"].as_i64(), Some(-32601));

        // Declared tool -> executes via McpToolExecutor
        let ok_resp: Value = client
            .post(&bridge.url)
            .header(
                "Authorization",
                format!("Bearer {}", bridge.token.expose_secret()),
            )
            .json(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "sigo_echo", "arguments": { "hello": "world" } }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ok_resp["result"]["isError"].as_bool(), Some(false));
        let text = ok_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("sigo_echo(mcp_1_"));
        assert!(text.contains("world"));

        let cfg_path = bridge.config_path.clone();
        bridge.close();
        assert!(!cfg_path.exists());
    }
}

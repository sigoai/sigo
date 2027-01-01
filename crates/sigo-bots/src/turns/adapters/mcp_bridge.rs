//! Loopback HTTP JSON-RPC 2.0 MCP tool bridge for one Coding plan subprocess (ADR-0032).
//!
//! Binds exclusively to `127.0.0.1:0`, authenticates every request with a 32-byte CSPRNG Bearer
//! token verified in constant time, writes a `0600` temporary `--mcp-config` file for strict
//! isolation, and routes `tools/call` strictly to declared Sigo Bot / Connector tools.
//!
//! The bridge lives as long as its process, and a process can serve many turns. A tool runs only for
//! the turn that is open when the CLI connects: none runs between two turns, and a call that is late
//! never reaches the turn after it.
use sigo_types::id::ToolCallId;

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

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
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::turns::provider::BrainToolSpec;

/// The bridge as the command line programs know it.
pub(crate) const MCP_SERVER_NAME: &str = "sigo";
/// The environment variable with [`CliMcpBridge::token`].
pub(crate) const MCP_TOKEN_ENV: &str = "SIGO_MCP_TOKEN";

const MAX_MCP_HEADER_BYTES: usize = 64 * 1024;
const MAX_MCP_BODY_BYTES: usize = 1024 * 1024;
/// How long a tool that runs when its turn is stopped may take to end, so that its result is known.
const LAST_CALL_LIMIT: Duration = Duration::from_secs(1);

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

/// Loopback MCP HTTP bridge handle. `Drop` ends it and removes its `0600` config.
pub(crate) struct CliMcpBridge {
    pub url: String,
    pub token: SecretString,
    /// Names the bridge and its token to a CLI that reads them from a file.
    pub config_path: Option<PathBuf>,
    port: u16,
    state: Arc<BridgeState>,
    shutdown_tx: Option<watch::Sender<bool>>,
    tasks: Arc<std::sync::Mutex<JoinSet<()>>>,
}

/// What runs the tools of one turn.
struct BridgeTurn {
    executor: Arc<dyn McpToolExecutor>,
    ran: AtomicBool,
    calls: TaskTracker,
    over: CancellationToken,
}

impl BridgeTurn {
    /// `None` when the turn is over before the tool has a result.
    async fn run(&self, id: &ToolCallId, name: &str, args: Value) -> Option<McpToolCallResult> {
        // Counted before the look, so that the end of the turn waits for this call or this call sees
        // that the turn is over.
        let _counted = self.calls.token();
        if self.calls.is_closed() {
            return None;
        }
        self.ran.store(true, Ordering::SeqCst);
        self.over
            .run_until_cancelled(self.executor.execute(id, name, args))
            .await
    }
}

struct BridgeState {
    token: SecretString,
    tools: Vec<BrainToolSpec>,
    allowed_names: HashSet<String>,
    turn: std::sync::Mutex<Option<Arc<BridgeTurn>>>,
    call_seq: AtomicU64,
}

impl CliMcpBridge {
    pub(crate) async fn start(
        tools: Vec<BrainToolSpec>,
        config_path: Option<PathBuf>,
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

        if let Some(path) = &config_path {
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
            write_private_json(path, &config_body)?;
        }

        let allowed_names: HashSet<String> = tools.iter().map(|t| t.name.clone()).collect();
        let state = Arc::new(BridgeState {
            token: token.clone(),
            tools,
            allowed_names,
            turn: std::sync::Mutex::default(),
            call_seq: AtomicU64::new(0),
        });

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let tasks: Arc<std::sync::Mutex<JoinSet<()>>> =
            Arc::new(std::sync::Mutex::new(JoinSet::new()));
        {
            let tasks_for_accept = Arc::clone(&tasks);
            let state = Arc::clone(&state);
            let mut set = tasks.lock_unpoisoned();
            set.spawn(async move {
                loop {
                    tokio::select! {
                        _ = shutdown_rx.wait_for(|&v| v) => break,
                        accept = listener.accept() => {
                            let Ok((stream, _)) = accept else { break };
                            let st = Arc::clone(&state);
                            let turn = state.turn.lock_unpoisoned().clone();
                            let mut tasks = tasks_for_accept.lock_unpoisoned();
                            while tasks.try_join_next().is_some() {}
                            tasks.spawn(async move {
                                let _ = handle_mcp_http_conn(stream, st, turn).await;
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
            port,
            state,
            shutdown_tx: Some(shutdown_tx),
            tasks,
        })
    }

    /// Opens a turn: until it is over, `executor` runs the tools that the CLI calls.
    pub(crate) async fn begin_turn(
        &self,
        executor: Option<Arc<dyn McpToolExecutor>>,
    ) -> std::io::Result<()> {
        // Connections are accepted in their order. Once this one has its answer, every connection that
        // was made before it is known to belong to no turn.
        let address = (std::net::Ipv4Addr::LOCALHOST, self.port);
        let mut last = TcpStream::connect(address).await?;
        last.write_all(b"GET / HTTP/1.1\r\n\r\n").await?;
        last.read_to_end(&mut Vec::new()).await?;
        *self.state.turn.lock_unpoisoned() = Some(Arc::new(BridgeTurn {
            executor: executor.unwrap_or_else(|| Arc::new(UnavailableToolExecutor)),
            ran: AtomicBool::new(false),
            calls: TaskTracker::new(),
            over: CancellationToken::new(),
        }));
        Ok(())
    }

    /// Whether a tool was called in the turn that is open.
    pub(crate) fn ran_tool(&self) -> bool {
        let turn = self.state.turn.lock_unpoisoned();
        turn.as_ref()
            .is_some_and(|turn| turn.ran.load(Ordering::SeqCst))
    }

    /// No tool starts from now on. One that runs gets a moment to end.
    pub(crate) async fn end_turn(&self) {
        let turn = self.state.turn.lock_unpoisoned().take();
        if let Some(turn) = turn {
            turn.calls.close();
            let _ = tokio::time::timeout(LAST_CALL_LIMIT, turn.calls.wait()).await;
            turn.over.cancel();
        }
    }
}

impl Drop for CliMcpBridge {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        self.tasks.lock_unpoisoned().abort_all();
        if let Some(path) = &self.config_path {
            let _ = fs::remove_file(path);
        }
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
    mut stream: TcpStream,
    state: Arc<BridgeState>,
    turn: Option<Arc<BridgeTurn>>,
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
                let result = match &turn {
                    Some(turn) => turn.run(&call_id, name, args).await,
                    None => None,
                };
                let result = result.unwrap_or_else(|| McpToolCallResult {
                    text: format!("\"{name}\" did not run: its turn is over."),
                    is_error: true,
                });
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

async fn write_http_json(stream: &mut TcpStream, status: u16, body: &Value) -> std::io::Result<()> {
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

    /// Never has a result.
    struct Stuck;

    impl McpToolExecutor for Stuck {
        fn execute<'a>(
            &'a self,
            _: &'a ToolCallId,
            _: &'a str,
            _: Value,
        ) -> BoxFuture<'a, McpToolCallResult> {
            Box::pin(std::future::pending())
        }
    }

    async fn echo_bridge() -> CliMcpBridge {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let tools = vec![BrainToolSpec {
            name: "sigo_echo".to_owned(),
            description: "Echo arguments".to_owned(),
            parameters: serde_json::json!({"type": "object", "properties": {}}),
        }];
        let config = std::env::temp_dir().join(format!("sigo-bridge-{}.json", Uuid::new_v4()));
        CliMcpBridge::start(tools, Some(config)).await.unwrap()
    }

    async fn post(bridge: &CliMcpBridge, token: Option<&str>, rpc: &Value) -> (u16, Value) {
        let mut request = reqwest::Client::new().post(&bridge.url).json(rpc);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let answer = request.send().await.unwrap();
        (answer.status().as_u16(), answer.json().await.unwrap())
    }

    async fn call(bridge: &CliMcpBridge, name: &str) -> Value {
        let params = serde_json::json!({ "name": name, "arguments": { "hello": "world" } });
        let rpc = serde_json::json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": params});
        post(bridge, Some(bridge.token.expose_secret()), &rpc)
            .await
            .1
    }

    #[tokio::test]
    async fn mcp_bridge_enforces_bearer_auth_allowlist_and_executes_tools() {
        let bridge = echo_bridge().await;
        bridge
            .begin_turn(Some(Arc::new(EchoExecutor)))
            .await
            .unwrap();

        #[cfg(unix)]
        {
            let mode = fs::metadata(bridge.config_path.as_ref().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let list = serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"});
        assert_eq!(post(&bridge, None, &list).await.0, 401);
        assert_eq!(post(&bridge, Some("wrong-token"), &list).await.0, 401);
        let (_, listed) = post(&bridge, Some(bridge.token.expose_secret()), &list).await;
        assert_eq!(
            listed["result"]["tools"][0]["name"].as_str(),
            Some("sigo_echo")
        );

        assert_eq!(
            call(&bridge, "Bash").await["error"]["code"].as_i64(),
            Some(-32601)
        );

        let answer = call(&bridge, "sigo_echo").await;
        assert_eq!(answer["result"]["isError"].as_bool(), Some(false));
        let text = answer["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("sigo_echo(mcp_1_"));
        assert!(text.contains("world"));

        let cfg_path = bridge.config_path.clone().unwrap();
        drop(bridge);
        assert!(!cfg_path.exists());
    }

    #[tokio::test]
    async fn a_tool_runs_only_for_the_turn_that_its_call_belongs_to() {
        let bridge = echo_bridge().await;
        let refused = |answer: &Value| {
            let text = answer["result"]["content"][0]["text"].as_str().unwrap();
            answer["result"]["isError"] == true && text.contains("its turn is over")
        };
        assert!(refused(&call(&bridge, "sigo_echo").await), "before a turn");

        bridge.begin_turn(Some(Arc::new(Stuck))).await.unwrap();
        // Its request is written only once the next turn runs.
        let mut late = TcpStream::connect(("127.0.0.1", bridge.port))
            .await
            .unwrap();
        let (running, ()) = tokio::join!(call(&bridge, "sigo_echo"), async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            bridge.end_turn().await;
        });
        assert!(refused(&running), "{running}");
        assert!(refused(&call(&bridge, "sigo_echo").await), "after a turn");

        bridge
            .begin_turn(Some(Arc::new(EchoExecutor)))
            .await
            .unwrap();
        let body =
            r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"sigo_echo"}}"#;
        let request = format!(
            "POST /mcp HTTP/1.1\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{body}",
            bridge.token.expose_secret(),
            body.len()
        );
        late.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        late.read_to_string(&mut answer).await.unwrap();
        assert!(answer.contains("its turn is over"), "{answer}");
        assert_eq!(
            call(&bridge, "sigo_echo").await["result"]["isError"],
            false,
            "the turn of today"
        );
    }
}

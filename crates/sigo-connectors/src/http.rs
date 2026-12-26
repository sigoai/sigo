//! Outbound HTTP client for remote MCP servers: JSON-RPC 2.0 over Streamable HTTP, with JSON and SSE
//! responses.
//!
//! Uses `reqwest` + `rustls` backed by `aws-lc-rs` and `webpki-roots` so no OS TLS frameworks
//! (`Security.framework` / `CoreFoundation`) are ever linked.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use reqwest::redirect::Policy;
use serde_json::{Value, json};
use thiserror::Error;
use url::Url;

use crate::mcp_manifest::McpLiveTool;

/// More pages than any real tool list has. A server that repeats its cursor must not loop forever.
const MAX_TOOL_PAGES: usize = 50;

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(30);

fn rustls_client_config() -> Result<Arc<rustls::ClientConfig>, rustls::Error> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, rustls::Error>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
            let mut root_store = rustls::RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let config = rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()?
                .with_root_certificates(root_store)
                .with_no_client_auth();
            Ok(Arc::new(config))
        })
        .clone()
}

/// Failure while building the shared connector HTTP client.
#[derive(Debug, Error)]
pub enum ConnectorClientError {
    #[error("failed to configure connector TLS: {0}")]
    Tls(#[from] rustls::Error),
    #[error("failed to build connector HTTP client: {0}")]
    Http(#[from] reqwest::Error),
}

#[derive(Debug, Error)]
pub(crate) enum ConnectorHttpError {
    #[error("{0}")]
    InvalidUrl(String),
    #[error("Upstream service rejected credentials (HTTP {status}): {message}")]
    AuthFailed { status: u16, message: String },
    #[error("{0}")]
    Upstream(String),
}

/// What a server answered when its tools were listed.
#[derive(Debug, Clone)]
pub(crate) struct McpListing {
    pub server_name: String,
    /// For the calls that follow, when the server keeps sessions.
    pub session_id: Option<String>,
    pub tools: Vec<McpLiveTool>,
}

#[derive(Debug, Clone)]
pub(crate) struct McpToolResult {
    pub text: String,
    pub data: Value,
}

/// Validates that a remote connector or MCP URL uses HTTPS or loopback HTTP (`127.0.0.1`,
/// `localhost`, `::1`) and carries no embedded credentials.
pub(crate) fn assert_allowed_connector_url(raw_url: &str) -> Result<Url, ConnectorHttpError> {
    let url = Url::parse(raw_url)
        .map_err(|_| ConnectorHttpError::InvalidUrl("Invalid connector URL.".to_owned()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ConnectorHttpError::InvalidUrl(
            "Connector URLs must not embed credentials.".to_owned(),
        ));
    }
    match url.scheme() {
        "https" => Ok(url),
        "http" => {
            let host = url.host_str().unwrap_or_default();
            if matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1") {
                Ok(url)
            } else {
                Err(ConnectorHttpError::InvalidUrl(
                    "Remote connector URLs must use HTTPS (or loopback HTTP for local testing)."
                        .to_owned(),
                ))
            }
        }
        _ => Err(ConnectorHttpError::InvalidUrl(
            "Remote connector URLs must use HTTPS (or loopback HTTP for local testing).".to_owned(),
        )),
    }
}

/// Shared outbound HTTP client for connectors and remote MCP servers.
#[derive(Clone)]
pub(crate) struct ConnectorHttpClient {
    http: reqwest::Client,
}

impl ConnectorHttpClient {
    pub(crate) fn new() -> Result<Self, ConnectorClientError> {
        let tls = (*rustls_client_config()?).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(DEFAULT_HTTP_TIMEOUT)
            .use_preconfigured_tls(tls)
            .build()?;
        Ok(Self { http })
    }

    /// Reads the server's name and every page of its tool list.
    pub(crate) async fn list_tools(
        &self,
        server_url: &str,
        token: Option<&str>,
    ) -> Result<McpListing, ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        let mut listing = McpListing {
            server_name: url.host_str().unwrap_or("mcp").to_owned(),
            session_id: None,
            tools: Vec::new(),
        };

        // Best-effort `initialize` handshake (some lightweight MCP endpoints skip initialize).
        let init_req = self.build_mcp_request(&url, token, None).json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "sigo-connectors", "version": "1.0.0" }
            }
        }));
        if let Ok(init_res) = init_req.send().await {
            listing.session_id = init_res
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            if init_res.status().is_success()
                && let Ok(init_json) = parse_mcp_json_or_sse(init_res).await
                && let Some(name) = init_json
                    .pointer("/result/serverInfo/name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                name.clone_into(&mut listing.server_name);
            }
        }

        let mut cursor: Option<String> = None;
        for _ in 0..MAX_TOOL_PAGES {
            let params = cursor
                .take()
                .map_or_else(|| json!({}), |cursor| json!({ "cursor": cursor }));
            let page = self
                .call_method(
                    &url,
                    token,
                    listing.session_id.as_deref(),
                    "tools/list",
                    &params,
                )
                .await?;
            listing.tools.extend(
                page.get("tools")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(live_tool),
            );
            cursor = page
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|cursor| !cursor.is_empty())
                .map(str::to_owned);
            if cursor.is_none() {
                return Ok(listing);
            }
        }
        Err(ConnectorHttpError::Upstream(format!(
            "MCP tools/list did not end after {MAX_TOOL_PAGES} pages."
        )))
    }

    /// Runs one tool (`tools/call`). `session_id` is the one that listing the tools returned.
    pub(crate) async fn call_tool(
        &self,
        server_url: &str,
        token: Option<&str>,
        session_id: Option<&str>,
        tool_name: &str,
        args: &Value,
    ) -> Result<McpToolResult, ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        let params = json!({ "name": tool_name, "arguments": args });
        let data = self
            .call_method(&url, token, session_id, "tools/call", &params)
            .await?;
        let text = data
            .get("content")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("text").and_then(Value::as_str))
                    .filter(|t| !t.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| data.to_string());
        Ok(McpToolResult { text, data })
    }

    /// Sends one JSON-RPC request and returns its `result`.
    async fn call_method(
        &self,
        url: &Url,
        token: Option<&str>,
        session_id: Option<&str>,
        method: &str,
        params: &Value,
    ) -> Result<Value, ConnectorHttpError> {
        let failed =
            |reason: &str| ConnectorHttpError::Upstream(format!("MCP {method} failed: {reason}"));
        let response = self
            .build_mcp_request(url, token, session_id)
            .json(&json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params }))
            .send()
            .await
            .map_err(|err| failed(&err.to_string()))?;
        let mut reply = parse_mcp_json_or_sse(response).await?;
        if let Some(message) = reply.pointer("/error/message").and_then(Value::as_str) {
            return Err(failed(message));
        }
        Ok(reply
            .get_mut("result")
            .map_or_else(|| json!({}), Value::take))
    }

    fn build_mcp_request(
        &self,
        url: &Url,
        token: Option<&str>,
        session_id: Option<&str>,
    ) -> reqwest::RequestBuilder {
        let mut req = self
            .http
            .post(url.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .header(CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(sid) = session_id {
            req = req.header("mcp-session-id", sid);
        }
        req
    }
}

fn live_tool(raw: &Value) -> Option<McpLiveTool> {
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())?;
    let hint = |pointer: &str| raw.pointer(pointer).and_then(Value::as_bool);
    Some(McpLiveTool {
        name: name.to_owned(),
        description: raw
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        input_schema: raw
            .get("inputSchema")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
        read_only_hint: hint("/annotations/readOnlyHint"),
        destructive_hint: hint("/annotations/destructiveHint"),
    })
}

/// Parses either a direct JSON-RPC response body or a Streamable HTTP SSE (`text/event-stream`)
/// body carrying `data: {...}` JSON-RPC frames.
async fn parse_mcp_json_or_sse(resp: reqwest::Response) -> Result<Value, ConnectorHttpError> {
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ConnectorHttpError::AuthFailed {
            status,
            message: format!("Upstream service rejected credentials (HTTP {status})."),
        });
    }
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        return Err(ConnectorHttpError::Upstream(format!(
            "Upstream HTTP {status}: {snippet}"
        )));
    }

    let is_sse = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/event-stream"));
    let body = resp
        .text()
        .await
        .map_err(|e| ConnectorHttpError::Upstream(format!("Failed reading MCP body: {e}")))?;

    if !is_sse {
        return serde_json::from_str(&body)
            .map_err(|e| ConnectorHttpError::Upstream(format!("Invalid MCP JSON response: {e}")));
    }

    // Streamable HTTP SSE: collect `data:` blocks per SSE event and return the last JSON-RPC reply.
    let mut last_rpc: Option<Value> = None;
    let mut data_lines: Vec<&str> = Vec::new();
    for line in body.lines().chain(std::iter::once("")) {
        if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        } else if line.trim().is_empty() && !data_lines.is_empty() {
            let chunk = data_lines.join("\n");
            data_lines.clear();
            if let Ok(val) = serde_json::from_str::<Value>(&chunk)
                && (val.get("result").is_some() || val.get("error").is_some())
            {
                last_rpc = Some(val);
            }
        }
    }
    last_rpc.ok_or_else(|| {
        ConnectorHttpError::Upstream("MCP SSE stream contained no JSON-RPC response.".to_owned())
    })
}

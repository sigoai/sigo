//! Outbound HTTP client for remote MCP servers: JSON-RPC 2.0 over Streamable HTTP, with JSON and SSE
//! responses.
//!
//! Uses `reqwest` + `rustls` backed by `aws-lc-rs` and `webpki-roots` so no OS TLS frameworks
//! (`Security.framework` / `CoreFoundation`) are ever linked.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT, WWW_AUTHENTICATE};
use reqwest::redirect::Policy;
use serde_json::{Value, json};
use sigo_types::id::McpSessionId;
use sigo_types::secret::SecretString;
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
pub enum ConnectorHttpError {
    #[error("{0}")]
    InvalidUrl(String),
    #[error("Invalid connector URL.")]
    MalformedUrl(#[source] url::ParseError),
    #[error("Upstream service rejected credentials (HTTP {status}): {message}")]
    AuthFailed { status: u16, message: String },
    #[error("{0}")]
    Upstream(String),
    /// A request that got no answer. The address may hold a query, so the error is made without it.
    #[error("The service did not answer: {0}")]
    NoAnswer(#[source] reqwest::Error),
    #[error("MCP {method} failed: {source}")]
    McpRequest {
        method: &'static str,
        #[source]
        source: reqwest::Error,
    },
    #[error("Invalid MCP JSON response: {0}")]
    InvalidMcpResponse(#[source] serde_json::Error),
}

impl ConnectorHttpError {
    /// Rejected on this computer before any request was sent, so it holds nothing from a service.
    pub(crate) fn is_local(&self) -> bool {
        matches!(self, Self::InvalidUrl(_) | Self::MalformedUrl(_))
    }
}

/// What a server answered when its tools were listed.
#[derive(Debug, Clone)]
pub(crate) struct McpListing {
    pub server_name: String,
    /// For the calls that follow.
    pub session: McpSession,
    pub tools: Vec<McpLiveTool>,
    /// The server said while it listed them that they are others by now.
    pub outdated: bool,
}

/// A server that was greeted. `id` is set when it keeps sessions.
#[derive(Debug, Clone)]
pub(crate) struct McpSession {
    id: Option<McpSessionId>,
}

/// What a server said when a session was opened.
struct Greeting {
    session: McpSession,
    server_name: Option<String>,
    tools_changed: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct McpToolResult {
    pub text: String,
    pub data: Value,
    /// The tool ran into an error, and `text` says which.
    pub is_error: bool,
    /// The server said beside an answer that its list of tools changed.
    pub tools_changed: bool,
}

/// One JSON-RPC message that answers a request, and what the server said on the way.
struct McpReply {
    message: Value,
    tools_changed: bool,
}

/// What a server sends when its list of tools changed.
const TOOLS_CHANGED: &str = "notifications/tools/list_changed";

/// Largest answer read from the endpoints of a sign-in. Metadata and tokens are a few kilobytes.
const MAX_SIGN_IN_REPLY_BYTES: usize = 256 * 1024;

/// Largest answer read from an MCP server. The longest known list of tools is 540 KB.
const MAX_MCP_REPLY_BYTES: usize = 16 * 1024 * 1024;

/// As much of the body of an HTTP error as could hold its first words.
const MAX_ERROR_BYTES: usize = 4 * 1024;

/// A tool that no server has. Calling it does nothing, but a server that asks who calls says so.
const NO_TOOL: &str = "sigo_sign_in_check";

/// What a server says when it answers `401` (RFC 6750, RFC 9728).
#[derive(Debug, Clone, Default)]
pub(crate) struct BearerChallenge {
    pub resource_metadata: Option<String>,
    pub scope: Option<String>,
}

impl BearerChallenge {
    /// `None` for an answer that is no `401`.
    fn of(response: &reqwest::Response) -> Option<Self> {
        if response.status().as_u16() != 401 {
            return None;
        }
        let header = response
            .headers()
            .get_all(WWW_AUTHENTICATE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .collect::<Vec<_>>()
            .join(", ");
        Some(Self {
            resource_metadata: auth_param(&header, "resource_metadata"),
            scope: auth_param(&header, "scope"),
        })
    }
}

/// What answers at an address that the owner entered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ServerProbe {
    /// An MCP server that takes this caller.
    Answers,
    /// `401`: it takes a caller who signs in, or not with this token.
    AsksForSignIn,
    /// `403`: it does not take this caller and does not say what would help.
    Forbids,
    /// Something else, such as a web page.
    NotMcp {
        web_page: bool,
    },
    /// Something that is out of order, with its HTTP status.
    Fails(u16),
    Unreachable,
}

/// An answer of a sign-in endpoint. `body` is null when it is not JSON.
#[derive(Debug, Clone)]
pub(crate) struct JsonReply {
    pub status: u16,
    pub body: Value,
}

impl JsonReply {
    /// Whether the endpoint said no. GitHub sends its OAuth errors with HTTP 200.
    pub(crate) fn is_refused(&self) -> bool {
        !(200..300).contains(&self.status) || self.body.get("error").is_some_and(Value::is_string)
    }
}

/// Validates that a remote connector or MCP URL uses HTTPS or loopback HTTP (`127.0.0.1`,
/// `localhost`, `::1`) and carries no embedded credentials.
pub(crate) fn assert_allowed_connector_url(raw_url: &str) -> Result<Url, ConnectorHttpError> {
    let url = Url::parse(raw_url).map_err(ConnectorHttpError::MalformedUrl)?;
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

    /// Finds out what is at `url`, before anything is asked of it.
    pub(crate) async fn probe(&self, url: &Url, token: Option<&str>) -> ServerProbe {
        let Ok(response) = self
            .build_mcp_request(url, token, None)
            .json(&initialize_request())
            .send()
            .await
        else {
            return ServerProbe::Unreachable;
        };
        let status = response.status().as_u16();
        match status {
            401 => return ServerProbe::AsksForSignIn,
            403 => return ServerProbe::Forbids,
            500.. => return ServerProbe::Fails(status),
            _ => {}
        }
        let web_page = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|kind| kind.to_ascii_lowercase().starts_with("text/html"));
        // A small server may know no `initialize` and still answer in JSON-RPC.
        let speaks_mcp = if response.status().is_success() {
            let reply = parse_mcp_json_or_sse(response).await.ok();
            reply.map(|reply| reply.message)
        } else {
            read_capped(response, MAX_SIGN_IN_REPLY_BYTES)
                .await
                .ok()
                .and_then(|body| serde_json::from_slice(&body).ok())
        }
        .is_some_and(|reply: Value| {
            reply.get("jsonrpc").is_some()
                && (reply.get("result").is_some() || reply.get("error").is_some())
        });
        if speaks_mcp {
            ServerProbe::Answers
        } else {
            ServerProbe::NotMcp { web_page }
        }
    }

    /// What the server says about signing in to a caller without a token, or `None` when it answers
    /// that caller. Some servers open the session or list their tools for everybody and ask who calls
    /// only then, so it goes as far as a call.
    pub(crate) async fn sign_in_challenge(
        &self,
        url: &Url,
    ) -> Result<Option<BearerChallenge>, ConnectorHttpError> {
        let opened = self
            .build_mcp_request(url, None, None)
            .json(&initialize_request())
            .send()
            .await
            .map_err(no_answer)?;
        if let Some(challenge) = BearerChallenge::of(&opened) {
            return Ok(Some(challenge));
        }
        let first_status = opened.status();
        let session_id = session_id_of(&opened);
        let session_id = session_id.as_ref();
        if let Some(session_id) = session_id {
            self.end_handshake(url, None, session_id).await;
        }
        let mut answers = first_status.is_success();
        for (method, params) in [
            ("tools/list", json!({})),
            ("tools/call", json!({ "name": NO_TOOL, "arguments": {} })),
        ] {
            let response = self
                .build_mcp_request(url, None, session_id)
                .json(&method_request(method, &params))
                .send()
                .await
                .map_err(no_answer)?;
            if let Some(challenge) = BearerChallenge::of(&response) {
                return Ok(Some(challenge));
            }
            answers |= response.status().is_success();
        }
        if answers {
            Ok(None)
        } else {
            Err(ConnectorHttpError::Upstream(format!(
                "The service answered with HTTP {}.",
                first_status.as_u16()
            )))
        }
    }

    /// Tells a server that keeps sessions that the handshake is over. It may refuse every request
    /// until then.
    async fn end_handshake(&self, url: &Url, token: Option<&str>, session_id: &McpSessionId) {
        let _ = self
            .build_mcp_request(url, token, Some(session_id))
            .json(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .send()
            .await;
    }

    pub(crate) async fn get_json(&self, url: &Url) -> Result<JsonReply, ConnectorHttpError> {
        read_json(self.http.get(url.clone())).await
    }

    /// Reads from the REST API of a service, which may refuse a caller without a `User-Agent`.
    pub(crate) async fn get_json_with_token(
        &self,
        url: &str,
        token: Option<&SecretString>,
    ) -> Result<Value, ConnectorHttpError> {
        let url = assert_allowed_connector_url(url)?;
        let mut request = self.http.get(url).header(USER_AGENT, "sigo");
        if let Some(token) = token {
            request = request.bearer_auth(token.expose_secret());
        }
        let JsonReply { status, body } = read_json(request).await?;
        match status {
            200 => Ok(body),
            401 | 403 => Err(ConnectorHttpError::AuthFailed {
                status,
                message: format!("The service refused the request (HTTP {status})."),
            }),
            _ => Err(ConnectorHttpError::Upstream(format!(
                "The service answered with HTTP {status}."
            ))),
        }
    }

    pub(crate) async fn post_json(
        &self,
        url: &str,
        body: &Value,
    ) -> Result<JsonReply, ConnectorHttpError> {
        let url = assert_allowed_connector_url(url)?;
        read_json(self.http.post(url).json(body)).await
    }

    /// Posts a form, with the client id and secret in the header when they are given. RFC 6749 wants
    /// both form-encoded there.
    pub(crate) async fn post_form(
        &self,
        url: &str,
        fields: &[(&str, &str)],
        basic: Option<(&str, &str)>,
    ) -> Result<JsonReply, ConnectorHttpError> {
        let url = assert_allowed_connector_url(url)?;
        let form = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields)
            .finish();
        let mut request = self
            .http
            .post(url)
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(form);
        if let Some((id, secret)) = basic {
            let encoded = |text: &str| {
                url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>()
            };
            request = request.basic_auth(encoded(id), Some(encoded(secret)));
        }
        read_json(request).await
    }

    /// Reads the server's name and every page of its tool list.
    pub(crate) async fn list_tools(
        &self,
        server_url: &str,
        token: Option<&str>,
    ) -> Result<McpListing, ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        // What the greeting says of a change is older than the list that follows.
        let Greeting {
            session,
            server_name,
            ..
        } = self.greet(&url, token).await;
        let mut listing = McpListing {
            server_name: server_name.unwrap_or_else(|| url.host_str().unwrap_or("mcp").to_owned()),
            session,
            tools: Vec::new(),
            outdated: false,
        };

        let mut cursor: Option<String> = None;
        for _ in 0..MAX_TOOL_PAGES {
            let params = cursor
                .take()
                .map_or_else(|| json!({}), |cursor| json!({ "cursor": cursor }));
            let McpReply {
                message: page,
                tools_changed,
            } = self
                .call_method(&url, token, &listing.session, "tools/list", &params)
                .await?;
            listing.outdated |= tools_changed;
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

    /// Opens a session, and reads what the server calls itself. Some small servers know no
    /// `initialize`, so what goes wrong here shows in the request that follows.
    async fn greet(&self, url: &Url, token: Option<&str>) -> Greeting {
        let greeting = self
            .build_mcp_request(url, token, None)
            .json(&initialize_request());
        let Ok(answer) = greeting.send().await else {
            return Greeting {
                session: McpSession { id: None },
                server_name: None,
                tools_changed: false,
            };
        };
        let id = session_id_of(&answer);
        let mut server_name = None;
        let mut tools_changed = false;
        if answer.status().is_success()
            && let Ok(reply) = parse_mcp_json_or_sse(answer).await
        {
            tools_changed = reply.tools_changed;
            server_name = reply
                .message
                .pointer("/result/serverInfo/name")
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty())
                .map(str::to_owned);
        }
        if let Some(id) = id.as_ref() {
            self.end_handshake(url, token, id).await;
        }
        Greeting {
            session: McpSession { id },
            server_name,
            tools_changed,
        }
    }

    /// Runs one tool (`tools/call`), in the session that listing the tools opened or in a new one.
    pub(crate) async fn call_tool(
        &self,
        server_url: &str,
        token: Option<&str>,
        session: Option<&McpSession>,
        tool_name: &str,
        args: &Value,
    ) -> Result<McpToolResult, ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        let params = json!({ "name": tool_name, "arguments": args });
        let greeting;
        let (session, changed_before) = if let Some(session) = session {
            (session, false)
        } else {
            greeting = self.greet(&url, token).await;
            (&greeting.session, greeting.tools_changed)
        };
        let McpReply {
            message: data,
            tools_changed,
        } = self
            .call_method(&url, token, session, "tools/call", &params)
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
        Ok(McpToolResult {
            text,
            is_error: data.get("isError").and_then(Value::as_bool) == Some(true),
            data,
            tools_changed: tools_changed || changed_before,
        })
    }

    /// Sends one JSON-RPC request. The message of the reply is its `result`.
    async fn call_method(
        &self,
        url: &Url,
        token: Option<&str>,
        session: &McpSession,
        method: &'static str,
        params: &Value,
    ) -> Result<McpReply, ConnectorHttpError> {
        let response = self
            .build_mcp_request(url, token, session.id.as_ref())
            .json(&method_request(method, params))
            .send()
            .await
            .map_err(|source| ConnectorHttpError::McpRequest { method, source })?;
        let mut reply = parse_mcp_json_or_sse(response).await?;
        if let Some(message) = reply
            .message
            .pointer("/error/message")
            .and_then(Value::as_str)
        {
            return Err(ConnectorHttpError::Upstream(format!(
                "MCP {method} failed: {message}"
            )));
        }
        reply.message = reply
            .message
            .get_mut("result")
            .map_or_else(|| json!({}), Value::take);
        Ok(reply)
    }

    fn build_mcp_request(
        &self,
        url: &Url,
        token: Option<&str>,
        session_id: Option<&McpSessionId>,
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
            req = req.header("mcp-session-id", sid.as_str());
        }
        req
    }
}

fn initialize_request() -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "sigo-connectors", "version": "1.0.0" }
        }
    })
}

fn method_request(method: &str, params: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params })
}

fn session_id_of(response: &reqwest::Response) -> Option<McpSessionId> {
    let id = response.headers().get("mcp-session-id")?;
    id.to_str().ok()?.parse().ok()
}

fn no_answer(error: reqwest::Error) -> ConnectorHttpError {
    ConnectorHttpError::NoAnswer(error.without_url())
}

async fn read_json(request: reqwest::RequestBuilder) -> Result<JsonReply, ConnectorHttpError> {
    let response = request
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(no_answer)?;
    Ok(JsonReply {
        status: response.status().as_u16(),
        body: serde_json::from_slice(&read_capped(response, MAX_SIGN_IN_REPLY_BYTES).await?)
            .unwrap_or_default(),
    })
}

/// Reads a body to its end, or refuses one that is longer than `limit`.
async fn read_capped(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, ConnectorHttpError> {
    let body = read_start(response, limit).await?;
    if body.len() > limit {
        return Err(ConnectorHttpError::Upstream(format!(
            "The service sent more than {} KB.",
            limit / 1024
        )));
    }
    Ok(body)
}

/// Reads a body until it ends or is longer than `limit`.
async fn read_start(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, ConnectorHttpError> {
    let mut body = Vec::new();
    while body.len() <= limit
        && let Some(chunk) = response.chunk().await.map_err(no_answer)?
    {
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// One parameter of a `WWW-Authenticate` header, quoted or not.
fn auth_param(header: &str, name: &str) -> Option<String> {
    let mut rest = header;
    while let Some((before, after)) = rest.split_once('=') {
        let (value, next) = match after.strip_prefix('"') {
            Some(quoted) => quoted.split_once('"')?,
            None => after.split_once([',', ' ']).unwrap_or((after, "")),
        };
        let key = before.rsplit([',', ' ']).next().unwrap_or(before);
        if key.eq_ignore_ascii_case(name) {
            return Some(value.to_owned());
        }
        rest = next;
    }
    None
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
async fn parse_mcp_json_or_sse(resp: reqwest::Response) -> Result<McpReply, ConnectorHttpError> {
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ConnectorHttpError::AuthFailed {
            status,
            message: format!("Upstream service rejected credentials (HTTP {status})."),
        });
    }
    if !resp.status().is_success() {
        let body = read_start(resp, MAX_ERROR_BYTES).await.unwrap_or_default();
        let snippet: String = String::from_utf8_lossy(&body).chars().take(240).collect();
        return Err(ConnectorHttpError::Upstream(format!(
            "Upstream HTTP {status}: {snippet}"
        )));
    }

    let is_sse = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/event-stream"));
    let body = read_capped(resp, MAX_MCP_REPLY_BYTES).await?;
    let body = String::from_utf8_lossy(&body);

    if !is_sse {
        let message =
            serde_json::from_str(&body).map_err(ConnectorHttpError::InvalidMcpResponse)?;
        return Ok(McpReply {
            message,
            tools_changed: false,
        });
    }

    // Streamable HTTP SSE: collect `data:` blocks per SSE event and return the last JSON-RPC reply.
    let mut last_rpc: Option<Value> = None;
    let mut tools_changed = false;
    let mut data_lines: Vec<&str> = Vec::new();
    for line in body.lines().chain(std::iter::once("")) {
        if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        } else if line.trim().is_empty() && !data_lines.is_empty() {
            let chunk = data_lines.join("\n");
            data_lines.clear();
            let Ok(val) = serde_json::from_str::<Value>(&chunk) else {
                continue;
            };
            if val.get("result").is_some() || val.get("error").is_some() {
                last_rpc = Some(val);
            } else if val.get("method").and_then(Value::as_str) == Some(TOOLS_CHANGED) {
                tools_changed = true;
            }
        }
    }
    let message = last_rpc.ok_or_else(|| {
        ConnectorHttpError::Upstream("MCP SSE stream contained no JSON-RPC response.".to_owned())
    })?;
    Ok(McpReply {
        message,
        tools_changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_challenge_is_read_with_and_without_quotes() {
        // As mcp.linear.app and mcp.vercel.com sent them on 2026-12-26.
        let linear = r#"Bearer realm="OAuth", resource_metadata="https://mcp.linear.app/.well-known/oauth-protected-resource/mcp", scope="read write""#;
        assert_eq!(
            auth_param(linear, "resource_metadata").as_deref(),
            Some("https://mcp.linear.app/.well-known/oauth-protected-resource/mcp")
        );
        assert_eq!(auth_param(linear, "scope").as_deref(), Some("read write"));
        let vercel = r#"Bearer error="invalid_token", error_description="No authorization provided", resource_metadata="https://mcp.vercel.com/.well-known/oauth-protected-resource""#;
        assert_eq!(auth_param(vercel, "scope"), None);
        assert_eq!(
            auth_param("Bearer scope=read, realm=x", "realm").as_deref(),
            Some("x")
        );
        assert_eq!(auth_param("Bearer realm=\"open", "scope"), None);
        assert_eq!(auth_param("Basic", "scope"), None);
    }
}

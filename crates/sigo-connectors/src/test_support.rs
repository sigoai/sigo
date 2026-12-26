//! A remote MCP service on this computer, for tests. It answers `initialize`, `tools/list` and
//! `tools/call`, can require a bearer token, and remembers the calls it got.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::catalog::{self, CatalogEntry};

/// What a request gets back: a JSON-RPC result, or the message of a JSON-RPC error.
#[derive(Debug, Clone)]
enum Reply<T> {
    Result(T),
    Error(String),
}

/// One tool of a [`FakeService`] and what calling it answers.
#[derive(Debug, Clone)]
pub struct FakeTool {
    definition: Value,
    reply: Reply<String>,
}

impl FakeTool {
    /// A tool the service marks read-only, which answers with `reply`.
    pub fn read(name: &str, reply: impl Into<String>) -> Self {
        Self::new(name, true, reply)
    }

    /// A tool the service does not mark read-only, which answers with `reply`.
    pub fn write(name: &str, reply: impl Into<String>) -> Self {
        Self::new(name, false, reply)
    }

    fn new(name: &str, read_only: bool, reply: impl Into<String>) -> Self {
        Self {
            definition: json!({
                "name": name,
                "description": format!("Runs {name}"),
                "inputSchema": { "type": "object", "properties": {} },
                "annotations": { "readOnlyHint": read_only }
            }),
            reply: Reply::Result(reply.into()),
        }
    }

    /// Replaces the description the service gives.
    pub fn described(mut self, description: &str) -> Self {
        self.definition["description"] = json!(description);
        self
    }

    /// Replaces the input schema the service gives.
    pub fn with_schema(mut self, schema: Value) -> Self {
        self.definition["inputSchema"] = schema;
        self
    }

    /// Makes every call of the tool fail with a JSON-RPC error.
    pub fn failing(mut self, message: impl Into<String>) -> Self {
        self.reply = Reply::Error(message.into());
        self
    }
}

/// A `tools/call` that a [`FakeService`] answered.
#[derive(Debug, Clone, PartialEq)]
pub struct FakeCall {
    pub token: Option<String>,
    pub tool: String,
    pub args: Value,
}

#[derive(Default)]
struct State {
    tools: Vec<FakeTool>,
    /// `None` takes every caller, with a token or without.
    tokens: Option<BTreeSet<String>>,
    page_size: Option<usize>,
    calls: Vec<FakeCall>,
}

/// A remote MCP service on a loopback port. It stops when dropped.
pub struct FakeService {
    url: String,
    state: Arc<Mutex<State>>,
    server: JoinHandle<()>,
}

impl Drop for FakeService {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl FakeService {
    /// Starts a service with `tools` that takes every caller.
    ///
    /// # Panics
    ///
    /// Panics when no loopback port can be opened.
    pub async fn start(tools: Vec<FakeTool>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a loopback port");
        let port = listener.local_addr().expect("a bound address").port();
        let state = Arc::new(Mutex::new(State {
            tools,
            ..State::default()
        }));
        let shared = Arc::clone(&state);
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve(stream, Arc::clone(&shared)));
            }
        });
        Self {
            url: format!("http://127.0.0.1:{port}/mcp"),
            state,
            server,
        }
    }

    /// Address of the MCP endpoint.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Answers `401` to every caller without one of these tokens.
    pub fn accept_only(&self, tokens: &[&str]) {
        self.state.lock_unpoisoned().tokens =
            Some(tokens.iter().map(|token| (*token).to_owned()).collect());
    }

    pub fn set_tools(&self, tools: Vec<FakeTool>) {
        self.state.lock_unpoisoned().tools = tools;
    }

    /// Lists the tools in pages of `size`.
    pub fn list_in_pages_of(&self, size: usize) {
        self.state.lock_unpoisoned().page_size = Some(size);
    }

    /// Every tool call so far, oldest first.
    pub fn calls(&self) -> Vec<FakeCall> {
        self.state.lock_unpoisoned().calls.clone()
    }
}

/// The catalog of this release with the servers of some entries moved to `servers`, by id.
pub fn catalog_at(servers: &[(&str, &FakeService)]) -> Vec<CatalogEntry> {
    let mut catalog = catalog::bundled();
    for entry in &mut catalog {
        if let Some((_, service)) = servers.iter().find(|(id, _)| *id == entry.id) {
            entry.server_url = Cow::Owned(service.url().to_owned());
        }
    }
    catalog
}

async fn serve(mut stream: TcpStream, state: Arc<Mutex<State>>) {
    let Some((token, body)) = read_request(&mut stream).await else {
        return;
    };
    let (status, reply) = answer(&state, token, &body);
    let _ = stream
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            )
            .as_bytes(),
        )
        .await;
}

/// The bearer token and the JSON body of one HTTP request.
async fn read_request(stream: &mut TcpStream) -> Option<(Option<String>, Value)> {
    let mut received = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&received[..end]).into_owned();
            let header = |name: &str| {
                head.lines().skip(1).find_map(|line| {
                    let (key, value) = line.split_once(':')?;
                    key.eq_ignore_ascii_case(name)
                        .then(|| value.trim().to_owned())
                })
            };
            let length: usize = header("content-length")
                .and_then(|length| length.parse().ok())
                .unwrap_or(0);
            let body = &received[end + 4..];
            if body.len() >= length {
                let token = header("authorization")
                    .and_then(|value| value.strip_prefix("Bearer ").map(ToOwned::to_owned));
                return Some((token, serde_json::from_slice(body).unwrap_or(Value::Null)));
            }
        }
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        received.extend_from_slice(&chunk[..read]);
    }
}

fn answer(state: &Mutex<State>, token: Option<String>, request: &Value) -> (&'static str, String) {
    let mut state = state.lock_unpoisoned();
    if let Some(tokens) = &state.tokens
        && !token.as_ref().is_some_and(|token| tokens.contains(token))
    {
        return (
            "401 Unauthorized",
            json!({ "error": "unauthorized" }).to_string(),
        );
    }
    let params = &request["params"];
    let outcome = match request["method"].as_str() {
        Some("initialize") => Reply::Result(json!({ "serverInfo": { "name": "Fake MCP" } })),
        Some("tools/list") => Reply::Result(list_page(&state, params)),
        Some("tools/call") => {
            let tool = params["name"].as_str().unwrap_or_default().to_owned();
            let reply = state
                .tools
                .iter()
                .find(|candidate| candidate.definition["name"] == tool.as_str())
                .map_or_else(
                    || Reply::Error("unknown tool".to_owned()),
                    |found| found.reply.clone(),
                );
            state.calls.push(FakeCall {
                token,
                tool,
                args: params["arguments"].clone(),
            });
            match reply {
                Reply::Result(text) => {
                    Reply::Result(json!({ "content": [{ "type": "text", "text": text }] }))
                }
                Reply::Error(message) => Reply::Error(message),
            }
        }
        _ => Reply::Error("unknown method".to_owned()),
    };
    let mut reply = json!({ "jsonrpc": "2.0", "id": request["id"] });
    match outcome {
        Reply::Result(result) => reply["result"] = result,
        Reply::Error(message) => reply["error"] = json!({ "code": -32603, "message": message }),
    }
    ("200 OK", reply.to_string())
}

fn list_page(state: &State, params: &Value) -> Value {
    let start: usize = params["cursor"]
        .as_str()
        .and_then(|cursor| cursor.parse().ok())
        .unwrap_or(0);
    let size = state.page_size.unwrap_or(usize::MAX);
    let tools: Vec<&Value> = state
        .tools
        .iter()
        .skip(start)
        .take(size)
        .map(|tool| &tool.definition)
        .collect();
    let next = start.saturating_add(size);
    if next < state.tools.len() {
        json!({ "tools": tools, "nextCursor": next.to_string() })
    } else {
        json!({ "tools": tools })
    }
}

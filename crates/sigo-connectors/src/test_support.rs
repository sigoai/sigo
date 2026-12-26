//! A remote MCP service on this computer, for tests. It answers `initialize`, `tools/list` and
//! `tools/call`, can require a bearer token or offer a sign-in, and remembers the calls it got.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::catalog::{self, CatalogEntry};

mod device;
mod sign_in;

use device::DeviceSignInServer;
pub use device::FakeCodeAnswer;
use sign_in::AuthorizationServer;
pub use sign_in::{FakeReturn, FakeSignIn};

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
    sign_in: Option<AuthorizationServer>,
    device: Option<DeviceSignInServer>,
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

    /// Answers `401` to every caller without a token that a sign-in here issued.
    pub fn offer_sign_in(&self, offer: FakeSignIn) {
        let origin = self.url.trim_end_matches("/mcp").to_owned();
        let mut state = self.state.lock_unpoisoned();
        state.tokens = Some(BTreeSet::new());
        state.sign_in = Some(AuthorizationServer::new(origin, offer));
    }

    /// Answers `401` to every caller without a token that a code entered here brought. A code lasts
    /// 899 seconds and may be asked about every 5.
    pub fn offer_device_sign_in(&self) {
        let mut state = self.state.lock_unpoisoned();
        state.tokens = Some(BTreeSet::new());
        state.device = Some(DeviceSignInServer::default());
    }

    /// What the service says about the newest code from now on.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_device_sign_in`].
    pub fn answer_code(&self, answer: FakeCodeAnswer) {
        let mut state = self.state.lock_unpoisoned();
        let device = state.device.as_mut();
        device.expect("`offer_device_sign_in` comes first").answer = answer;
    }

    /// Whether the owner installed the app, which GitHub asks apart from the sign-in. Installed
    /// unless said otherwise.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_device_sign_in`].
    pub fn install_app(&self, installed: bool) {
        let mut state = self.state.lock_unpoisoned();
        let device = state.device.as_mut();
        device
            .expect("`offer_device_sign_in` comes first")
            .not_installed = !installed;
    }

    /// How often somebody asked where the app is installed.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_device_sign_in`].
    pub fn installation_requests(&self) -> usize {
        let state = self.state.lock_unpoisoned();
        let device = state.device.as_ref();
        device.expect("`offer_device_sign_in` comes first").looks
    }

    /// The form of every request for a code or its token, oldest first.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_device_sign_in`].
    pub fn device_requests(&self) -> Vec<BTreeMap<String, String>> {
        let state = self.state.lock_unpoisoned();
        let device = state.device.as_ref();
        device
            .expect("`offer_device_sign_in` comes first")
            .requests
            .clone()
    }

    fn with_sign_in<T>(&self, run: impl FnOnce(&mut AuthorizationServer) -> T) -> T {
        let mut state = self.state.lock_unpoisoned();
        run(state.sign_in.as_mut().expect("`offer_sign_in` comes first"))
    }

    /// The owner signs in on the page at `authorize_url` and allows Sigo.
    ///
    /// # Panics
    ///
    /// Panics when the request is not one that a server would show a page for.
    pub fn allow(&self, authorize_url: &str) -> FakeReturn {
        self.with_sign_in(|server| server.allow(authorize_url))
    }

    /// Every client that registered itself, as it described itself.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn registrations(&self) -> Vec<Value> {
        self.with_sign_in(|server| server.registrations.clone())
    }

    /// The form of every request to the token endpoint.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn token_requests(&self) -> Vec<BTreeMap<String, String>> {
        self.with_sign_in(|server| server.token_requests.clone())
    }

    /// Forgets every client that registered, as a service that cleans up does.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn forget_clients(&self) {
        self.with_sign_in(AuthorizationServer::forget_clients);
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
            entry.move_to(service.url());
        }
    }
    catalog
}

struct HttpRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

struct HttpReply {
    status: &'static str,
    challenge: Option<String>,
    body: String,
}

impl HttpReply {
    fn ok(body: &Value) -> Self {
        Self {
            status: "200 OK",
            challenge: None,
            body: body.to_string(),
        }
    }

    fn error(status: &'static str, code: &str) -> Self {
        Self {
            status,
            ..Self::ok(&json!({ "error": code }))
        }
    }
}

async fn serve(mut stream: TcpStream, state: Arc<Mutex<State>>) {
    let Some(request) = read_request(&mut stream).await else {
        return;
    };
    let HttpReply {
        status,
        challenge,
        body,
    } = answer(&state, &request);
    let challenge = challenge.map_or_else(String::new, |challenge| {
        format!("WWW-Authenticate: {challenge}\r\n")
    });
    let _ = stream
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{challenge}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await;
}

async fn read_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut received = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&received[..end]).into_owned();
            let mut lines = head.lines();
            let mut first = lines.next()?.split(' ');
            let mut request = HttpRequest {
                method: first.next()?.to_owned(),
                path: first.next()?.split('?').next()?.to_owned(),
                headers: lines
                    .filter_map(|line| line.split_once(':'))
                    .map(|(key, value)| (key.to_owned(), value.trim().to_owned()))
                    .collect(),
                body: Vec::new(),
            };
            let length: usize = request
                .header("content-length")
                .and_then(|length| length.parse().ok())
                .unwrap_or(0);
            let body = &received[end + 4..];
            if body.len() >= length {
                body.clone_into(&mut request.body);
                return Some(request);
            }
        }
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        received.extend_from_slice(&chunk[..read]);
    }
}

fn answer(state: &Mutex<State>, request: &HttpRequest) -> HttpReply {
    let mut state = state.lock_unpoisoned();
    let state = &mut *state;
    if request.path != "/mcp"
        && let Some(device) = &mut state.device
    {
        return device.answer(request, state.tokens.get_or_insert_default());
    }
    if request.path != "/mcp"
        && let Some(sign_in) = &mut state.sign_in
    {
        return sign_in.answer(request, state.tokens.get_or_insert_default());
    }
    let token = request
        .header("authorization")
        .and_then(|value| value.strip_prefix("Bearer ").map(ToOwned::to_owned));
    if let Some(tokens) = &state.tokens
        && !token.as_ref().is_some_and(|token| tokens.contains(token))
    {
        return HttpReply {
            challenge: state.sign_in.as_ref().map(AuthorizationServer::challenge),
            ..HttpReply::error("401 Unauthorized", "unauthorized")
        };
    }
    let request: Value = serde_json::from_slice(&request.body).unwrap_or_default();
    let params = &request["params"];
    let outcome = match request["method"].as_str() {
        Some("initialize") => Reply::Result(json!({ "serverInfo": { "name": "Fake MCP" } })),
        Some("tools/list") => Reply::Result(list_page(state, params)),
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
    HttpReply::ok(&reply)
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

//! A remote MCP service on this computer, for tests. It answers `initialize`, `tools/list` and
//! `tools/call`, can require a bearer token or offer a sign-in, and remembers the calls it got.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, watch};
use tokio::task::JoinHandle;

use crate::catalog::{self, CatalogEntry};

mod device;
mod sign_in;

use device::DeviceSignInServer;
pub use device::FakeCodeAnswer;
use sign_in::AuthorizationServer;
pub use sign_in::{FakeOutage, FakeReturn, FakeSignIn};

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
    /// The whole result of `tools/call`.
    reply: Reply<Value>,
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
            reply: Reply::Result(json!({ "content": [{ "type": "text", "text": reply.into() }] })),
        }
    }

    /// Says `structuredContent: null` beside the text, as Vercel does.
    pub fn with_null_structure(mut self) -> Self {
        if let Reply::Result(result) = &mut self.reply {
            result["structuredContent"] = Value::Null;
        }
        self
    }

    /// Marks what every call of the tool answers as an error of the tool.
    pub fn with_error_mark(mut self) -> Self {
        if let Reply::Result(result) = &mut self.reply {
            result["isError"] = json!(true);
        }
        self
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

/// What a [`FakeService`] answers to a caller without a token, when it does not take every caller.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FakeGuard {
    /// Nothing.
    #[default]
    Everything,
    /// `initialize`, and no more.
    Tools,
    /// All but a call.
    Calls,
    /// All but a call of a tool it has. It looks for the tool before it asks who calls.
    KnownTools,
}

impl FakeGuard {
    fn covers(self, method: &str, has_tool: impl FnOnce() -> bool) -> bool {
        match self {
            Self::Everything => true,
            Self::Tools => method.starts_with("tools/"),
            Self::Calls => method == "tools/call",
            Self::KnownTools => method == "tools/call" && has_tool(),
        }
    }
}

/// One request that is held on its way.
struct Hold {
    /// Its JSON-RPC method, or its path outside the MCP endpoint.
    what: &'static str,
    arrived: Arc<Notify>,
    released: Arc<Notify>,
}

#[derive(Default)]
struct State {
    name: Option<&'static str>,
    tools: Vec<FakeTool>,
    /// `None` takes every caller, with a token or without.
    tokens: Option<BTreeSet<String>>,
    guard: FakeGuard,
    hold: Option<Hold>,
    page_size: Option<usize>,
    calls: Vec<FakeCall>,
    lists: usize,
    /// The method whose next answer says that the tools changed.
    announce: Option<&'static str>,
    sign_in: Option<AuthorizationServer>,
    device: Option<DeviceSignInServer>,
    /// Answers every request with this status, content type and body instead.
    only: Option<(&'static str, &'static str, &'static str)>,
    /// The status that every tool call gets.
    refusal: Option<&'static str>,
    paused: watch::Sender<bool>,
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

    /// Changes the name that the service gives itself.
    pub fn call_itself(&self, name: &'static str) {
        self.state.lock_unpoisoned().name = Some(name);
    }

    /// Lets callers without a token do what `guard` leaves open.
    pub fn guard_only(&self, guard: FakeGuard) {
        self.state.lock_unpoisoned().guard = guard;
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

    /// The owner removes Sigo in the settings of the service: no token works, and no refresh.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_device_sign_in`].
    pub fn remove_app(&self) {
        self.end_access_tokens();
        let mut state = self.state.lock_unpoisoned();
        let device = state.device.as_mut();
        device
            .expect("`offer_device_sign_in` comes first")
            .end_sign_ins();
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

    /// Is no MCP server: answers every request with this status line, content type and body.
    pub fn answer_only(
        &self,
        status: &'static str,
        content_type: &'static str,
        body: &'static str,
    ) {
        self.state.lock_unpoisoned().only = Some((status, content_type, body));
    }

    /// The form of every refresh.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn refreshes(&self) -> Vec<BTreeMap<String, String>> {
        let mut requests = self.token_requests();
        requests.retain(|form| {
            form.get("grant_type")
                .is_some_and(|kind| kind == "refresh_token")
        });
        requests
    }

    /// The form of every request to revoke a token.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn revocations(&self) -> Vec<BTreeMap<String, String>> {
        self.with_sign_in(|server| server.revocations.clone())
    }

    /// Ends every access token before its time. A refresh still brings a new one.
    pub fn end_access_tokens(&self) {
        self.accept_only(&[]);
    }

    /// Ends every sign-in: a refresh is answered with `invalid_grant`.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn end_sign_ins(&self) {
        self.end_access_tokens();
        self.with_sign_in(AuthorizationServer::end_sign_ins);
    }

    /// Makes the token endpoint fail, or work again.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn break_token_endpoint(&self, outage: Option<FakeOutage>) {
        self.with_sign_in(|server| server.token_outage = outage);
    }

    /// Makes the revocation endpoint fail, or work again.
    ///
    /// # Panics
    ///
    /// Panics without [`Self::offer_sign_in`].
    pub fn break_revocation(&self, outage: Option<FakeOutage>) {
        self.with_sign_in(|server| server.revocation_outage = outage);
    }

    /// Answers every tool call with this status, such as `403 Forbidden`.
    pub fn refuse_calls(&self, status: &'static str) {
        self.state.lock_unpoisoned().refusal = Some(status);
    }

    /// Holds every tool call that arrives, before its token is looked at.
    pub fn pause_calls(&self) {
        self.state.lock_unpoisoned().paused.send_replace(true);
    }

    pub fn resume_calls(&self) {
        self.state.lock_unpoisoned().paused.send_replace(false);
    }

    /// Waits until `count` tool calls are held.
    pub async fn held_calls(&self, count: usize) {
        while self.state.lock_unpoisoned().paused.receiver_count() < count {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    }

    /// Holds the next request of this kind, before anything is looked at: a JSON-RPC method, or the
    /// path of a request outside the MCP endpoint. The ones after it pass.
    pub fn hold_next(&self, what: &'static str) -> HeldRequest {
        let (arrived, released) = (Arc::default(), Arc::default());
        let held = HeldRequest {
            arrived: Arc::clone(&arrived),
            released: Arc::clone(&released),
        };
        self.state.lock_unpoisoned().hold = Some(Hold {
            what,
            arrived,
            released,
        });
        held
    }

    pub fn set_tools(&self, tools: Vec<FakeTool>) {
        self.state.lock_unpoisoned().tools = tools;
    }

    /// Lists the tools in pages of `size`.
    pub fn list_in_pages_of(&self, size: usize) {
        self.state.lock_unpoisoned().page_size = Some(size);
    }

    /// How often somebody asked for the tools. A list in pages counts once.
    pub fn lists(&self) -> usize {
        self.state.lock_unpoisoned().lists
    }

    /// Says beside the answer to the next call that the list of tools changed.
    pub fn announce_change(&self) {
        self.state.lock_unpoisoned().announce = Some("tools/call");
    }

    /// Says it beside the answer to the next greeting.
    pub fn announce_change_in_greeting(&self) {
        self.state.lock_unpoisoned().announce = Some("initialize");
    }

    /// Every call of a tool that the service has, oldest first.
    pub fn calls(&self) -> Vec<FakeCall> {
        self.state.lock_unpoisoned().calls.clone()
    }
}

/// A request that a [`FakeService`] holds.
pub struct HeldRequest {
    arrived: Arc<Notify>,
    released: Arc<Notify>,
}

impl HeldRequest {
    /// Waits until the request is there.
    pub async fn arrived(&self) {
        self.arrived.notified().await;
    }

    /// Lets the service answer it.
    pub fn release(&self) {
        self.released.notify_one();
    }
}

/// The catalog of this release with the servers of some entries moved to `servers`, by id.
pub fn catalog_at(servers: &[(&str, &FakeService)]) -> Vec<CatalogEntry> {
    let mut catalog = catalog::bundled();
    for entry in &mut catalog {
        if let Some((_, service)) = servers.iter().find(|(id, _)| *id == entry.id.as_str()) {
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

enum HttpReply {
    Answer {
        status: &'static str,
        challenge: Option<String>,
        content_type: &'static str,
        body: String,
    },
    /// The connection closes without an answer.
    Closed,
    /// The connection stays open without an answer.
    Hanging,
}

impl HttpReply {
    fn with(status: &'static str, body: &Value) -> Self {
        Self::Answer {
            status,
            challenge: None,
            content_type: "application/json",
            body: body.to_string(),
        }
    }

    fn ok(body: &Value) -> Self {
        Self::with("200 OK", body)
    }

    fn error(status: &'static str, code: &str) -> Self {
        Self::with(status, &json!({ "error": code }))
    }
}

async fn serve(mut stream: TcpStream, state: Arc<Mutex<State>>) {
    let Some(request) = read_request(&mut stream).await else {
        return;
    };
    if is_tool_call(&request) {
        let mut paused = state.lock_unpoisoned().paused.subscribe();
        let _ = paused.wait_for(|paused| !paused).await;
    }
    let kind = method_of(&request).unwrap_or_else(|| request.path.clone());
    let hold = {
        let hold = &mut state.lock_unpoisoned().hold;
        hold.take_if(|hold| hold.what == kind)
    };
    if let Some(hold) = hold {
        hold.arrived.notify_one();
        hold.released.notified().await;
    }
    let (status, challenge, content_type, body) = match answer(&state, &request) {
        HttpReply::Answer {
            status,
            challenge,
            content_type,
            body,
        } => (status, challenge, content_type, body),
        HttpReply::Closed => return,
        HttpReply::Hanging => std::future::pending().await,
    };
    let challenge = challenge.map_or_else(String::new, |challenge| {
        format!("WWW-Authenticate: {challenge}\r\n")
    });
    let _ = stream
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\n{challenge}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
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

fn method_of(request: &HttpRequest) -> Option<String> {
    let message: Value = serde_json::from_slice(&request.body).ok()?;
    message["method"].as_str().map(ToOwned::to_owned)
}

fn is_tool_call(request: &HttpRequest) -> bool {
    method_of(request).as_deref() == Some("tools/call")
}

fn answer(state: &Mutex<State>, request: &HttpRequest) -> HttpReply {
    let mut state = state.lock_unpoisoned();
    let state = &mut *state;
    if let Some((status, content_type, body)) = state.only {
        return HttpReply::Answer {
            status,
            challenge: None,
            content_type,
            body: body.to_owned(),
        };
    }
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
    let message: Value = serde_json::from_slice(&request.body).unwrap_or_default();
    let called = message["params"]["name"].as_str().unwrap_or_default();
    let has_tool = || {
        let mut tools = state.tools.iter();
        tools.any(|tool| tool.definition["name"] == called)
    };
    if let Some(tokens) = &state.tokens
        && state
            .guard
            .covers(message["method"].as_str().unwrap_or_default(), has_tool)
        && !token.as_ref().is_some_and(|token| tokens.contains(token))
    {
        return HttpReply::Answer {
            status: "401 Unauthorized",
            challenge: state.sign_in.as_ref().map(AuthorizationServer::challenge),
            content_type: "application/json",
            body: json!({ "error": "unauthorized" }).to_string(),
        };
    }
    if let Some(status) = state.refusal
        && is_tool_call(request)
    {
        return HttpReply::error(status, "insufficient_scope");
    }
    let params = &message["params"];
    let outcome = match message["method"].as_str() {
        Some("initialize") => {
            Reply::Result(json!({ "serverInfo": { "name": state.name.unwrap_or("Fake MCP") } }))
        }
        Some("tools/list") => {
            state.lists += usize::from(params["cursor"].is_null());
            Reply::Result(list_page(state, params))
        }
        Some("tools/call") => {
            let tool = params["name"].as_str().unwrap_or_default().to_owned();
            let found = state
                .tools
                .iter()
                .find(|candidate| candidate.definition["name"] == tool.as_str())
                .map(|found| found.reply.clone());
            if found.is_some() {
                state.calls.push(FakeCall {
                    token,
                    tool,
                    args: params["arguments"].clone(),
                });
            }
            found.unwrap_or_else(|| Reply::Error("unknown tool".to_owned()))
        }
        _ => Reply::Error("unknown method".to_owned()),
    };
    let mut reply = json!({ "jsonrpc": "2.0", "id": message["id"] });
    match outcome {
        Reply::Result(result) => reply["result"] = result,
        Reply::Error(message) => reply["error"] = json!({ "code": -32603, "message": message }),
    }
    let announced = state.announce.take_if(|at| message["method"] == *at);
    if announced.is_some() {
        let changed = json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" });
        return HttpReply::Answer {
            status: "200 OK",
            challenge: None,
            content_type: "text/event-stream",
            body: format!("data: {changed}\n\ndata: {reply}\n\n"),
        };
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

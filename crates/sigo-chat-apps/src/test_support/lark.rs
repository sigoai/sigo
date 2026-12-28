//! Loopback Lark: the HTTP API and the long connection on one port, with every fault that the real
//! one can produce.
//!
//! As on Lark, an event stays until it is confirmed, and nothing that was missed comes by itself
//! when a client connects again: it comes with the next repeat, which here is
//! [`FakeLark::repeat_unconfirmed`].

use std::{collections::VecDeque, net::SocketAddr, sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{Mutex, mpsc, oneshot},
};
use tokio_tungstenite::{accept_async, tungstenite::Message};

use super::{Boundary, Checkpoints};
use crate::lark::Frame;

pub const APP_ID: &str = "cli_fixture";
pub const APP_SECRET: &str = "fixture-lark-app-secret-0123456789";
pub const NEW_APP_SECRET: &str = "fixture-lark-replacement-secret";
const ACCESS_TOKEN: &str = "t-fixture-lark-access-token";
/// Part of every connection address, like the real one's ticket.
const TICKET: &str = "fixture-lark-ticket";

/// The next answers to one path, in place of the real one.
struct Fault {
    path: String,
    status: u16,
    headers: String,
    body: Value,
}

struct Event {
    id: String,
    frames: Vec<Vec<u8>>,
}

struct State {
    secret: &'static str,
    name: String,
    turned_off: bool,
    unreachable: bool,
    silent: bool,
    lost_confirmations: usize,
    permissions: Vec<String>,
    /// `None` without the permission to read them.
    versions: Option<Vec<Value>>,
    faults: VecDeque<Fault>,
    /// Every request to the HTTP API, with the credentials taken out.
    calls: Vec<Value>,
    connections: usize,
    socket: Option<mpsc::UnboundedSender<Option<Vec<u8>>>>,
    unconfirmed: Vec<Event>,
    confirmations: Vec<Value>,
    next_event: u64,
}

struct Api {
    address: SocketAddr,
    state: Mutex<State>,
}

pub struct FakeLark {
    api: Arc<Api>,
    checkpoints: Checkpoints,
    task: tokio::task::JoinHandle<()>,
}

impl FakeLark {
    /// An app that was just made: it has a Bot, and nothing is published.
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = Arc::new(Api {
            address: listener.local_addr().unwrap(),
            state: Mutex::new(State {
                secret: APP_SECRET,
                name: "Ada for Lark".to_owned(),
                turned_off: false,
                unreachable: false,
                silent: false,
                lost_confirmations: 0,
                permissions: Vec::new(),
                versions: None,
                faults: VecDeque::new(),
                calls: Vec::new(),
                connections: 0,
                socket: None,
                unconfirmed: Vec::new(),
                confirmations: Vec::new(),
                next_event: 1,
            }),
        });
        let server = Arc::clone(&api);
        let task = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(Arc::clone(&server).serve(socket));
            }
        });
        Self {
            api,
            checkpoints: Checkpoints::default(),
            task,
        }
    }

    pub fn client(&self) -> crate::Lark {
        let mut lark = crate::Lark::loopback(self.api.address).unwrap();
        lark.checkpoints = self.checkpoints.clone();
        lark
    }

    /// Stops the client for good at this point, as a crash would.
    pub async fn stop_at(&self, boundary: Boundary) -> oneshot::Receiver<()> {
        self.checkpoints.arm(boundary).await
    }

    /// Sends an event. Returns its id.
    pub async fn push(&self, kind: &str, event: Value) -> String {
        self.push_in_parts(kind, event, 1).await
    }

    /// The same, cut into this many frames that arrive in reverse order.
    pub async fn push_in_parts(&self, kind: &str, event: Value, parts: usize) -> String {
        let mut state = self.api.state.lock().await;
        let number = state.next_event;
        state.next_event += 1;
        let id = format!("event-{number}");
        let payload = json!({
            "schema": "2.0",
            "header": {"event_id": id, "event_type": kind, "create_time": "1800000000000",
                "token": "", "app_id": APP_ID, "tenant_key": "tenant"},
            "event": event,
        })
        .to_string()
        .into_bytes();
        let size = payload.len().div_ceil(parts);
        let mut frames: Vec<_> = payload
            .chunks(size)
            .enumerate()
            .map(|(seq, part)| {
                let headers = [
                    ("type", "event".to_owned()),
                    ("message_id", format!("frame-{number}")),
                    ("sum", payload.len().div_ceil(size).to_string()),
                    ("seq", seq.to_string()),
                    ("event", id.clone()),
                ];
                frame(1, &headers, part.to_vec())
            })
            .collect();
        frames.reverse();
        state.unconfirmed.push(Event {
            id: id.clone(),
            frames,
        });
        let sent = state.unconfirmed.len() - 1;
        state.deliver(sent..);
        id
    }

    /// Bytes that are no event.
    pub async fn push_raw(&self, bytes: Vec<u8>) {
        if let Some(socket) = &self.api.state.lock().await.socket {
            let _ = socket.send(Some(bytes));
        }
    }

    /// Sends again what was not confirmed, as Lark does after 15 seconds and later.
    pub async fn repeat_unconfirmed(&self) {
        self.api.state.lock().await.deliver(0..);
    }

    /// The next confirmations never reach Lark.
    pub async fn lose_confirmations(&self, count: usize) {
        self.api.state.lock().await.lost_confirmations = count;
    }

    /// What clients answered for events, with the event's id.
    pub async fn confirmations(&self) -> Vec<Value> {
        self.api.state.lock().await.confirmations.clone()
    }

    pub async fn wait_until_confirmed(&self) {
        self.wait("An event was never confirmed", |state| {
            state.unconfirmed.is_empty()
        })
        .await;
    }

    pub async fn disconnect(&self) {
        if let Some(socket) = self.api.state.lock().await.socket.take() {
            let _ = socket.send(None);
        }
    }

    /// Whether a client is connected now.
    pub async fn connected(&self) -> bool {
        self.api.state.lock().await.is_connected()
    }

    pub async fn wait_connected(&self, connected: bool) {
        self.wait("The long connection did not change", |state| {
            state.is_connected() == connected
        })
        .await;
    }

    /// How many long connections there have been.
    pub async fn connections(&self) -> usize {
        self.api.state.lock().await.connections
    }

    /// Takes messages and answers none, not even a ping.
    pub async fn go_silent(&self) {
        self.api.state.lock().await.silent = true;
    }

    /// Nobody answers at all.
    pub async fn set_reachable(&self, reachable: bool) {
        self.api.state.lock().await.unreachable = !reachable;
        if !reachable {
            self.disconnect().await;
        }
    }

    /// The owner has reset the App Secret to [`NEW_APP_SECRET`].
    pub async fn reset_secret(&self) {
        self.api.state.lock().await.secret = NEW_APP_SECRET;
        self.disconnect().await;
    }

    /// An administrator turned the app off, or on again.
    pub async fn turn_off(&self, off: bool) {
        self.api.state.lock().await.turned_off = off;
        if off {
            self.disconnect().await;
        }
    }

    pub async fn grant(&self, permissions: &[&str]) {
        self.api.state.lock().await.permissions =
            permissions.iter().map(|name| (*name).to_owned()).collect();
    }

    /// The app's versions, newest first, as `(name, status, events)`. `None` takes away the
    /// permission to read them.
    pub async fn set_versions(&self, versions: Option<&[(&str, i64, &[&str])]>) {
        self.api.state.lock().await.versions = versions.map(|versions| {
            versions
                .iter()
                .map(|(name, status, events)| {
                    let infos: Vec<_> = events
                        .iter()
                        .map(|event| json!({"event_type": event}))
                        .collect();
                    json!({"version": name, "status": status, "event_infos": infos})
                })
                .collect()
        });
    }

    /// The next call to a path that begins so gets this answer.
    pub async fn fail_next(&self, path: &str, status: u16, body: Value) {
        self.fault(path, status, String::new(), body).await;
    }

    /// The next call to a path that begins so has to wait.
    pub async fn limit_next(&self, path: &str, seconds: u32) {
        let headers = format!("x-ogw-ratelimit-reset: {seconds}\r\n");
        let body = json!({"code": 99_991_400, "msg": "request trigger frequency limit"});
        self.fault(path, 429, headers, body).await;
    }

    /// The next call to a path that begins so needs a permission that the app does not have.
    pub async fn deny_next(&self, path: &str, permission: &str) {
        let body = json!({"code": 99_991_672,
            "msg": format!("Access denied. One of the following scopes is required: [{permission}]")});
        self.fault(path, 400, String::new(), body).await;
    }

    async fn fault(&self, path: &str, status: u16, headers: String, body: Value) {
        self.api.state.lock().await.faults.push_back(Fault {
            path: path.to_owned(),
            status,
            headers,
            body,
        });
    }

    /// Every request to the HTTP API as `{method, path, body}`.
    pub async fn calls(&self) -> Vec<Value> {
        self.api.state.lock().await.calls.clone()
    }

    async fn wait(&self, otherwise: &str, until: impl Fn(&State) -> bool) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !until(&*self.api.state.lock().await) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect(otherwise);
    }
}

impl Drop for FakeLark {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn frame(method: i32, headers: &[(&str, String)], payload: Vec<u8>) -> Vec<u8> {
    let mut frame = Frame {
        seq_id: 7,
        log_id: 9,
        service: 1,
        method,
        payload: Some(payload),
        ..Frame::default()
    };
    for (key, value) in headers {
        frame.headers.push(crate::lark::Header {
            key: (*key).to_owned(),
            value: value.clone(),
        });
    }
    frame.encode_to_vec()
}

impl State {
    fn is_connected(&self) -> bool {
        self.socket
            .as_ref()
            .is_some_and(|socket| !socket.is_closed())
    }

    fn deliver(&self, range: std::ops::RangeFrom<usize>) {
        let Some(socket) = &self.socket else {
            return;
        };
        for event in &self.unconfirmed[range] {
            for frame in &event.frames {
                let _ = socket.send(Some(frame.clone()));
            }
        }
    }

    fn confirm(&mut self, frame: &Frame) {
        let event = frame.header("event").unwrap_or_default().to_owned();
        let answer: Value = serde_json::from_slice(frame.payload.as_deref().unwrap()).unwrap();
        self.confirmations
            .push(json!({"event": event, "code": answer["code"], "data": answer["data"]}));
        if self.lost_confirmations > 0 {
            self.lost_confirmations -= 1;
        } else if answer["code"] == 200 {
            self.unconfirmed.retain(|waiting| waiting.id != event);
        }
    }

    /// The answer to a request that has no fault waiting for it.
    fn answer(&self, address: SocketAddr, path: &str, authorized: bool, body: &Value) -> Value {
        let off = json!({"code": 99_991_662, "msg": "app not in use"});
        match path {
            "/open-apis/auth/v3/tenant_access_token/internal" => {
                if body["app_id"] != APP_ID {
                    json!({"code": 10014, "msg": "app id not exists"})
                } else if self.turned_off {
                    json!({"code": 10014, "msg": "app unauthorized"})
                } else if body["app_secret"] != self.secret {
                    json!({"code": 10014, "msg": "app secret invalid"})
                } else {
                    json!({"code": 0, "msg": "ok", "tenant_access_token": ACCESS_TOKEN, "expire": 7200})
                }
            }
            "/callback/ws/endpoint" => {
                if body["AppID"] != APP_ID {
                    json!({"code": 1_000_040_343, "msg": "internal error"})
                } else if self.turned_off {
                    json!({"code": 403, "msg": "forbidden"})
                } else if body["AppSecret"] != self.secret {
                    json!({"code": 1_000_040_345, "msg": "app secret invalid"})
                } else {
                    json!({"code": 0, "msg": "", "data": {
                        "URL": format!("ws://{address}/ws/v2?device_id=fixture&service_id=1&ticket={TICKET}"),
                        "ClientConfig": {"ReconnectCount": -1, "ReconnectInterval": 0.1,
                            "ReconnectNonce": 0.02, "PingInterval": 0.1},
                    }})
                }
            }
            _ if !authorized => json!({"code": 99_991_663, "msg": "Invalid access token"}),
            _ if self.turned_off => off,
            "/open-apis/bot/v3/info" => json!({"code": 0, "msg": "ok",
                "bot": {"activate_status": 2, "app_name": self.name, "open_id": "ou_bot"}}),
            "/open-apis/application/v6/scopes" => {
                let scopes: Vec<_> = self
                    .permissions
                    .iter()
                    .map(|name| json!({"scope_name": name, "grant_status": 1, "scope_type": "tenant"}))
                    .collect();
                json!({"code": 0, "msg": "success", "data": {"scopes": scopes}})
            }
            _ if path == format!("/open-apis/application/v6/applications/{APP_ID}/app_versions") => {
                self.versions.as_ref().map_or_else(
                    || json!({"code": 99_991_672, "msg": "Access denied"}),
                    |items| json!({"code": 0, "msg": "success", "data": {"items": items, "has_more": false}}),
                )
            }
            _ => json!({"code": 99_991_402, "msg": "not in the fixture"}),
        }
    }
}

impl Api {
    async fn serve(self: Arc<Self>, socket: TcpStream) {
        let mut start = [0; 8];
        if socket.peek(&mut start).await.is_err() || self.state.lock().await.unreachable {
            return;
        }
        if start.starts_with(b"GET /ws/") {
            self.long_connection(socket).await;
        } else {
            self.http(socket).await;
        }
    }

    async fn long_connection(self: Arc<Self>, socket: TcpStream) {
        let Ok(mut socket) = accept_async(socket).await else {
            return;
        };
        // Unbounded: a test pushes a handful of events, and must not wait for its own client.
        let (sender, mut outgoing) = mpsc::unbounded_channel();
        {
            let mut state = self.state.lock().await;
            state.connections += 1;
            state.socket = Some(sender);
        }
        loop {
            tokio::select! {
                next = outgoing.recv() => {
                    let Some(Some(bytes)) = next else {
                        let _ = socket.close(None).await;
                        return;
                    };
                    if socket.send(Message::Binary(bytes.into())).await.is_err() {
                        return;
                    }
                }
                message = socket.next() => {
                    let Some(Ok(message)) = message else { return };
                    let Message::Binary(bytes) = message else { continue };
                    let frame = Frame::decode(bytes).unwrap();
                    let mut state = self.state.lock().await;
                    if state.silent {
                        continue;
                    }
                    if frame.header("type") == Some("ping") {
                        let pong = self::frame(0, &[("type", "pong".to_owned())], Vec::new());
                        drop(state);
                        if socket.send(Message::Binary(pong.into())).await.is_err() {
                            return;
                        }
                    } else {
                        state.confirm(&frame);
                    }
                }
            }
        }
    }

    async fn http(&self, socket: TcpStream) {
        let mut reader = BufReader::new(socket);
        let mut line = String::new();
        if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        let mut words = line.split_whitespace().map(str::to_owned);
        let (method, target) = (words.next().unwrap(), words.next().unwrap());
        let (mut size, mut authorized) = (0, false);
        loop {
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            if line.trim().is_empty() {
                break;
            }
            let (name, value) = line.split_once(':').unwrap();
            match name.to_ascii_lowercase().as_str() {
                "content-length" => size = value.trim().parse().unwrap(),
                "authorization" => authorized = value.trim() == format!("Bearer {ACCESS_TOKEN}"),
                _ => {}
            }
        }
        let mut bytes = vec![0; size];
        reader.read_exact(&mut bytes).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        let path = target.split('?').next().unwrap();
        let (status, headers, answer) = {
            let mut state = self.state.lock().await;
            let mut shown = body.clone();
            for secret in ["app_secret", "AppSecret"] {
                if shown.get(secret).is_some() {
                    shown[secret] = json!("***");
                }
            }
            state
                .calls
                .push(json!({"method": method, "path": target, "body": shown}));
            let fault = state
                .faults
                .iter()
                .position(|fault| path.starts_with(&fault.path));
            if let Some(fault) = fault.and_then(|index| state.faults.remove(index)) {
                (fault.status, fault.headers, fault.body)
            } else {
                let answer = state.answer(self.address, path, authorized, &body);
                // Lark answers credentials with 200 whatever it says, and calls with 400.
                let fine = answer["code"] == 0 || path.contains("/auth/") || path.contains("/ws/");
                (if fine { 200 } else { 400 }, String::new(), answer)
            }
        };
        let answer = answer.to_string();
        let response = format!(
            "HTTP/1.1 {status} Status\r\nContent-Type: application/json\r\n{headers}Connection: close\r\nContent-Length: {}\r\n\r\n{answer}",
            answer.len()
        );
        let _ = reader.into_inner().write_all(response.as_bytes()).await;
    }
}

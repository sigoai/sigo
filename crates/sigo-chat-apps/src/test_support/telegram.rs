//! Loopback Bot API. An update remains on Telegram until a poll confirms it.

mod files;

use super::{Boundary, Checkpoints, PATIENCE};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, Notify, oneshot};

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Conflict {
    #[default]
    None,
    Polling,
    Webhook,
}

#[derive(Default)]
struct State {
    updates: Vec<Value>,
    sent: Vec<Value>,
    typing: Vec<Value>,
    fail_sends: bool,
    slow_answer: Option<Duration>,
    stalled: bool,
    rotated: bool,
    conflict: Conflict,
    polls: Vec<tokio::time::Instant>,
    /// The newest update that a poll was given.
    delivered: Option<i64>,
    deletions: Vec<Value>,
    disconnect_at: Option<usize>,
    attempts: Vec<Value>,
    attempted_at: Vec<tokio::time::Instant>,
    retry_after: Option<u32>,
    upgrade: Option<i64>,
    refused: std::collections::HashMap<i64, u16>,
    closed_topics: std::collections::HashSet<i64>,
    privacy_off: Option<bool>,
    files: files::Files,
}

#[derive(Default)]
struct Api {
    state: Mutex<State>,
    arrived: Notify,
}

pub struct FakeTelegram {
    address: std::net::SocketAddr,
    checkpoints: Checkpoints,
    api: Arc<Api>,
    task: tokio::task::JoinHandle<()>,
}

pub const NEW_TOKEN: &str = "123456789:fixture_replacement_token";
pub const TOKEN: &str = "123456789:fixture_telegram_bot_token_0123456789";

impl FakeTelegram {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let api = Arc::new(Api::default());
        let server = Arc::clone(&api);
        let task = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(Arc::clone(&server).serve(socket));
            }
        });
        Self {
            address,
            api,
            task,
            checkpoints: Checkpoints::default(),
        }
    }

    pub fn client(&self) -> crate::Telegram {
        let mut telegram = crate::Telegram::loopback(self.address).unwrap();
        telegram.checkpoints = self.checkpoints.clone();
        telegram
    }

    pub async fn stop_at(&self, boundary: Boundary) -> oneshot::Receiver<()> {
        self.checkpoints.arm(boundary).await
    }

    pub async fn push(&self, update: Value) {
        self.api.state.lock().await.updates.push(update);
        self.api.arrived.notify_waiters();
    }

    pub async fn typing(&self) -> Vec<Value> {
        self.api.state.lock().await.typing.clone()
    }

    pub async fn sent(&self) -> Vec<Value> {
        self.api.state.lock().await.sent.clone()
    }

    pub async fn disconnect_at(&self, attempt: usize) {
        self.api.state.lock().await.disconnect_at = Some(attempt);
    }

    pub async fn refuse_group(&self, chat: i64, status: u16) {
        self.api.state.lock().await.refused.insert(chat, status);
    }

    /// A topic that takes nothing more, as one that its owner deleted.
    pub async fn close_topic(&self, thread: i64) {
        self.api.state.lock().await.closed_topics.insert(thread);
    }

    pub async fn migrate_next_send(&self, chat: i64) {
        self.api.state.lock().await.upgrade = Some(chat);
    }

    pub async fn disable_privacy(&self) {
        self.api.state.lock().await.privacy_off = Some(true);
    }

    pub async fn limit_next_send(&self, seconds: u32) {
        self.api.state.lock().await.retry_after = Some(seconds);
    }

    pub async fn attempts(&self) -> Vec<Value> {
        self.api.state.lock().await.attempts.clone()
    }

    pub async fn attempted_at(&self) -> Vec<tokio::time::Instant> {
        self.api.state.lock().await.attempted_at.clone()
    }

    pub async fn set_conflict(&self, conflict: Conflict) {
        let mut state = self.api.state.lock().await;
        state.conflict = conflict;
        state.polls.clear();
        self.api.arrived.notify_waiters();
    }

    pub async fn polls(&self) -> Vec<tokio::time::Instant> {
        self.api.state.lock().await.polls.clone()
    }

    pub async fn deletions(&self) -> Vec<Value> {
        self.api.state.lock().await.deletions.clone()
    }

    pub async fn rotate_token(&self) {
        self.api.state.lock().await.rotated = true;
        self.api.arrived.notify_waiters();
    }

    pub async fn stall_poll(&self) {
        self.api.state.lock().await.stalled = true;
    }

    /// The next message is shown at once, and the answer that says so takes this long.
    pub async fn answer_next_send_after(&self, delay: Duration) {
        self.api.state.lock().await.slow_answer = Some(delay);
    }

    pub async fn fail_sends(&self, fail: bool) {
        self.api.state.lock().await.fail_sends = fail;
    }

    /// Until a poll was given this update. Telegram still keeps it.
    pub async fn wait_until_delivered(&self, update: i64) {
        tokio::time::timeout(PATIENCE, async {
            while self.api.state.lock().await.delivered < Some(update) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("Telegram was never asked for the update");
    }

    /// Until Telegram has forgotten every update. The Bot may not have begun them yet.
    pub async fn wait_for_ack(&self) {
        tokio::time::timeout(PATIENCE, async {
            while !self.api.state.lock().await.updates.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("Telegram update was never confirmed");
    }
}

impl Drop for FakeTelegram {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Api {
    async fn serve(self: Arc<Self>, socket: TcpStream) {
        let mut reader = BufReader::new(socket);
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        let path = line.split_whitespace().nth(1).unwrap().to_owned();
        let mut size = 0;
        loop {
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            if line.trim().is_empty() {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                size = value.trim().parse().unwrap();
            }
        }
        let mut bytes = vec![0; size];
        reader.read_exact(&mut bytes).await.unwrap();
        let token = if self.state.lock().await.rotated {
            NEW_TOKEN
        } else {
            TOKEN
        };
        if let Some(path) = path.strip_prefix(&format!("/file/bot{token}/")) {
            let answer = self.state.lock().await.files.download(path);
            match answer {
                Some(answer) => {
                    let _ = reader.into_inner().write_all(&answer).await;
                }
                None => std::future::pending().await,
            }
            return;
        }
        let input: Value = serde_json::from_slice(&bytes).unwrap();
        let result = match path.strip_prefix(&format!("/bot{token}/")) {
            Some("getMe") => {
                json!({"id": 123_456_789, "is_bot": true, "first_name": "Ada", "username": "ada_bot", "can_read_all_group_messages": self.state.lock().await.privacy_off.unwrap_or(false)})
            }
            Some("getWebhookInfo") => {
                let state = self.state.lock().await;
                let url = if state.conflict == Conflict::Webhook {
                    "https://example.test/hidden"
                } else {
                    ""
                };
                json!({"url": url, "has_custom_certificate": false, "pending_update_count": state.updates.len()})
            }
            Some("deleteWebhook") => {
                let mut state = self.state.lock().await;
                state.conflict = Conflict::None;
                state.deletions.push(input);
                json!(true)
            }
            Some("getUpdates") => {
                let arrived = self.arrived.notified();
                let mut state = self.state.lock().await;
                state.polls.push(tokio::time::Instant::now());
                if state.stalled {
                    drop(state);
                    std::future::pending::<()>().await;
                    return;
                }
                if state.conflict != Conflict::None {
                    let body = json!({"ok": false, "error_code": 409, "description": "Conflict"})
                        .to_string();
                    let response = format!(
                        "HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    drop(state);
                    let _ = reader.into_inner().write_all(response.as_bytes()).await;
                    return;
                }
                if let Some(offset) = input["offset"].as_i64() {
                    state
                        .updates
                        .retain(|u| u["update_id"].as_i64().is_some_and(|id| id >= offset));
                }
                if state.updates.is_empty() {
                    drop(state);
                    let _ = tokio::time::timeout(Duration::from_millis(200), arrived).await;
                    state = self.state.lock().await;
                }
                let ids = state.updates.iter().filter_map(|u| u["update_id"].as_i64());
                state.delivered = state.delivered.max(ids.max());
                json!(state.updates)
            }
            Some("getFile") => {
                let found = self.state.lock().await.files.find(&input);
                match found {
                    Ok(file) => file,
                    Err(answer) => {
                        let _ = reader.into_inner().write_all(&answer).await;
                        return;
                    }
                }
            }
            Some("sendChatAction") => {
                self.state.lock().await.typing.push(input);
                json!(true)
            }
            Some("sendMessage") => {
                let mut state = self.state.lock().await;
                state.attempts.push(input.clone());
                state.attempted_at.push(tokio::time::Instant::now());
                if state.fail_sends || state.disconnect_at == Some(state.attempts.len()) {
                    return;
                }
                if let Some(status) = input["chat_id"]
                    .as_i64()
                    .and_then(|id| state.refused.get(&id))
                    .copied()
                    && (status == 403 || input.get("reply_parameters").is_some())
                {
                    let description = if status == 400 {
                        "Bad Request: message to be replied not found"
                    } else {
                        "Forbidden: bot was kicked from the supergroup chat"
                    };
                    let body = json!({"ok":false,"error_code":status,"description":description})
                        .to_string();
                    let response = format!(
                        "HTTP/1.1 {status} Refused\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = reader.into_inner().write_all(response.as_bytes()).await;
                    return;
                }
                if input["message_thread_id"]
                    .as_i64()
                    .is_some_and(|thread| state.closed_topics.contains(&thread))
                {
                    let body = json!({"ok": false, "error_code": 400, "description": "Bad Request: message thread not found"}).to_string();
                    let response = format!(
                        "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = reader.into_inner().write_all(response.as_bytes()).await;
                    return;
                }
                if let Some(chat) = state.upgrade.take() {
                    let body=json!({"ok":false,"error_code":400,"parameters":{"migrate_to_chat_id":chat}}).to_string();
                    let response = format!(
                        "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = reader.into_inner().write_all(response.as_bytes()).await;
                    return;
                }
                if let Some(seconds) = state.retry_after.take() {
                    let body = json!({"ok": false, "error_code": 429, "parameters": {"retry_after": seconds}}).to_string();
                    let response = format!(
                        "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    drop(state);
                    let _ = reader.into_inner().write_all(response.as_bytes()).await;
                    return;
                }
                state.sent.push(input);
                let result = json!({"message_id": state.sent.len()});
                let delay = state.slow_answer.take();
                drop(state);
                if let Some(delay) = delay {
                    tokio::time::sleep(delay).await;
                }
                result
            }
            _ => {
                let _ = reader
                    .into_inner()
                    .write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
                    .await;
                return;
            }
        };
        let body = json!({"ok": true, "result": result}).to_string();
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let _ = reader.into_inner().write_all(response.as_bytes()).await;
    }
}

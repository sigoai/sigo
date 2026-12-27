//! Loopback Bot API. An update remains on Telegram until a poll confirms it.

use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, Notify};

#[derive(Default)]
struct State {
    updates: Vec<Value>,
    sent: Vec<Value>,
    fail_sends: bool,
}

#[derive(Default)]
struct Api {
    state: Mutex<State>,
    arrived: Notify,
}

pub struct FakeTelegram {
    pub address: std::net::SocketAddr,
    api: Arc<Api>,
    task: tokio::task::JoinHandle<()>,
}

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
        Self { address, api, task }
    }

    pub async fn push(&self, update: Value) {
        self.api.state.lock().await.updates.push(update);
        self.api.arrived.notify_waiters();
    }

    pub async fn sent(&self) -> Vec<Value> {
        self.api.state.lock().await.sent.clone()
    }

    pub async fn fail_sends(&self, fail: bool) {
        self.api.state.lock().await.fail_sends = fail;
    }

    pub async fn wait_for_ack(&self) {
        tokio::time::timeout(Duration::from_secs(5), async {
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
        let input: Value = serde_json::from_slice(&bytes).unwrap();
        let result = match path.strip_prefix(&format!("/bot{TOKEN}/")) {
            Some("getMe") => {
                json!({"id": 123_456_789, "is_bot": true, "first_name": "Ada", "username": "ada_bot", "can_read_all_group_messages": false})
            }
            Some("getUpdates") => {
                let arrived = self.arrived.notified();
                let mut state = self.state.lock().await;
                if let Some(offset) = input["offset"].as_i64() {
                    state
                        .updates
                        .retain(|u| u["update_id"].as_i64().unwrap() >= offset);
                }
                if state.updates.is_empty() {
                    drop(state);
                    let _ = tokio::time::timeout(Duration::from_millis(200), arrived).await;
                    state = self.state.lock().await;
                }
                json!(state.updates)
            }
            Some("sendMessage") => {
                let mut state = self.state.lock().await;
                if state.fail_sends {
                    return;
                }
                state.sent.push(input);
                json!({"message_id": 1})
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

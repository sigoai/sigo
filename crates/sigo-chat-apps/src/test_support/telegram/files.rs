//! Pictures and files of messages. An update has only the id of a file. `getFile` turns it into a
//! path, and the address of the bytes is made of that path and the token.

use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use super::FakeTelegram;

#[derive(Default)]
pub(super) struct Files {
    kept: HashMap<String, Vec<u8>>,
    /// Those that are over what Telegram lets a bot download.
    too_big: HashSet<String>,
    /// What `getFile` was asked for.
    asked: Vec<String>,
    /// What was downloaded, or tried to be.
    downloaded: Vec<String>,
    faults: Vec<u16>,
    /// Those whose bytes never come.
    hanging: HashSet<String>,
}

fn answer(status: u16, kind: &str, body: &[u8]) -> Vec<u8> {
    let head = format!(
        "HTTP/1.1 {status} Answer\r\nContent-Type: {kind}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    [head.as_bytes(), body].concat()
}

fn refusal(description: &str) -> Vec<u8> {
    let body = json!({"ok": false, "error_code": 400, "description": description}).to_string();
    answer(400, "application/json", body.as_bytes())
}

impl Files {
    /// The result of `getFile`, or the whole answer when it is refused.
    pub(super) fn find(&mut self, input: &Value) -> Result<Value, Vec<u8>> {
        let id = input["file_id"].as_str().unwrap_or_default();
        self.asked.push(id.to_owned());
        if self.too_big.contains(id) {
            return Err(refusal("Bad Request: file is too big"));
        }
        let Some(bytes) = self.kept.get(id) else {
            return Err(refusal("Bad Request: invalid file_id"));
        };
        Ok(json!({"file_id": id, "file_size": bytes.len(), "file_path": format!("files/{id}")}))
    }

    /// `None` when no answer ever comes.
    pub(super) fn download(&mut self, path: &str) -> Option<Vec<u8>> {
        let id = path.strip_prefix("files/").unwrap_or_default();
        self.downloaded.push(id.to_owned());
        if self.hanging.contains(id) {
            return None;
        }
        if !self.faults.is_empty() {
            return Some(answer(self.faults.remove(0), "application/json", b"{}"));
        }
        Some(match self.kept.get(id) {
            Some(bytes) => answer(200, "application/octet-stream", bytes),
            None => answer(404, "application/json", b"{}"),
        })
    }
}

impl FakeTelegram {
    /// Has these bytes for whoever asks with this id.
    pub async fn keep_file(&self, id: &str, bytes: Vec<u8>) {
        let mut state = self.api.state.lock().await;
        state.files.kept.insert(id.to_owned(), bytes);
    }

    /// Refuses this file as too large, which not every message says before.
    pub async fn refuse_as_too_big(&self, id: &str) {
        let mut state = self.api.state.lock().await;
        state.files.too_big.insert(id.to_owned());
    }

    /// From now on the bytes of this file never come.
    pub async fn hang_download(&self, id: &str) {
        let mut state = self.api.state.lock().await;
        state.files.hanging.insert(id.to_owned());
    }

    /// The next downloads fail with these, one after the other.
    pub async fn fail_downloads(&self, faults: &[u16]) {
        self.api.state.lock().await.files.faults.extend(faults);
    }

    /// The ids that `getFile` was asked for, in order.
    pub async fn asked_for(&self) -> Vec<String> {
        self.api.state.lock().await.files.asked.clone()
    }

    /// The ids whose bytes were asked for, in order.
    pub async fn downloaded(&self) -> Vec<String> {
        self.api.state.lock().await.files.downloaded.clone()
    }
}

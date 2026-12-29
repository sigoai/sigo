//! Pictures and files of messages. As on Lark, the event has only a key, and the bytes are asked for
//! with the message that holds them.

use serde_json::{Value, json};

use super::{FakeLark, InGroup, SEND, State, direct_message, group_message, listed};

pub(super) struct File {
    message: String,
    key: String,
    bytes: Vec<u8>,
}

/// Where the bytes of a message's file are, which is also what its faults are called.
fn resource(message: &str, key: &str) -> String {
    format!("{SEND}/{message}/resources/{key}")
}

impl FakeLark {
    /// Somebody sends a picture in the direct chat with the Bot. Returns the path of its bytes.
    pub async fn send_picture(&self, message: &str, person: &str, bytes: Vec<u8>) -> String {
        let path = self.keep_picture(message, person, bytes).await;
        self.repeat_picture(message, person).await;
        path
    }

    /// The same, while no client is connected.
    pub async fn keep_picture(&self, message: &str, person: &str, bytes: Vec<u8>) -> String {
        let content = picture(message);
        let mut item = listed(message, person, "", 1_800_000_000_000);
        item["msg_type"] = json!("image");
        item["body"] = json!({"content": content.to_string()});
        self.keep(item).await;
        let key = content["image_key"].as_str().unwrap().to_owned();
        let path = resource(message, &key);
        self.api.state.lock().await.files.push(File {
            message: message.to_owned(),
            key,
            bytes,
        });
        path
    }

    /// Somebody sends a file in the direct chat with the Bot. Returns the path of its bytes.
    pub async fn send_file(
        &self,
        message: &str,
        person: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> String {
        let key = format!("file_v3_{message}-g");
        let content = json!({"file_key": key, "file_name": name});
        let path = resource(message, &key);
        self.api.state.lock().await.files.push(File {
            message: message.to_owned(),
            key,
            bytes,
        });
        let event = direct_message(message, person, "file", &content);
        self.push("im.message.receive_v1", event).await;
        path
    }

    /// Somebody sends a formatted message in the direct chat. An `img` whose key ends with a number
    /// has the picture at that place. Returns the paths of their bytes.
    pub async fn send_post(
        &self,
        message: &str,
        person: &str,
        lines: &Value,
        pictures: Vec<Vec<u8>>,
    ) -> Vec<String> {
        let content = json!({"title": "", "content": lines});
        let paths = self.keep_post(message, person, &content, pictures).await;
        let event = direct_message(message, person, "post", &content);
        self.push("im.message.receive_v1", event).await;
        paths
    }

    /// The same, without its event.
    pub async fn keep_post(
        &self,
        message: &str,
        person: &str,
        content: &Value,
        pictures: Vec<Vec<u8>>,
    ) -> Vec<String> {
        let mut item = listed(message, person, "", 1_800_000_000_000);
        item["msg_type"] = json!("post");
        item["body"] = json!({"content": content.to_string()});
        self.keep(item).await;
        let mut paths = Vec::new();
        for (place, bytes) in pictures.into_iter().enumerate() {
            let key = format!("img_{place}");
            paths.push(resource(message, &key));
            self.api.state.lock().await.files.push(File {
                message: message.to_owned(),
                key,
                bytes,
            });
        }
        paths
    }

    /// One more event of a picture that was sent already.
    pub async fn repeat_picture(&self, message: &str, person: &str) {
        let event = direct_message(message, person, "image", &picture(message));
        self.push("im.message.receive_v1", event).await;
    }

    /// Somebody sends something in a group that is no plain text. An `image` or a `post` has the
    /// pictures; the words of `said` go into a `post` before them. Returns the paths of their bytes.
    pub async fn send_in_group(
        &self,
        said: InGroup<'_>,
        kind: &str,
        content: Option<Value>,
        pictures: Vec<Vec<u8>>,
    ) -> Vec<String> {
        let (mut event, mut listed) = group_message(said);
        let img = |place: usize| json!({"tag": "img", "image_key": format!("img_{place}")});
        let content = content.unwrap_or_else(|| {
            if kind == "image" {
                return json!({"image_key": "img_0"});
            }
            let text: Value =
                serde_json::from_str(event["message"]["content"].as_str().unwrap()).unwrap();
            let mut lines = vec![json!([{"tag": "text", "text": text["text"]}])];
            lines.extend((0..pictures.len()).map(|place| json!([img(place)])));
            json!({"title": "", "content": lines})
        });
        event["message"]["message_type"] = json!(kind);
        event["message"]["content"] = json!(content.to_string());
        listed["msg_type"] = json!(kind);
        listed["body"] = json!({"content": content.to_string()});
        let mut paths = Vec::new();
        let mut state = self.api.state.lock().await;
        state
            .in_groups
            .push((listed, said.thread.map(str::to_owned)));
        for (place, bytes) in pictures.into_iter().enumerate() {
            let key = format!("img_{place}");
            paths.push(resource(said.id, &key));
            state.files.push(File {
                message: said.id.to_owned(),
                key,
                bytes,
            });
        }
        drop(state);
        self.push("im.message.receive_v1", event).await;
        paths
    }

    /// How often this path was asked for.
    pub async fn asked_for(&self, path: &str) -> usize {
        let calls = self.calls().await;
        let asked = calls.iter().filter(|call| {
            let target = call["path"].as_str().unwrap_or_default();
            target.split('?').next() == Some(path)
        });
        asked.count()
    }
}

fn picture(message: &str) -> Value {
    json!({"image_key": format!("img_v3_{message}-g")})
}

impl FakeLark {
    /// How often the bytes of anything were asked for.
    pub async fn downloads(&self) -> usize {
        let calls = self.calls().await;
        let paths = calls.iter().filter_map(|call| call["path"].as_str());
        paths.filter(|path| path.contains("/resources/")).count()
    }
}

impl State {
    /// The bytes that a request is for, if it asks as Lark wants it.
    pub(super) fn file(&self, target: &str) -> Option<Vec<u8>> {
        let (path, kind) = target.split_once("?type=")?;
        let file = self
            .files
            .iter()
            .find(|file| resource(&file.message, &file.key) == path)?;
        let wanted = if file.key.starts_with("file_") {
            "file"
        } else {
            "image"
        };
        if kind != wanted {
            return None;
        }
        Some(file.bytes.clone())
    }
}

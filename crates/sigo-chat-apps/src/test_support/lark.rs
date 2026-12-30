//! Loopback Lark: the HTTP API and the long connection on one port, with every fault that the real
//! one can produce.
//!
//! As on Lark, an event stays until it is confirmed, and nothing that was missed comes by itself
//! when a client connects again: it comes with the next repeat, which here is
//! [`FakeLark::repeat_unconfirmed`].

mod cards;
mod files;
mod groups;
mod refusals;

pub use groups::InGroup;

use std::{collections::VecDeque, net::SocketAddr, sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{Mutex, mpsc, oneshot},
    time::Instant,
};
use tokio_tungstenite::{accept_async, tungstenite::Message};

use super::{Boundary, Checkpoints, PATIENCE};
use crate::lark::Frame;
use cards::card_problem;
use groups::{group_message, membership};

pub const APP_ID: &str = "cli_fixture";
pub const APP_SECRET: &str = "fixture-lark-app-secret-0123456789";
pub const NEW_APP_SECRET: &str = "fixture-lark-replacement-secret";
const BOT: &str = "ou_bot";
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

/// What Lark refuses when it is larger, in the bytes of the whole request.
const LARGEST_CARD: usize = 30 * 1024;
const SEND: &str = "/open-apis/im/v1/messages";
/// What the faults of the same address are called when it is read.
const LIST: &str = "GET /open-apis/im/v1/messages";

/// A message that people see in Lark.
#[derive(Clone, Debug)]
pub struct Sent {
    pub id: String,
    pub chat: String,
    /// `text` or `interactive`.
    pub kind: String,
    pub content: Value,
    /// The message that its thread is under.
    pub thread: Option<String>,
    /// The message that it replies to, in a thread or not.
    pub answers: Option<String>,
    uuid: String,
}

impl Sent {
    /// The words of a text message, or of the Markdown in a card.
    pub fn words(&self) -> &str {
        let words = if self.kind == "text" {
            &self.content["text"]
        } else {
            &self.content["body"]["elements"][0]["content"]
        };
        words.as_str().unwrap()
    }

    /// The line of a working card, and what `Stop` holds as long as it has that button.
    pub fn status(&self) -> (&str, Option<&Value>) {
        status(&self.content).expect("not a working card")
    }

    pub fn is_status(&self) -> bool {
        status(&self.content).is_some()
    }
}

/// Reads a card as the board BotLarkCards has it: one line, and `Stop` at its right.
pub fn status(card: &Value) -> Option<(&str, Option<&Value>)> {
    let [element] = card["body"]["elements"].as_array()?.as_slice() else {
        return None;
    };
    let line = |div: &'_ Value| div["tag"] == "div" && div["icon"]["tag"] == "standard_icon";
    if line(element) {
        return Some((element["text"]["content"].as_str()?, None));
    }
    let [status, button] = element["columns"].as_array()?.as_slice() else {
        return None;
    };
    let (status, button) = (&status["elements"][0], &button["elements"][0]);
    if !line(status) || button["text"]["content"] != "Stop" {
        return None;
    }
    let behavior = &button["behaviors"][0];
    assert_eq!(behavior["type"], "callback");
    Some((
        status["text"]["content"].as_str()?,
        Some(&behavior["value"]),
    ))
}

/// A change of a card that people see.
#[derive(Clone, Debug)]
pub struct Edit {
    pub message: String,
    pub content: Value,
    pub at: Instant,
}

fn list_route(after: usize) -> String {
    format!("{LIST} {after}")
}

/// A message as Lark lists it, from the direct chat of a person.
pub fn listed(message: &str, person: &str, text: &str, at_ms: i64) -> Value {
    json!({"message_id": message, "chat_id": format!("oc_{person}"), "msg_type": "text",
        "create_time": at_ms.to_string(), "update_time": at_ms.to_string(),
        "deleted": false, "updated": false,
        "sender": {"id": person, "id_type": "open_id", "sender_type": "user", "tenant_key": "tenant"},
        "body": {"content": json!({"text": text}).to_string()}})
}

/// A message of the Bot, as Lark gives it when it is asked for. What a card says is not in it.
fn listed_from_bot(sent: &Sent) -> Value {
    let mut item = listed(&sent.id, "", "", 1_800_000_000_000);
    item["chat_id"] = json!(sent.chat);
    item["sender"] = json!({"id": APP_ID, "id_type": "app_id", "sender_type": "app"});
    item
}

#[derive(PartialEq, Eq)]
enum Presence {
    On,
    /// By an administrator.
    Off,
    Gone,
}

struct State {
    secret: &'static str,
    name: String,
    presence: Presence,
    /// How the app is by `bot/v3/info`: 1 is turned off, 2 is on.
    activate_status: i64,
    unreachable: bool,
    silent: bool,
    lost_confirmations: usize,
    permissions: Vec<String>,
    /// `None` without the permission to read them.
    versions: Option<Vec<Value>>,
    faults: VecDeque<Fault>,
    /// Answers to this path that never arrive, though Lark did what was asked.
    lost_answers: VecDeque<String>,
    /// Requests to this path are never answered, and nothing is done.
    hanging: Vec<String>,
    messages: Vec<Sent>,
    /// What people wrote, as Lark lists it.
    history: Vec<Value>,
    /// The thread under each message that has one, by the id of that message.
    threads: std::collections::HashMap<String, Value>,
    /// What pictures and files of messages hold.
    files: Vec<files::File>,
    /// What people wrote in groups, each with the message that its thread is under.
    in_groups: Vec<(Value, Option<String>)>,
    /// What the groups are called.
    groups: Vec<(String, String)>,
    /// Groups that take no threads.
    without_threads: Vec<String>,
    /// Groups in which every send fails.
    broken: Vec<String>,
    /// Chats that take nothing, each with the code that says why.
    closed: Vec<(String, i64)>,
    /// Words that no card may be changed to.
    disliked: Vec<String>,
    longest_page: usize,
    ping_seconds: f64,
    edits: Vec<Edit>,
    /// People in the chats, with their names.
    members: Vec<(String, String)>,
    send_attempts: Vec<Instant>,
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
                presence: Presence::On,
                activate_status: 2,
                unreachable: false,
                silent: false,
                lost_confirmations: 0,
                permissions: Vec::new(),
                versions: None,
                faults: VecDeque::new(),
                lost_answers: VecDeque::new(),
                hanging: Vec::new(),
                messages: Vec::new(),
                history: Vec::new(),
                threads: std::collections::HashMap::new(),
                files: Vec::new(),
                in_groups: Vec::new(),
                groups: Vec::new(),
                without_threads: Vec::new(),
                broken: Vec::new(),
                closed: Vec::new(),
                disliked: Vec::new(),
                longest_page: 50,
                ping_seconds: 0.1,
                edits: Vec::new(),
                members: Vec::new(),
                send_attempts: Vec::new(),
                calls: Vec::new(),
                connections: 0,
                socket: None,
                unconfirmed: Vec::new(),
                confirmations: Vec::new(),
                next_event: 1,
            }),
        });
        Self {
            task: listen(&api, listener),
            api,
            checkpoints: Checkpoints::default(),
        }
    }

    /// The computer has no network: no connection comes about.
    pub async fn leave_network(&mut self) {
        self.task.abort();
        // The address is free once the task is gone.
        let _ = (&mut self.task).await;
        self.disconnect().await;
    }

    pub async fn return_to_network(&mut self) {
        let listener = TcpListener::bind(self.api.address).await.unwrap();
        self.task = listen(&self.api, listener);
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
        self.api.state.lock().await.presence = if off { Presence::Off } else { Presence::On };
        if off {
            self.disconnect().await;
        }
    }

    /// Lark says only here that the app is turned off, and lets it go on otherwise.
    pub async fn set_activate_status(&self, status: i64) {
        self.api.state.lock().await.activate_status = status;
        self.disconnect().await;
    }

    /// The app is gone.
    pub async fn delete_app(&self) {
        self.api.state.lock().await.presence = Presence::Gone;
        self.disconnect().await;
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

    /// What people see that the Bot sent, in order.
    pub async fn sent(&self) -> Vec<Sent> {
        self.api.state.lock().await.messages.clone()
    }

    pub async fn wait_until_sent(&self, count: usize) -> Vec<Sent> {
        self.wait("Lark did not get all messages", |state| {
            state.messages.len() >= count
        })
        .await;
        self.sent().await
    }

    /// Every change that Lark made to a card, in order.
    pub async fn edits(&self) -> Vec<Edit> {
        self.api.state.lock().await.edits.clone()
    }

    /// Waits until the card says this.
    pub async fn wait_for_status(&self, message: &str, line: &str) {
        self.wait(&format!("The card never said: {line}"), |state| {
            let mut messages = state.messages.iter();
            messages.any(|sent| sent.id == message && sent.is_status() && sent.status().0 == line)
        })
        .await;
    }

    pub async fn set_members(&self, members: &[(&str, &str)]) {
        self.api.state.lock().await.members = members
            .iter()
            .map(|(id, name)| ((*id).to_owned(), (*name).to_owned()))
            .collect();
    }

    /// From now on nothing at this path is answered.
    pub async fn hang(&self, path: &str) {
        self.api.state.lock().await.hanging.push(path.to_owned());
    }

    /// When the Bot tried to send, also where Lark refused.
    pub async fn sends_attempted_at(&self) -> Vec<Instant> {
        self.api.state.lock().await.send_attempts.clone()
    }

    /// The messages that the Bot reacted to, each with the reaction.
    pub async fn reactions(&self) -> Vec<(String, String)> {
        let calls = self.calls().await;
        let reactions = calls.iter().filter_map(|call| {
            let path = call["path"].as_str()?.strip_prefix(SEND)?;
            let message = path.strip_prefix('/')?.strip_suffix("/reactions")?;
            let kind = call["body"]["reaction_type"]["emoji_type"].as_str()?;
            Some((message.to_owned(), kind.to_owned()))
        });
        reactions.collect()
    }

    /// Somebody writes in the direct chat with the Bot, which each person has their own of.
    pub async fn say(&self, message: &str, person: &str, text: &str) -> String {
        self.keep(listed(message, person, text, 1_800_000_000_000))
            .await;
        let event = direct_message(message, person, "text", &json!({"text": text}));
        self.push("im.message.receive_v1", event).await
    }

    /// Somebody writes in the thread under `top` of their direct chat with the Bot.
    pub async fn say_in_topic(&self, message: &str, person: &str, text: &str, top: &str) -> String {
        let listed = in_thread(listed(message, person, text, 1_800_000_000_000), top);
        self.keep(listed).await;
        let event = direct_message(message, person, "text", &json!({"text": text}));
        self.push("im.message.receive_v1", in_thread(event, top))
            .await
    }

    /// Somebody writes in a group. As on Lark, the Bot hears of a message that does not mention it
    /// only with the permission for all of them.
    pub async fn say_in_group(&self, said: InGroup<'_>) {
        let (event, listed) = group_message(said);
        let hears = {
            let mut state = self.api.state.lock().await;
            let thread = said.thread.map(str::to_owned);
            state.in_groups.push((listed, thread));
            let all = |name: &String| name == "im:message.group_msg";
            state.permissions.iter().any(all)
        };
        if hears || said.text.contains("@Ada") {
            self.push("im.message.receive_v1", event).await;
        }
    }

    /// The Bot is in this group from now on. Without a name the event has none either.
    pub async fn join(&self, chat: &str, name: &str, by: &str) {
        self.name_group(chat, name).await;
        self.push("im.chat.member.bot.added_v1", membership(chat, name, by))
            .await;
    }

    pub async fn leave(&self, chat: &str, by: &str) {
        self.push("im.chat.member.bot.deleted_v1", membership(chat, "", by))
            .await;
    }

    /// What Lark says when it is asked for the name of a group.
    pub async fn name_group(&self, chat: &str, name: &str) {
        let mut state = self.api.state.lock().await;
        state.groups.retain(|(id, _)| id != chat);
        state.groups.push((chat.to_owned(), name.to_owned()));
    }

    /// This group takes plain replies only.
    pub async fn take_threads_from(&self, chat: &str) {
        let mut state = self.api.state.lock().await;
        state.without_threads.push(chat.to_owned());
    }

    /// From now on every send to this group fails, or none does.
    pub async fn break_group(&self, chat: &str, broken: bool) {
        let mut state = self.api.state.lock().await;
        state.broken.retain(|id| id != chat);
        if broken {
            state.broken.push(chat.to_owned());
        }
    }

    /// Lark has this message, made with [`listed`], and tells nobody. It is what a message is that
    /// was written while no client was connected.
    pub async fn keep(&self, message: Value) {
        let mut state = self.api.state.lock().await;
        // From its first reply on, Lark lists the message at the top with the thread, whoever
        // wrote that message.
        if let (Some(top), Some(thread)) = (message["root_id"].as_str(), message.get("thread_id")) {
            state.threads.insert(top.to_owned(), thread.clone());
        }
        state.history.push(message);
    }

    /// Lists no more messages than this at once.
    pub async fn list_in_pages_of(&self, count: usize) {
        self.api.state.lock().await.longest_page = count;
    }

    /// The next list of messages that begins after this many is refused.
    pub async fn fail_next_list(&self, after: usize, status: u16, body: Value) {
        self.fault(&list_route(after), status, String::new(), body)
            .await;
    }

    pub async fn limit_next_list(&self, after: usize, seconds: u32) {
        self.limit_next(&list_route(after), seconds).await;
    }

    /// How often connections from now on send a ping.
    pub async fn ping_every(&self, seconds: f64) {
        self.api.state.lock().await.ping_seconds = seconds;
    }

    /// The next message arrives in its chat, and the answer that says so is lost.
    pub async fn lose_next_send_answer(&self) {
        let mut state = self.api.state.lock().await;
        state.lost_answers.push_back(SEND.to_owned());
    }

    /// The next message is refused. An empty `body` is what Lark's gateway answers to words that it
    /// does not like.
    pub async fn refuse_next_send(&self, status: u16, body: Option<Value>) {
        self.fault(SEND, status, String::new(), body.unwrap_or(Value::Null))
            .await;
    }

    pub async fn limit_next_send(&self, seconds: u32) {
        self.limit_next(SEND, seconds).await;
    }

    /// The next call to this path gets this answer.
    pub async fn fail_next(&self, path: &str, status: u16, body: Value) {
        self.fault(path, status, String::new(), body).await;
    }

    /// The next call to this path has to wait.
    pub async fn limit_next(&self, path: &str, seconds: u32) {
        let headers = format!("x-ogw-ratelimit-reset: {seconds}\r\n");
        let body = json!({"code": 99_991_400, "msg": "request trigger frequency limit"});
        self.fault(path, 429, headers, body).await;
    }

    /// The next call to this path needs a permission that the app does not have.
    pub async fn deny_next(&self, path: &str, permission: &str) {
        let body = json!({"code": 99_991_672,
            "msg": format!("Access denied. One of the following scopes is required: [{permission}]")});
        self.fault(path, 400, String::new(), body).await;
    }

    /// Lark answers as usual again.
    pub async fn clear_faults(&self) {
        self.api.state.lock().await.faults.clear();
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
        tokio::time::timeout(PATIENCE, async {
            while !until(&*self.api.state.lock().await) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect(otherwise);
    }
}

fn listen(api: &Arc<Api>, listener: TcpListener) -> tokio::task::JoinHandle<()> {
    let server = Arc::clone(api);
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            tokio::spawn(Arc::clone(&server).serve(socket));
        }
    })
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

/// An `im.message.receive_v1` event from the direct chat of a person.
pub fn direct_message(message: &str, person: &str, kind: &str, content: &Value) -> Value {
    json!({
        "sender": {"sender_id": {"open_id": person, "union_id": "on_1"}, "sender_type": "user",
            "tenant_key": "tenant"},
        "message": {"message_id": message, "create_time": "1800000000000",
            "update_time": "1800000000000", "chat_id": format!("oc_{person}"), "chat_type": "p2p",
            "message_type": kind, "content": content.to_string()},
    })
}

/// Puts a message of a direct chat, made with [`direct_message`] or [`listed`], into the thread
/// under `top`. Lark gives the thread an id of its own, and every message in it a parent.
pub fn in_thread(mut message: Value, top: &str) -> Value {
    let fields = if message.get("message").is_some() {
        &mut message["message"]
    } else {
        &mut message
    };
    fields["root_id"] = json!(top);
    fields["parent_id"] = json!(top);
    fields["thread_id"] = json!(thread_of(top));
    message
}

/// What Lark calls the thread under a message.
pub fn thread_of(top: &str) -> String {
    top.replacen("om_", "omt_", 1)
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

    /// Sends a message, or reacts to one, with the checks that the real one makes.
    fn message(
        &mut self,
        path: &str,
        query: Option<(&str, &str)>,
        body: &Value,
        size: usize,
    ) -> Value {
        let done = |data: Value| json!({"code": 0, "msg": "success", "data": data});
        if path.ends_with("/reactions") {
            return done(json!({"reaction_id": "reaction"}));
        }
        let answers = path
            .strip_prefix(SEND)
            .and_then(|path| path.strip_prefix('/')?.strip_suffix("/reply"))
            .map(str::to_owned);
        if answers.is_none() && query.is_none_or(|(_, query)| query != "receive_id_type=chat_id") {
            return json!({"code": 99_992_402, "msg": "field validation failed"});
        }
        let (mut chat, mut thread) = (String::new(), None);
        if let Some(answered) = &answers {
            let mut said = self.in_groups.iter();
            let known = said.find(|(message, _)| message["message_id"] == **answered);
            let mut above = known.and_then(|(_, thread)| thread.clone());
            if let Some((message, _)) = known {
                message["chat_id"].as_str().unwrap().clone_into(&mut chat);
            }
            // A message of a direct chat, by a person or by the Bot.
            let mut written = self.history.iter();
            if let Some(message) = written.find(|message| message["message_id"] == **answered) {
                message["chat_id"].as_str().unwrap().clone_into(&mut chat);
                above = message["root_id"].as_str().map(str::to_owned);
            } else if let Some(sent) = self.messages.iter().find(|sent| sent.id == *answered) {
                sent.chat.clone_into(&mut chat);
                above.clone_from(&sent.thread);
            }
            if body["reply_in_thread"] == true {
                if self.without_threads.contains(&chat) {
                    return json!({"code": 230_071, "msg": "The group does not support reply in thread."});
                }
                thread = above.or_else(|| Some(answered.clone()));
            }
        } else {
            body["receive_id"].as_str().unwrap().clone_into(&mut chat);
        }
        if self.broken.contains(&chat) {
            return json!({"code": 2_200, "msg": "Internal error"});
        }
        if let Some((_, code)) = self.closed.iter().find(|(closed, _)| *closed == chat) {
            return json!({"code": code, "msg": "The chat takes no messages."});
        }
        let uuid = body["uuid"].as_str().unwrap_or_default().to_owned();
        if !(1..=50).contains(&uuid.len()) {
            return json!({"code": 99_992_402, "msg": "field validation failed"});
        }
        // One key is one message, whatever it holds the second time.
        if let Some(known) = self.messages.iter().find(|known| known.uuid == uuid) {
            return done(json!({"message_id": known.id, "chat_id": known.chat}));
        }
        let kind = body["msg_type"].as_str().unwrap().to_owned();
        let content: Value = serde_json::from_str(body["content"].as_str().unwrap()).unwrap();
        if kind == "interactive" {
            if size > LARGEST_CARD {
                return json!({"code": 230_025, "msg": "The length of the message content reaches its limit."});
            }
            if let Some(problem) = card_problem(&content) {
                return json!({"code": 230_099, "msg": format!("Failed to create card content, ext={problem}; ")});
            }
        }
        let sent = Sent {
            id: format!("om_sent_{}", self.messages.len() + 1),
            chat,
            kind,
            content,
            thread,
            answers,
            uuid,
        };
        let data = json!({"message_id": sent.id, "chat_id": sent.chat});
        self.messages.push(sent);
        done(data)
    }

    /// Puts another card in the place of one.
    fn change(&mut self, message: &str, body: &Value) -> Value {
        let content: Value = serde_json::from_str(body["content"].as_str().unwrap()).unwrap();
        let words = content.to_string();
        if self
            .disliked
            .iter()
            .any(|disliked| words.contains(disliked))
        {
            return Value::Null;
        }
        let mut messages = self.messages.iter_mut();
        let Some(sent) = messages.find(|sent| sent.id == message) else {
            return json!({"code": 230_011, "msg": "The message was withdrawn."});
        };
        if sent.kind != "interactive" || content["config"]["update_multi"] != true {
            return json!({"code": 230_001, "msg": "param is invalid"});
        }
        if let Some(problem) = card_problem(&content) {
            return json!({"code": 230_099, "msg": format!("Failed to create card content, ext={problem}; ")});
        }
        sent.content = content.clone();
        self.edits.push(Edit {
            message: message.to_owned(),
            content,
            at: Instant::now(),
        });
        json!({"code": 0, "msg": "success", "data": {}})
    }

    /// A page of a chat or of a thread. A chat is listed without the replies in its threads.
    fn list(&self, query: &str) -> Value {
        let query: std::collections::HashMap<_, _> =
            url::form_urlencoded::parse(query.as_bytes()).collect();
        let get = |name: &str| query.get(name).map_or("", |value| value.as_ref());
        let container = get("container_id");
        let time = |item: &Value| -> i64 { item["create_time"].as_str().unwrap().parse().unwrap() };
        let bots = self.messages.iter().map(listed_from_bot);
        let mut found: Vec<Value> = match get("container_id_type") {
            "chat" => {
                let since: i64 = get("start_time").parse().unwrap();
                let chat = |item: &Value| {
                    item["chat_id"] == container
                        && item.get("root_id").is_none()
                        && time(item).div_euclid(1_000) >= since
                };
                let with_thread = |mut item: Value| {
                    let thread = item["message_id"]
                        .as_str()
                        .and_then(|id| self.threads.get(id));
                    if let Some(thread) = thread {
                        item["thread_id"] = thread.clone();
                    }
                    item
                };
                self.history
                    .iter()
                    .cloned()
                    .chain(bots)
                    .filter(chat)
                    .map(with_thread)
                    .collect()
            }
            // Lark takes no times for a thread.
            "thread" if !query.contains_key("start_time") => {
                let thread = |item: &&Value| item["thread_id"] == container;
                self.history.iter().filter(thread).cloned().collect()
            }
            _ => return json!({"code": 99_992_402, "msg": "field validation failed"}),
        };
        found.sort_by_key(time);
        let start = get("page_token")
            .strip_prefix("page-")
            .map_or(0, |at| at.parse().unwrap());
        let count = get("page_size")
            .parse::<usize>()
            .unwrap()
            .min(self.longest_page);
        let end = (start + count).min(found.len());
        json!({"code": 0, "msg": "success", "data": {"items": found[start..end],
            "has_more": end < found.len(), "page_token": format!("page-{end}")}})
    }

    /// The answer to a request that has no fault waiting for it.
    fn answer(&self, address: SocketAddr, path: &str, authorized: bool, body: &Value) -> Value {
        let off = json!({"code": 99_991_662, "msg": "app not in use"});
        match path {
            "/open-apis/auth/v3/tenant_access_token/internal" => {
                if self.presence == Presence::Gone || body["app_id"] != APP_ID {
                    json!({"code": 10014, "msg": "app id not exists"})
                } else if self.presence == Presence::Off {
                    json!({"code": 10014, "msg": "app unauthorized"})
                } else if body["app_secret"] != self.secret {
                    json!({"code": 10014, "msg": "app secret invalid"})
                } else {
                    json!({"code": 0, "msg": "ok", "tenant_access_token": ACCESS_TOKEN, "expire": 7200})
                }
            }
            "/callback/ws/endpoint" => {
                if self.presence == Presence::Gone || body["AppID"] != APP_ID {
                    json!({"code": 1_000_040_343, "msg": "internal error"})
                } else if self.presence == Presence::Off {
                    json!({"code": 403, "msg": "forbidden"})
                } else if body["AppSecret"] != self.secret {
                    json!({"code": 1_000_040_345, "msg": "app secret invalid"})
                } else {
                    json!({"code": 0, "msg": "", "data": {
                        "URL": format!("ws://{address}/ws/v2?device_id=fixture&service_id=1&ticket={TICKET}"),
                        "ClientConfig": {"ReconnectCount": -1, "ReconnectInterval": 0.1,
                            "ReconnectNonce": 0.02, "PingInterval": self.ping_seconds},
                    }})
                }
            }
            _ if !authorized => json!({"code": 99_991_663, "msg": "Invalid access token"}),
            _ if self.presence != Presence::On => off,
            "/open-apis/bot/v3/info" => json!({"code": 0, "msg": "ok",
                "bot": {"activate_status": self.activate_status, "app_name": self.name, "open_id": BOT}}),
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
            _ if path.starts_with("/open-apis/im/v1/chats/") && path.ends_with("/members") => {
                let items: Vec<_> = self
                    .members
                    .iter()
                    .map(|(id, name)| json!({"member_id": id, "name": name}))
                    .collect();
                json!({"code": 0, "msg": "success", "data": {"items": items, "has_more": false}})
            }
            _ if path.starts_with("/open-apis/im/v1/chats/") => {
                let mut groups = self.groups.iter();
                match groups.find(|(id, _)| path.rsplit('/').next() == Some(id)) {
                    Some((_, name)) => {
                        json!({"code": 0, "msg": "success", "data": {"name": name, "chat_mode": "group"}})
                    }
                    None => json!({"code": 232_006, "msg": "Your request specifies a chat_id which is invalid."}),
                }
            }
            _ if let Some(sent) = self.messages.iter().find(|sent| path == format!("{SEND}/{}", sent.id)) => {
                json!({"code": 0, "msg": "success", "data": {"items": [listed_from_bot(sent)]}})
            }
            _ if path.starts_with(SEND) => {
                let in_groups = self.in_groups.iter().map(|(message, _)| message);
                let mut said = in_groups.chain(&self.history);
                match said.find(|message| path.rsplit('/').next() == message["message_id"].as_str()) {
                    Some(message) => {
                        json!({"code": 0, "msg": "success", "data": {"items": [message]}})
                    }
                    None => json!({"code": 230_110, "msg": "The message has been deleted."}),
                }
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
            let lists = method == "GET" && path == SEND;
            let route = if lists {
                let after = target
                    .split_once("page_token=page-")
                    .map_or("0", |(_, at)| at);
                &format!("{LIST} {after}")
            } else {
                path
            };
            if route == SEND {
                state.send_attempts.push(Instant::now());
            }
            if state.hanging.iter().any(|hanging| hanging == path) {
                drop(state);
                return std::future::pending().await;
            }
            let fault = state.faults.iter().position(|fault| fault.path == route);
            if let Some(fault) = fault.and_then(|index| state.faults.remove(index)) {
                (fault.status, fault.headers, fault.body)
            } else if authorized
                && state.presence == Presence::On
                && let Some(bytes) = state.file(&target)
            {
                drop(state);
                return respond(reader, 200, "Content-Type: image/png\r\n", &bytes).await;
            } else {
                let answer = if lists && authorized {
                    state.list(target.split_once('?').map_or("", |(_, query)| query))
                } else if method == "POST" && authorized && path.starts_with(SEND) {
                    state.message(path, target.split_once('?'), &body, size)
                } else if method == "PATCH" && authorized {
                    state.change(path.rsplit('/').next().unwrap(), &body)
                } else {
                    state.answer(self.address, path, authorized, &body)
                };
                if state.lost_answers.front().is_some_and(|lost| lost == route) {
                    state.lost_answers.pop_front();
                    return;
                }
                // Lark answers credentials with 200 whatever it says, and calls with 400.
                let fine = answer["code"] == 0 || path.contains("/auth/") || path.contains("/ws/");
                let status = match answer["code"].as_i64() {
                    _ if fine => 200,
                    Some(2_200) => 500,
                    // What the gateway answers to words that it does not like.
                    None => 403,
                    _ => 400,
                };
                (status, String::new(), answer)
            }
        };
        // Lark's gateway can answer with nothing.
        let answer = if answer.is_null() {
            String::new()
        } else {
            answer.to_string()
        };
        let headers = format!("Content-Type: application/json\r\n{headers}");
        respond(reader, status, &headers, answer.as_bytes()).await;
    }
}

async fn respond(socket: BufReader<TcpStream>, status: u16, headers: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status} Status\r\n{headers}Connection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let _ = socket
        .into_inner()
        .write_all(&[head.as_bytes(), body].concat())
        .await;
}

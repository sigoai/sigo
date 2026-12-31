use sigo_types::id::{
    ChatOptionId, ChatPanelId, ChatQuestionId, ChatRequestId, ChatRowId, ChatSendId, CliSessionId,
    CoreId, EnvironmentId, TerminalId,
};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use prost::Message;
use serde::{Deserialize, Serialize};
use sigo_environment_client::RpcResponseStreamPort;
use sigo_environment_client::{CallError, ChannelError, EnvironmentClient, EnvironmentClientError};
use sigo_protocol::chat::v1 as pb;
use sigo_protocol::chat::v1::chat_service::methods;
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::BoxFuture;
use tokio::runtime::Handle;
use tokio::sync::{Notify, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::state::{ChatRow, ChatState, apply, json, prepend_older};

/// How many of the newest rows a view opens with, and how many `load_older` adds.
const ROWS: u32 = 100;
/// Terminals whose last rows stay in memory after their view closed.
const KEPT_TERMINALS: usize = 20;
/// The pause before the first new try on the same connection; it doubles four times, to eight
/// seconds.
const RETRY: Duration = Duration::from_millis(500);
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a message whose reply was lost may take to show up in the conversation once updates arrive again.
const ARRIVES: Duration = Duration::from_secs(10);
/// An image of 8 MiB over a slow relay.
const IMAGE_TIMEOUT: Duration = Duration::from_mins(5);

/// The connection a Chat view has to its computer. It connects again by itself.
pub trait ChatPort: Send + Sync {
    /// Waits until the connection is open with another generation than `after`. Fails when it will
    /// not open again by itself.
    fn next_generation(
        &self,
        after: Option<u64>,
    ) -> BoxFuture<'_, Result<u64, EnvironmentClientError>>;

    fn call<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>>;

    /// Production and in-memory Chat transports provide different raw response readers.
    /// Opens the stream on the connection as it is; it does not connect.
    fn watch(
        &self,
        request: Vec<u8>,
    ) -> BoxFuture<'_, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>>;
}

impl ChatPort for EnvironmentClient {
    fn next_generation(
        &self,
        after: Option<u64>,
    ) -> BoxFuture<'_, Result<u64, EnvironmentClientError>> {
        Box::pin(self.next_generation(after))
    }

    fn call<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(self.unary_rpc_bytes_once(method, request, timeout))
    }

    fn watch(
        &self,
        request: Vec<u8>,
    ) -> BoxFuture<'_, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        Box::pin(self.open_server_stream_bytes_on_channel(methods::WATCH, request))
    }
}

/// Where Chat finds the connection to the computer a terminal runs on.
pub trait ChatConnect: Send + Sync {
    /// The connection as it is now; `None` while there is none.
    fn port(&self, target: &ChatTarget) -> Option<Arc<dyn ChatPort>>;

    /// Resolves once `port` may answer something else than at the time of this call.
    fn changed(&self) -> BoxFuture<'static, ()>;
}

/// The agent terminal a Chat view shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

/// The answer to one question of a request.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAnswer {
    question_id: ChatQuestionId,
    #[serde(default)]
    option_ids: Vec<ChatOptionId>,
    /// The person's own words.
    #[serde(default)]
    text: String,
}

impl ChatAnswer {
    /// A typed answer from a client that has already validated the question and option IDs.
    #[must_use]
    pub fn new(question_id: ChatQuestionId, option_ids: Vec<ChatOptionId>, text: String) -> Self {
        Self {
            question_id,
            option_ids,
            text,
        }
    }
}

/// What a person types into the open panel.
#[derive(Debug, Clone)]
pub enum ChatPress {
    /// One of the panel's keys.
    Key(String),
    Text(String),
}

/// How the stream of a terminal stands, as in `chat-terminal.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Connection {
    /// No view is open.
    Idle,
    /// Connecting, or connecting again; rows from before still show.
    Waiting,
    /// Updates arrive.
    Live,
    /// The computer answered with an error; it is tried again, sooner with `retry`.
    Failed,
    /// This device lost access.
    Ended,
}

/// A message this device sent, shown until the conversation has it.
#[derive(Debug, Clone, Serialize)]
struct Sent {
    id: ChatSendId,
    text: String,
    images: Vec<String>,
    at: i64,
}

struct Data {
    connection: Connection,
    state: Option<ChatState>,
    sent: Vec<Sent>,
    /// The request this device answered last: its card leaves at once, and nobody else answered it.
    answered_here: Option<ChatRequestId>,
    watches: usize,
    stream: Option<CancellationToken>,
}

/// Everything of [`Data`] that a view draws, except the rows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View<'a> {
    connection: Connection,
    state: Option<&'a ChatState>,
    sent: &'a [Sent],
    answered_here: Option<&'a ChatRequestId>,
}

impl Data {
    fn view(&self) -> Arc<str> {
        json(&View {
            connection: self.connection,
            state: self.state.as_ref(),
            sent: &self.sent,
            answered_here: self.answered_here.as_ref(),
        })
        .into()
    }

    fn rows(&self) -> Arc<[ChatRow]> {
        self.state
            .as_ref()
            .map_or_else(|| Arc::from([]), |state| Arc::clone(&state.rows))
    }

    /// Drops the copies of sent messages that the conversation has now.
    fn drop_arrived(&mut self) {
        let Some(state) = &self.state else { return };
        self.sent.retain(|sent| {
            let queued = state
                .status
                .queued
                .iter()
                .any(|row| row.send_id == sent.id.as_str());
            !queued
                && !state
                    .rows
                    .iter()
                    .any(|row| row.send_id.as_ref() == Some(&sent.id))
        });
    }
}

struct Inner {
    target: ChatTarget,
    /// The computer's name, for a message that says it did not reply.
    computer: String,
    connect: Arc<dyn ChatConnect>,
    data: Mutex<Data>,
    rows: watch::Sender<Arc<[ChatRow]>>,
    view: watch::Sender<Arc<str>>,
    retry: Notify,
    older: tokio::sync::Mutex<()>,
    tasks: TaskTracker,
}

/// One terminal's Chat on this device. Every view of it shares one stream, open while one shows.
#[derive(Clone)]
pub struct ChatTerminal {
    inner: Arc<Inner>,
}

/// An open view. Dropping the last one of a terminal closes the stream; the rows stay.
pub struct ChatWatch {
    inner: Arc<Inner>,
}

impl Drop for ChatWatch {
    fn drop(&mut self) {
        self.inner.update(|data| {
            data.watches = data.watches.saturating_sub(1);
            if data.watches > 0 {
                return;
            }
            if let Some(stream) = data.stream.take() {
                stream.cancel();
            }
            if data.connection != Connection::Ended {
                data.connection = Connection::Idle;
            }
        });
    }
}

impl ChatTerminal {
    #[must_use]
    pub fn new(target: ChatTarget, computer: String, connect: Arc<dyn ChatConnect>) -> Self {
        let data = Data {
            connection: Connection::Idle,
            state: None,
            sent: Vec::new(),
            answered_here: None,
            watches: 0,
            stream: None,
        };
        Self {
            inner: Arc::new(Inner {
                target,
                computer,
                connect,
                rows: watch::Sender::new(data.rows()),
                view: watch::Sender::new(data.view()),
                data: Mutex::new(data),
                retry: Notify::new(),
                older: tokio::sync::Mutex::new(()),
                tasks: TaskTracker::new(),
            }),
        }
    }

    /// Follows the terminal until the returned watch is dropped.
    #[must_use]
    pub fn watch(&self, runtime: &Handle) -> ChatWatch {
        let inner = &self.inner;
        inner.update(|data| {
            data.watches += 1;
            if data.stream.is_none() {
                let stop = CancellationToken::new();
                data.stream = Some(stop.clone());
                data.connection = Connection::Waiting;
                inner.tasks.spawn_on(Arc::clone(inner).run(stop), runtime);
            }
        });
        ChatWatch {
            inner: Arc::clone(inner),
        }
    }

    /// The rows, oldest first.
    #[must_use]
    pub fn rows(&self) -> watch::Receiver<Arc<[ChatRow]>> {
        self.inner.rows.subscribe()
    }

    /// The revision of every row, oldest first, and in the same order the rows whose revision is
    /// after `since`: a reader that has the others up to there needs no more.
    #[must_use]
    pub fn rows_since(&self, since: i64) -> (Vec<i64>, Vec<ChatRow>) {
        let rows = Arc::clone(&self.inner.rows.borrow());
        let revisions = rows.iter().map(|row| row.revision).collect();
        let later = rows.iter().filter(|row| row.revision > since);
        (revisions, later.cloned().collect())
    }

    /// JSON of everything else a view draws: `{connection, state, sent, answeredHere}`, `state`
    /// being a `ChatFull` without its rows, with `clock` beside it.
    #[must_use]
    pub fn view(&self) -> watch::Receiver<Arc<str>> {
        self.inner.view.subscribe()
    }

    /// Tries a failed connection again without waiting.
    pub fn retry(&self) {
        self.inner.retry.notify_waiters();
    }

    /// Puts the rows before the first one in front of it. One at a time.
    pub async fn load_older(&self) -> Result<(), EnvironmentClientError> {
        let inner = &self.inner;
        let Ok(_one) = inner.older.try_lock() else {
            return Ok(());
        };
        let asked = inner.lock().state.as_ref().and_then(|state| {
            let first = state.rows.first().filter(|_| state.older)?;
            Some((state.conversation.clone(), first.id.clone()))
        });
        let Some((conversation, before)) = asked else {
            return Ok(());
        };
        let older = inner
            .call(
                methods::READ_OLDER,
                &pb::ChatServiceReadOlderRequest {
                    terminal: Some(inner.terminal()),
                    conversation: conversation
                        .as_ref()
                        .map_or_else(String::new, CliSessionId::to_string),
                    before: before.to_string(),
                    rows: ROWS,
                },
                CALL_TIMEOUT,
            )
            .await?;
        inner.update(|data| {
            if let Some(state) = &mut data.state
                && state.conversation == conversation
                && state.rows.first().is_some_and(|row| row.id == before)
            {
                prepend_older(state, older)?;
            }
            Ok::<_, sigo_types::id::IdError>(())
        })?;
        Ok(())
    }

    /// JSON of the `ChatDetail` that a row or a step opens to; `null` when it has none.
    pub async fn read_detail(&self, id: ChatRowId) -> Result<String, EnvironmentClientError> {
        let inner = &self.inner;
        let conversation = inner
            .lock()
            .state
            .as_ref()
            .and_then(|state| state.conversation.as_ref().map(CliSessionId::to_string))
            .unwrap_or_default();
        let response: pb::ChatServiceReadDetailResponse = inner
            .call(
                methods::READ_DETAIL,
                &pb::ChatServiceReadDetailRequest {
                    terminal: Some(inner.terminal()),
                    conversation,
                    id: id.into_inner(),
                },
                CALL_TIMEOUT,
            )
            .await?;
        Ok(json(&response.detail))
    }

    /// JSON of the `ChatServiceReadCommandsResponse`: the `/` and `$` list, or why there is none.
    pub async fn read_commands(&self) -> String {
        let inner = &self.inner;
        let response: pb::ChatServiceReadCommandsResponse = inner
            .call(
                methods::READ_COMMANDS,
                &pb::ChatServiceReadCommandsRequest {
                    terminal: Some(inner.terminal()),
                },
                CALL_TIMEOUT,
            )
            .await
            .unwrap_or_else(|_| pb::ChatServiceReadCommandsResponse {
                commands: Vec::new(),
                problem: Some(pb::ChatCommandsProblem {
                    reason: pb::ChatCommandsProblemReason::Failed as i32,
                    text: inner.no_reply("").text,
                }),
            });
        json(&response)
    }

    /// JSON of the `ChatServiceReadChoicesResponse` for one setting.
    pub async fn read_choices(&self, setting: String) -> String {
        let inner = &self.inner;
        let request = pb::ChatServiceReadChoicesRequest {
            terminal: Some(inner.terminal()),
            setting,
        };
        let response: pb::ChatServiceReadChoicesResponse = inner
            .call(methods::READ_CHOICES, &request, CALL_TIMEOUT)
            .await
            .unwrap_or_else(|_| pb::ChatServiceReadChoicesResponse {
                refusal: Some(inner.no_reply("")),
                ..pb::ChatServiceReadChoicesResponse::default()
            });
        json(&response)
    }

    /// Shows the message at once and returns JSON of the `ChatRefusal` when it did not go in, else
    /// `null`, as every call below. It is never sent again by itself.
    pub async fn send(&self, text: String, images: Vec<String>, replace_draft: bool) -> String {
        let inner = &self.inner;
        let Ok(id) = uuid::Uuid::new_v4().to_string().parse::<ChatSendId>() else {
            return json(&Some(inner.no_reply("Not sent.")));
        };
        let command = text.starts_with('/');
        inner.update(|data| {
            data.sent.push(Sent {
                id: id.clone(),
                text: text.clone(),
                images: images.clone(),
                at: now_ms(),
            });
        });
        let sent: Result<pb::ChatServiceSendResponse, _> = inner
            .call(
                methods::SEND,
                &pb::ChatServiceSendRequest {
                    terminal: Some(inner.terminal()),
                    send_id: id.to_string(),
                    text,
                    images,
                    replace_draft,
                },
                CALL_TIMEOUT,
            )
            .await;
        // Only the reply may be lost. Giving the words back then would have them sent twice.
        if sent.is_err() && inner.arrives(&id).await {
            return json(&None::<pb::ChatRefusal>);
        }
        let refusal = inner.refusal("Not sent.", sent.map(|response| response.refusal));
        // A command may leave no row; what it opened is in the status.
        if refusal.is_some() || command {
            inner.update(|data| data.sent.retain(|sent| sent.id != id));
        }
        json(&refusal)
    }

    /// Saves an image on the computer for a later `send`. JSON of `ChatServicePutImageResponse`.
    ///
    /// shortcut: an upload cannot be stopped, add a cancel when large images get common.
    pub async fn put_image(&self, data: Vec<u8>, media_type: String) -> String {
        let inner = &self.inner;
        let request = pb::ChatServicePutImageRequest {
            terminal: Some(inner.terminal()),
            data,
            media_type,
        };
        let response: pb::ChatServicePutImageResponse = inner
            .call(methods::PUT_IMAGE, &request, IMAGE_TIMEOUT)
            .await
            .unwrap_or_else(|_| pb::ChatServicePutImageResponse {
                path: String::new(),
                refusal: Some(inner.no_reply("The image did not upload.")),
            });
        json(&response)
    }

    /// Answers every question of a request together. The card leaves at once and comes back when
    /// the answer did not go in.
    pub async fn answer(&self, request_id: ChatRequestId, answers: Vec<ChatAnswer>) -> String {
        let inner = &self.inner;
        inner.update(|data| data.answered_here = Some(request_id.clone()));
        let answered: Result<pb::ChatServiceAnswerResponse, _> = inner
            .call(
                methods::ANSWER,
                &pb::ChatServiceAnswerRequest {
                    terminal: Some(inner.terminal()),
                    request_id: request_id.to_string(),
                    answers: answers
                        .into_iter()
                        .map(|answer| pb::ChatQuestionAnswer {
                            question_id: answer.question_id.into_inner(),
                            option_ids: answer
                                .option_ids
                                .into_iter()
                                .map(ChatOptionId::into_inner)
                                .collect(),
                            text: answer.text,
                        })
                        .collect(),
                },
                CALL_TIMEOUT,
            )
            .await;
        let refusal = inner.refusal("Not sent.", answered.map(|response| response.refusal));
        if refusal.is_some() {
            inner.update(|data| {
                if data.answered_here.as_ref() == Some(&request_id) {
                    data.answered_here = None;
                }
            });
        }
        json(&refusal)
    }

    pub async fn press(&self, panel_id: ChatPanelId, input: ChatPress) -> String {
        let inner = &self.inner;
        let input = match input {
            ChatPress::Key(key) => pb::chat_service_press_request::Input::Key(key),
            ChatPress::Text(text) => pb::chat_service_press_request::Input::Text(text),
        };
        let request = pb::ChatServicePressRequest {
            terminal: Some(inner.terminal()),
            panel_id: panel_id.into_inner(),
            input: Some(input),
        };
        let pressed: Result<pb::ChatServicePressResponse, _> =
            inner.call(methods::PRESS, &request, CALL_TIMEOUT).await;
        json(&inner.refusal("Not sent.", pressed.map(|response| response.refusal)))
    }

    pub async fn stop(&self) -> String {
        let inner = &self.inner;
        let request = pb::ChatServiceStopRequest {
            terminal: Some(inner.terminal()),
        };
        let stopped: Result<pb::ChatServiceStopResponse, _> =
            inner.call(methods::STOP, &request, CALL_TIMEOUT).await;
        json(&inner.refusal("Not stopped.", stopped.map(|response| response.refusal)))
    }

    pub async fn set(&self, setting: String, choice: String) -> String {
        let inner = &self.inner;
        let request = pb::ChatServiceSetRequest {
            terminal: Some(inner.terminal()),
            setting,
            choice,
        };
        let set: Result<pb::ChatServiceSetResponse, _> =
            inner.call(methods::SET, &request, CALL_TIMEOUT).await;
        json(&inner.refusal("Not changed.", set.map(|response| response.refusal)))
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, Data> {
        self.data.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the data and publishes what a view then draws differently.
    fn update<T>(&self, change: impl FnOnce(&mut Data) -> T) -> T {
        let mut data = self.lock();
        let result = change(&mut data);
        // Rows first: a sent message then never leaves before its row is there.
        put(&self.rows, data.rows());
        put(&self.view, data.view());
        result
    }

    fn terminal(&self) -> TerminalRef {
        TerminalRef {
            environment_id: self.target.environment_id.to_string(),
            core_id: self.target.core_id.to_string(),
            terminal_id: self.target.terminal_id.to_string(),
        }
    }

    fn port(&self) -> Result<Arc<dyn ChatPort>, EnvironmentClientError> {
        let port = self.connect.port(&self.target);
        port.ok_or(ChannelError::NotConnected.into())
    }

    /// One call within `timeout`, connecting included.
    async fn call<A: Message + Default>(
        &self,
        method: &str,
        request: &impl Message,
        timeout: Duration,
    ) -> Result<A, EnvironmentClientError> {
        let port = self.port()?;
        let call = port.call(method, request.encode_to_vec(), timeout);
        let bytes = tokio::time::timeout(timeout, call)
            .await
            .map_err(|_| CallError::deadline())??;
        decode(&bytes)
    }

    fn refusal(
        &self,
        failed: &str,
        response: Result<Option<pb::ChatRefusal>, EnvironmentClientError>,
    ) -> Option<pb::ChatRefusal> {
        response.unwrap_or_else(|_| Some(self.no_reply(failed)))
    }

    /// Whether the conversation shows the message after all. Nobody can tell before the connection is back.
    async fn arrives(&self, id: &ChatSendId) -> bool {
        let here = || !self.lock().sent.iter().any(|sent| &sent.id == id);
        let mut view = self.view.subscribe();
        let mut until = None;
        while !here() {
            let connection = self.lock().connection;
            until = match connection {
                Connection::Live => until.or_else(|| Some(Instant::now() + ARRIVES)),
                Connection::Waiting | Connection::Failed => None,
                _ => return false,
            };
            let changed = match until {
                Some(until) => tokio::time::timeout_at(until, view.changed()).await,
                None => Ok(view.changed().await),
            };
            if !matches!(changed, Ok(Ok(()))) {
                return here();
            }
        }
        true
    }

    fn no_reply(&self, failed: &str) -> pb::ChatRefusal {
        pb::ChatRefusal {
            code: pb::ChatRefusalCode::NotConfirmed.into(),
            text: format!("{failed} {} did not reply.", self.computer)
                .trim_start()
                .to_owned(),
            draft: String::new(),
        }
    }

    /// Follows the terminal until `stop`.
    ///
    /// The stream opens once for each generation of the connection, and at once when another
    /// connection takes its place (ADR-0093). Only a stream that ended on a connection that stays
    /// is opened again after a pause.
    async fn run(self: Arc<Self>, stop: CancellationToken) {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = self.follow_connections(&stop) => {}
        }
    }

    async fn follow_connections(&self, stop: &CancellationToken) {
        let mut replaced = self.connect.changed();
        let mut tried = None;
        let mut failures = 0;
        loop {
            let next = tokio::select! {
                biased;
                () = &mut replaced => {
                    replaced = self.connect.changed();
                    tried = None;
                    continue;
                }
                next = self.next_connection(tried, RETRY * (1 << failures), stop) => next,
            };
            let Some((port, generation)) = next else {
                self.stands(stop, Connection::Ended);
                return;
            };
            failures = if tried == Some(generation) {
                (failures + 1).min(4)
            } else {
                0
            };
            tried = Some(generation);
            let connection = self.follow(&*port, stop, &mut failures).await;
            self.stands(stop, connection);
            if connection == Connection::Ended {
                return;
            }
        }
    }

    /// The connection to open the stream on, and its generation. The generation that was `tried`
    /// comes again after `pause`, or sooner with `retry`. `None` once this device lost access. It
    /// never resolves while only another connection can help.
    async fn next_connection(
        &self,
        tried: Option<u64>,
        pause: Duration,
        stop: &CancellationToken,
    ) -> Option<(Arc<dyn ChatPort>, u64)> {
        let Some(port) = self.connect.port(&self.target) else {
            self.stands(stop, Connection::Waiting);
            return std::future::pending().await;
        };
        if tried.is_some() {
            tokio::select! {
                biased;
                _ = port.next_generation(tried) => {}
                () = self.retry.notified() => {}
                () = tokio::time::sleep(pause) => {}
            }
        }
        let next = tokio::select! {
            biased;
            open = port.next_generation(None) => open,
            () = std::future::ready(()) => {
                self.stands(stop, Connection::Waiting);
                port.next_generation(None).await
            }
        };
        match next {
            Ok(generation) => Some((port, generation)),
            Err(EnvironmentClientError::Channel(ChannelError::DeviceRevoked)) => None,
            Err(_) => {
                self.stands(stop, Connection::Waiting);
                std::future::pending().await
            }
        }
    }

    fn stands(&self, stop: &CancellationToken, connection: Connection) {
        self.update(|data| {
            if !stop.is_cancelled() {
                data.connection = connection;
            }
        });
    }

    /// Reads one stream to its end and says how the terminal stands then.
    async fn follow(
        &self,
        port: &dyn ChatPort,
        stop: &CancellationToken,
        failures: &mut u32,
    ) -> Connection {
        let read = async {
            let request = pb::ChatServiceWatchRequest {
                terminal: Some(self.terminal()),
                rows: ROWS,
            };
            let mut stream = port.watch(request.encode_to_vec()).await?;
            while let Some(bytes) = stream.recv().await? {
                let update: pb::ChatServiceWatchResponse = decode(&bytes)?;
                self.update(|data| {
                    if !stop.is_cancelled() {
                        apply(&mut data.state, update, now_ms())?;
                        data.connection = Connection::Live;
                        data.drop_arrived();
                    }
                    Ok::<_, sigo_types::id::IdError>(())
                })?;
                *failures = 0;
            }
            Ok(())
        };
        let ended: Result<(), EnvironmentClientError> = read.await;
        match &ended {
            Ok(()) => tracing::debug!(reason = "stream closed", "chat stream ended"),
            Err(error) => tracing::debug!(reason = %error, "chat stream ended"),
        }
        ended.map_or_else(|error| standing(&error), |()| Connection::Waiting)
    }
}

/// How a terminal stands after its stream ended with `error`.
fn standing(error: &EnvironmentClientError) -> Connection {
    match error {
        EnvironmentClientError::Channel(ChannelError::DeviceRevoked) => Connection::Ended,
        EnvironmentClientError::Channel(_) | EnvironmentClientError::Closed => Connection::Waiting,
        // A deadline is a failure to show. Any other missing answer, for example from a Host daemon
        // that restarts, only means waiting.
        EnvironmentClientError::Call(call) if call.is_unanswered() && !error.is_deadline() => {
            Connection::Waiting
        }
        EnvironmentClientError::Call(_) => Connection::Failed,
    }
}

fn put<T: PartialEq>(slice: &watch::Sender<T>, next: T) {
    slice.send_if_modified(|shown| {
        let changed = *shown != next;
        if changed {
            *shown = next;
        }
        changed
    });
}

fn decode<A: Message + Default>(bytes: &[u8]) -> Result<A, EnvironmentClientError> {
    A::decode(bytes).map_err(|error| CallError::invalid_decode(error).into())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|now| i64::try_from(now.as_millis()).ok())
        .unwrap_or_default()
}

/// The terminals whose Chat was opened last. A view that opens again draws at once from what it
/// had; nothing is written to disk.
pub struct ChatTerminals {
    connect: Arc<dyn ChatConnect>,
    /// The one opened last at the end.
    recent: Mutex<Vec<ChatTerminal>>,
}

impl ChatTerminals {
    #[must_use]
    pub fn new(connect: Arc<dyn ChatConnect>) -> Self {
        Self {
            connect,
            recent: Mutex::default(),
        }
    }

    /// The one Chat of `target`, on the computer that people call `computer`.
    pub fn open(&self, target: ChatTarget, computer: String) -> ChatTerminal {
        let mut recent = self.recent.lock().unwrap_or_else(PoisonError::into_inner);
        let known = recent.iter().position(|chat| chat.inner.target == target);
        let chat = match known {
            Some(at) => recent.remove(at),
            None => ChatTerminal::new(target, computer, Arc::clone(&self.connect)),
        };
        recent.push(chat.clone());
        if recent.len() > KEPT_TERMINALS
            && let Some(at) = recent
                .iter()
                .position(|chat| chat.inner.lock().watches == 0)
            && at + 1 < recent.len()
        {
            recent.remove(at);
        }
        chat
    }
}

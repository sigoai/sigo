use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use prost::Message as _;
use serde_json::{Value, json};
use sigo_environment_client::EnvironmentClientError;
use sigo_environment_client::transport::{BoxFuture, RpcResponseStreamPort};
use sigo_protocol::chat::v1 as pb;
use sigo_protocol::chat::v1::chat_service::methods;
use sigo_protocol::chat::v1::chat_service_watch_response::Update;
use tokio::runtime::Handle;
use tokio::sync::mpsc;

use crate::{ChatConnect, ChatPort, ChatPress, ChatTarget, ChatTerminal, ChatTerminals};

type Reply = Result<Vec<u8>, EnvironmentClientError>;

/// A computer that answers calls from a list and streams what a test sends.
#[derive(Default)]
struct Computer {
    replies: Mutex<VecDeque<Reply>>,
    calls: Mutex<Vec<(String, Vec<u8>)>>,
    streams: Mutex<VecDeque<Result<mpsc::UnboundedReceiver<Reply>, EnvironmentClientError>>>,
    watched: AtomicUsize,
}

struct Stream(mpsc::UnboundedReceiver<Reply>);

impl RpcResponseStreamPort for Stream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async { self.0.recv().await.transpose() })
    }

    fn cancel(&self) {}
}

impl ChatPort for Computer {
    fn call<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Reply> {
        self.calls
            .lock()
            .unwrap()
            .push((method.to_owned(), request));
        let reply = self.replies.lock().unwrap().pop_front();
        Box::pin(async move {
            match reply {
                Some(reply) => reply,
                None => std::future::pending().await,
            }
        })
    }

    fn watch(
        &self,
        _request: Vec<u8>,
    ) -> BoxFuture<'_, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        self.watched.fetch_add(1, Ordering::Relaxed);
        let stream = self.streams.lock().unwrap().pop_front();
        Box::pin(async move {
            match stream {
                Some(updates) => {
                    let stream: Box<dyn RpcResponseStreamPort> = Box::new(Stream(updates?));
                    Ok(stream)
                }
                None => std::future::pending().await,
            }
        })
    }
}

impl Computer {
    fn stream(&self) -> mpsc::UnboundedSender<Reply> {
        let (sender, receiver) = mpsc::unbounded_channel();
        self.streams.lock().unwrap().push_back(Ok(receiver));
        sender
    }

    fn reply(&self, message: &impl prost::Message) {
        let reply = Ok(message.encode_to_vec());
        self.replies.lock().unwrap().push_back(reply);
    }

    fn chat(self: &Arc<Self>) -> ChatTerminal {
        ChatTerminal::new(target("t1"), "MacBook Pro".to_owned(), self.connect())
    }

    fn connect(self: &Arc<Self>) -> ChatConnect {
        let port: Arc<dyn ChatPort> = Arc::<Self>::clone(self);
        Arc::new(move |_| Some(Arc::clone(&port)))
    }
}

fn target(terminal: &str) -> ChatTarget {
    ChatTarget {
        environment_id: "env".to_owned(),
        core_id: "core".to_owned(),
        terminal_id: terminal.to_owned(),
    }
}

fn reply_row(id: &str) -> pb::ChatRow {
    pb::ChatRow {
        id: id.to_owned(),
        kind: Some(pb::chat_row::Kind::Reply(pb::ChatReply::default())),
        ..pb::ChatRow::default()
    }
}

fn you_row(send_id: &str) -> pb::ChatRow {
    pb::ChatRow {
        kind: Some(pb::chat_row::Kind::You(pb::ChatYou {
            send_id: send_id.to_owned(),
            ..pb::ChatYou::default()
        })),
        ..reply_row("a")
    }
}

fn full(rows: Vec<pb::ChatRow>, older: bool) -> Vec<u8> {
    update(Update::Full(pb::ChatFull {
        conversation: "c1".to_owned(),
        rows,
        older,
        status: Some(pb::ChatStatus::default()),
        ..pb::ChatFull::default()
    }))
}

fn update(update: Update) -> Vec<u8> {
    pb::ChatServiceWatchResponse {
        now: 1,
        update: Some(update),
    }
    .encode_to_vec()
}

fn view(chat: &ChatTerminal) -> Value {
    serde_json::from_str(&chat.view().borrow()).unwrap()
}

fn ids(chat: &ChatTerminal) -> Vec<String> {
    chat.rows()
        .borrow()
        .iter()
        .map(|row| row.id.to_string())
        .collect()
}

/// Lets every ready task run, without moving the clock past a retry.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(1)).await;
}

#[tokio::test(start_paused = true)]
async fn views_share_a_stream_and_the_rows_stay_after_the_last_one_closes() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let chat = computer.chat();
    let first = chat.watch(&Handle::current());
    let second = chat.watch(&Handle::current());
    assert_eq!(view(&chat)["connection"], "waiting");
    updates.send(Ok(full(vec![reply_row("a")], false))).unwrap();
    settle().await;
    assert_eq!(computer.watched.load(Ordering::Relaxed), 1);
    assert_eq!(view(&chat)["connection"], "live");
    assert_eq!(ids(&chat), ["a"]);

    drop(first);
    assert_eq!(view(&chat)["connection"], "live");
    drop(second);
    settle().await;
    assert!(updates.is_closed());
    assert_eq!(view(&chat)["connection"], "idle");
    assert_eq!(ids(&chat), ["a"]);
}

#[tokio::test(start_paused = true)]
async fn a_lost_stream_is_opened_again_and_an_error_waits_for_the_person() {
    let computer = Arc::new(Computer::default());
    let first = computer.stream();
    let chat = computer.chat();
    let _watch = chat.watch(&Handle::current());
    first.send(Ok(full(vec![reply_row("a")], false))).unwrap();
    settle().await;
    first
        .send(Err(EnvironmentClientError::Transport(String::new())))
        .unwrap();
    settle().await;
    assert_eq!(view(&chat)["connection"], "waiting");
    assert_eq!(ids(&chat), ["a"]);

    computer
        .streams
        .lock()
        .unwrap()
        .push_back(Err(EnvironmentClientError::Domain {
            code: "rpc_status_12".to_owned(),
            message: String::new(),
        }));
    tokio::time::sleep(Duration::from_millis(500)).await;
    settle().await;
    assert_eq!(view(&chat)["connection"], "failed");

    let again = computer.stream();
    chat.retry();
    again.send(Ok(full(vec![reply_row("b")], false))).unwrap();
    settle().await;
    assert_eq!(view(&chat)["connection"], "live");
    assert_eq!(ids(&chat), ["b"]);
}

#[tokio::test(start_paused = true)]
async fn an_older_computer_and_a_lost_access_are_not_tried_again() {
    for (error, connection) in [
        (
            EnvironmentClientError::Domain {
                code: "rpc_status_11".to_owned(),
                message: String::new(),
            },
            "unsupported",
        ),
        (EnvironmentClientError::DeviceRevoked, "ended"),
    ] {
        let computer = Arc::new(Computer::default());
        computer.streams.lock().unwrap().push_back(Err(error));
        let chat = computer.chat();
        let _watch = chat.watch(&Handle::current());
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(view(&chat)["connection"], connection);
        assert_eq!(computer.watched.load(Ordering::Relaxed), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn a_sent_message_shows_until_its_row_or_a_refusal_is_there() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let chat = computer.chat();
    let _watch = chat.watch(&Handle::current());
    updates.send(Ok(full(Vec::new(), false))).unwrap();
    computer.reply(&pb::ChatServiceSendResponse::default());
    settle().await;
    assert_eq!(chat.send("hi".to_owned(), Vec::new(), false).await, "null");
    let sent = view(&chat)["sent"].clone();
    assert_eq!(sent[0]["text"], "hi");
    let changed = pb::ChatChanged {
        added: vec![you_row(sent[0]["id"].as_str().unwrap())],
        ..pb::ChatChanged::default()
    };
    updates.send(Ok(update(Update::Changed(changed)))).unwrap();
    settle().await;
    assert_eq!(view(&chat)["sent"], json!([]));

    computer.reply(&pb::ChatServiceSendResponse {
        refusal: Some(pb::ChatRefusal {
            code: pb::ChatRefusalCode::Draft.into(),
            draft: "half".to_owned(),
            ..pb::ChatRefusal::default()
        }),
    });
    let refusal = chat.send("again".to_owned(), Vec::new(), false).await;
    let refusal: Value = serde_json::from_str(&refusal).unwrap();
    assert_eq!(refusal, json!({ "code": 2, "text": "", "draft": "half" }));
    assert_eq!(view(&chat)["sent"], json!([]));
}

#[tokio::test(start_paused = true)]
async fn a_message_whose_reply_was_lost_waits_for_its_row_before_it_is_given_back() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let chat = computer.chat();
    let _watch = chat.watch(&Handle::current());
    updates.send(Ok(full(Vec::new(), false))).unwrap();
    settle().await;
    let lost = || Err(EnvironmentClientError::Transport(String::new()));
    let send = || {
        computer.replies.lock().unwrap().push_back(lost());
        let chat = chat.clone();
        tokio::spawn(async move { chat.send("hi".to_owned(), Vec::new(), false).await })
    };

    let arrived = send();
    // The connection goes with the reply, and the row comes over the next one.
    updates.send(lost()).unwrap();
    let again = computer.stream();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let id = view(&chat)["sent"][0]["id"].as_str().unwrap().to_owned();
    assert!(!arrived.is_finished());
    again.send(Ok(full(vec![you_row(&id)], false))).unwrap();
    assert_eq!(arrived.await.unwrap(), "null");
    assert_eq!(view(&chat)["sent"], json!([]));

    // The time to show up starts when updates arrive again.
    let missing = send();
    again.send(lost()).unwrap();
    let back = computer.stream();
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert!(!missing.is_finished());
    back.send(Ok(full(Vec::new(), false))).unwrap();
    tokio::time::sleep(Duration::from_secs(9)).await;
    assert!(!missing.is_finished());
    assert_eq!(view(&chat)["sent"].as_array().unwrap().len(), 1);
    let refusal: Value = serde_json::from_str(&missing.await.unwrap()).unwrap();
    assert_eq!(refusal["code"], 6);
    assert_eq!(refusal["text"], "Not sent. MacBook Pro did not reply.");
    assert_eq!(view(&chat)["sent"], json!([]));
    assert_eq!(computer.calls.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn an_update_with_the_status_only_keeps_the_rows() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let chat = computer.chat();
    let _watch = chat.watch(&Handle::current());
    updates.send(Ok(full(vec![reply_row("a")], false))).unwrap();
    updates.send(Ok(full(Vec::new(), true))).unwrap();
    settle().await;
    assert_eq!(ids(&chat), ["a"]);
    assert_eq!(view(&chat)["state"]["older"], false);
    // A conversation that was cleared has no older rows either.
    updates.send(Ok(full(Vec::new(), false))).unwrap();
    settle().await;
    assert_eq!(ids(&chat), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn an_answered_card_leaves_at_once_and_comes_back_when_the_computer_does_not_reply() {
    let computer = Arc::new(Computer::default());
    let chat = computer.chat();
    let answering = chat.clone();
    let answer = tokio::task::JoinSet::from_iter([async move {
        let answers = serde_json::from_value(json!([{ "questionId": "q1", "optionIds": ["o1"] }]));
        answering.answer("r1".to_owned(), answers.unwrap()).await
    }]);
    settle().await;
    assert_eq!(view(&chat)["answeredHere"], "r1");
    let (method, request) = computer.calls.lock().unwrap().remove(0);
    assert_eq!(method, methods::ANSWER);
    let request = pb::ChatServiceAnswerRequest::decode(request.as_slice()).unwrap();
    assert_eq!(request.terminal.unwrap().terminal_id, "t1");
    assert_eq!(request.answers[0].option_ids, ["o1"]);

    let refusal: Value = serde_json::from_str(&answer.join_all().await.remove(0)).unwrap();
    assert_eq!(refusal["code"], 6);
    assert_eq!(refusal["text"], "Not sent. MacBook Pro did not reply.");
    assert_eq!(view(&chat)["answeredHere"], Value::Null);
}

#[tokio::test(start_paused = true)]
async fn older_rows_are_read_once_at_a_time_and_only_while_there_are_any() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let chat = computer.chat();
    let _watch = chat.watch(&Handle::current());
    updates.send(Ok(full(vec![reply_row("b")], true))).unwrap();
    settle().await;
    computer.reply(&pb::ChatServiceReadOlderResponse {
        rows: vec![reply_row("a")],
        older: false,
    });
    let (first, second) = tokio::join!(chat.load_older(), chat.load_older());
    first.unwrap();
    second.unwrap();
    chat.load_older().await.unwrap();
    assert_eq!(ids(&chat), ["a", "b"]);
    assert_eq!(computer.calls.lock().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_key_and_a_text_for_the_panel_are_told_apart() {
    let computer = Arc::new(Computer::default());
    let chat = computer.chat();
    for input in [
        ChatPress::Key("esc".to_owned()),
        ChatPress::Text("y".to_owned()),
    ] {
        computer.reply(&pb::ChatServicePressResponse::default());
        assert_eq!(chat.press("p1".to_owned(), input).await, "null");
    }
    let sent: Vec<_> = computer
        .calls
        .lock()
        .unwrap()
        .iter()
        .map(|(_, request)| {
            let request = pb::ChatServicePressRequest::decode(request.as_slice()).unwrap();
            request.input.unwrap()
        })
        .collect();
    assert_eq!(
        sent,
        [
            pb::chat_service_press_request::Input::Key("esc".to_owned()),
            pb::chat_service_press_request::Input::Text("y".to_owned()),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_closed_terminal_keeps_its_rows_until_twenty_others_were_opened() {
    let computer = Arc::new(Computer::default());
    let updates = computer.stream();
    let terminals = ChatTerminals::new(computer.connect());
    let open = |id: &str| terminals.open(target(id), String::new());
    let watch = open("t1").watch(&Handle::current());
    updates.send(Ok(full(vec![reply_row("a")], false))).unwrap();
    settle().await;
    for at in 0..30 {
        let _closed = open(&format!("other{at}"));
    }
    // An open view keeps its terminal.
    assert_eq!(ids(&open("t1")), ["a"]);
    drop(watch);
    for at in 0..19 {
        let _closed = open(&format!("other{at}"));
    }
    assert_eq!(ids(&open("t1")), ["a"]);
    for at in 0..20 {
        let _closed = open(&format!("other{at}"));
    }
    assert_eq!(ids(&open("t1")), Vec::<String>::new());
}

#[tokio::test(start_paused = true)]
async fn the_command_list_comes_with_what_each_entry_is_or_why_there_is_none() {
    let computer = Arc::new(Computer::default());
    let chat = computer.chat();
    let read = async || serde_json::from_str::<Value>(&chat.read_commands().await).unwrap();
    computer.reply(&pb::ChatServiceReadCommandsResponse {
        commands: vec![
            pb::ChatCommand {
                name: "/design".to_owned(),
                kind: pb::ChatCommandKind::Skill as i32,
                source: pb::ChatCommandSource::Project as i32,
                aliases: vec!["/draw".to_owned()],
                ..pb::ChatCommand::default()
            },
            // As an older Host daemon sends it.
            pb::ChatCommand {
                name: "/model".to_owned(),
                ..pb::ChatCommand::default()
            },
        ],
        problem: None,
    });
    assert_eq!(
        read().await,
        json!({
            "commands": [
                {"name": "/design", "description": "", "hint": "", "kind": 2, "source": 1, "aliases": ["/draw"]},
                {"name": "/model", "description": "", "hint": "", "kind": 0, "source": 0, "aliases": []},
            ],
            "problem": null,
        })
    );
    computer.reply(&pb::ChatServiceReadCommandsResponse {
        commands: Vec::new(),
        problem: Some(pb::ChatCommandsProblem {
            reason: pb::ChatCommandsProblemReason::Unsupported as i32,
            text: "Not here.".to_owned(),
        }),
    });
    assert_eq!(
        read().await["problem"],
        json!({"reason": 2, "text": "Not here."})
    );
    computer
        .replies
        .lock()
        .unwrap()
        .push_back(Err(EnvironmentClientError::Transport(String::new())));
    assert_eq!(
        read().await["problem"],
        json!({"reason": 1, "text": "MacBook Pro did not reply."})
    );
}

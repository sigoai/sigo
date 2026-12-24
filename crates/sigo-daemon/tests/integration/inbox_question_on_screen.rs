//! A named answer reaches only the question on the screen, against a live isolated `herdr-core` (`hc`): an agent can
//! ask again within one blocked request, and the computer does not always know that the earlier question was answered.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sigo_channel::session::MuxSession;
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, RunningDaemon, start_daemon};
use sigo_host_core::ensure_private_socket_dir;
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentRequest, GetInboxRequest, GetInboxResponse, InboxEntry, InboxQuickReplyInput,
    InboxQuickReplyInputKind, InboxRequestStatus, ReplyInboxRequest, ReplyInboxResponse,
    StreamInboxRequest, StreamInboxResponse, inbox_service::methods as inbox_methods,
    stream_inbox_response,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use uuid::Uuid;

use crate::inbox_early_and_marks::{connect_local_unix_mux, resolve_hc, run_hc};

/// Stands in for Antigravity, whose questions the computer reads from the screen. Each key answers the question on
/// the screen and draws the next one. It reports `blocked` once, so all of them share one request.
const AGENT: &str = r"
import os, sys, tty
def ask(number):
    print('\x1b[2J\x1b[HRequesting permission for:\r\n   touch file-%d\r\n\r\nRun this command?\r\n'
          '> 1. Yes, run command\r\n  2. No, cancel\r\n\r\n  \u2191/\u2193 Navigate \u00b7 tab Amend\r\n' % number,
          end='', flush=True)
tty.setraw(0)
number = 1
ask(number)
print('\x1b]7501;state=blocked:app=antigravity:kind=permission\x1b\\', end='', flush=True)
with open(sys.argv[1], 'ab', buffering=0) as typed:
    while key := os.read(0, 1):
        typed.write(key)
        number += 1
        ask(number)
";

/// What clients call the question about `file-<number>`.
fn question(number: u32) -> String {
    format!(
        r#"[["$ touch file-{number}"],"Run this command?",[{{"key":"1","text":"Yes, run command"}},{{"key":"2","text":"No, cancel"}}],null]"#
    )
}

struct Fixture {
    hc: String,
    root: PathBuf,
    hc_socket: PathBuf,
    address: String,
    daemon: Option<Box<RunningDaemon>>,
    session: MuxSession,
    client: RpcClient,
    /// The next keys reach the core, and the connection breaks before the core can say so.
    lose_next_receipt: Arc<AtomicBool>,
}

impl Fixture {
    async fn start() -> Option<Self> {
        let Some(hc) = resolve_hc() else {
            eprintln!("skipping real-hc question test: hc not found");
            return None;
        };
        let root = PathBuf::from("/tmp").join(format!("sigo-question-e2e-{}", Uuid::new_v4()));
        let state_dir = root.join("state");
        ensure_private_socket_dir(&root).unwrap();
        ensure_private_socket_dir(&state_dir).unwrap();
        let hc_socket = root.join("hc.sock");
        run_hc(&hc, &root, &hc_socket, &["server", "start"]);
        let agent = root.join("agent.py");
        fs::write(&agent, AGENT).unwrap();
        let started: serde_json::Value = serde_json::from_str(&run_hc(
            &hc,
            &root,
            &hc_socket,
            &[
                "run",
                "--bg",
                "--no-parent",
                "--no-notify",
                "python3",
                "-u",
                agent.to_str().unwrap(),
                root.join("typed").to_str().unwrap(),
            ],
        ))
        .unwrap();
        let address = started["address"].as_str().unwrap().to_owned();
        let lose_next_receipt = Arc::new(AtomicBool::new(false));
        let proxied = root.join("proxy.sock");
        proxy_core(&hc_socket, &proxied, Arc::clone(&lose_next_receipt));

        let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
            state_dir,
            app_version: "0.1.0-test".to_owned(),
            host: "cli".to_owned(),
            managed: false,
            core_config: CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![proxied],
            },
            handoff_path: None,
            inbox_snooze_ms: 60_000,
            replica_credential_reader: None,
        })
        .await
        else {
            run_hc(&hc, &root, &hc_socket, &["server", "stop"]);
            panic!("daemon failed to start");
        };
        let session = connect_local_unix_mux(&daemon.socket_path).await;
        let client = RpcClient::new(session.clone());
        Some(Self {
            hc,
            root,
            hc_socket,
            address,
            daemon: Some(daemon),
            session,
            client,
            lose_next_receipt,
        })
    }

    /// The request as a client shows it, once its first question can be read.
    async fn request(&self) -> AgentRequest {
        for _ in 0..200 {
            let got: Result<GetInboxResponse, RpcError> = self
                .client
                .unary(
                    inbox_methods::GET_INBOX,
                    &GetInboxRequest {},
                    RpcCallOptions::default(),
                )
                .await;
            let entry = got
                .ok()
                .and_then(|got| got.inbox)
                .and_then(|inbox| inbox.entries.into_iter().find(|entry| self.is_agent(entry)));
            if let Some(entry) = entry
                && entry.permission.is_some()
                && let Some(request) = entry.request
            {
                return request;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the agent never asked");
    }

    fn is_agent(&self, entry: &InboxEntry) -> bool {
        entry
            .reference
            .as_ref()
            .is_some_and(|reference| reference.terminal_id == self.address)
    }

    async fn answer(&self, request: &AgentRequest, question: String) -> Result<i32, RpcError> {
        self.client
            .unary::<_, ReplyInboxResponse>(
                inbox_methods::REPLY_INBOX,
                &ReplyInboxRequest {
                    request: Some(request.clone()),
                    input: Some(InboxQuickReplyInput {
                        kind: InboxQuickReplyInputKind::Key as i32,
                        value: "1".to_owned(),
                        keys: Vec::new(),
                    }),
                    question,
                },
                RpcCallOptions::default(),
            )
            .await
            .map(|reply| reply.status)
    }

    fn typed(&self) -> String {
        fs::read_to_string(self.root.join("typed")).unwrap_or_default()
    }

    /// Waits until the agent asks about `file-<number>`, without the computer reading the screen.
    async fn shows(&self, number: u32) {
        let wanted = format!("touch file-{number}");
        for _ in 0..200 {
            let screen = run_hc(
                &self.hc,
                &self.root,
                &self.hc_socket,
                &["read", &self.address],
            );
            if screen.contains(&wanted) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the agent never asked about file-{number}");
    }

    fn press(&self, key: &str) {
        run_hc(
            &self.hc,
            &self.root,
            &self.hc_socket,
            &["keys", &self.address, key],
        );
    }

    async fn stop(mut self) {
        self.session.close("test done");
        if let Some(daemon) = self.daemon.take() {
            daemon.stop().await;
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        run_hc(&self.hc, &self.root, &self.hc_socket, &["server", "stop"]);
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn holds(bytes: &[u8], method: &str) -> bool {
    bytes
        .windows(method.len())
        .any(|window| window == method.as_bytes())
}

/// Passes everything between the computer and its core, and can lose the receipt of one key.
fn proxy_core(core: &Path, proxied: &Path, lose_next_receipt: Arc<AtomicBool>) {
    let listener = UnixListener::bind(proxied).unwrap();
    let core = core.to_owned();
    tokio::spawn(async move {
        while let Ok((computer, _)) = listener.accept().await {
            let Ok(core) = UnixStream::connect(&core).await else {
                continue;
            };
            tokio::spawn(pass(computer, core, Arc::clone(&lose_next_receipt)));
        }
    });
}

async fn pass(computer: UnixStream, core: UnixStream, lose_next_receipt: Arc<AtomicBool>) {
    let (mut from_computer, mut to_computer) = computer.into_split();
    let (mut from_core, mut to_core) = core.into_split();
    let back = tokio::spawn(async move {
        let _ = tokio::io::copy(&mut from_core, &mut to_computer).await;
    });
    let mut buffer = vec![0; 65_536];
    let mut screen_read = None;
    while let Ok(length @ 1..) = from_computer.read(&mut buffer).await {
        let sent = &buffer[..length];
        if holds(sent, "terminal.read") {
            screen_read = Some(Instant::now());
        }
        let keys = holds(sent, "terminal.keys");
        if keys && let Some(read) = screen_read {
            eprintln!(
                "keys left {:?} after the screen was asked for",
                read.elapsed()
            );
        }
        let lose = keys && lose_next_receipt.swap(false, Ordering::SeqCst);
        if lose {
            back.abort();
        }
        if to_core.write_all(sent).await.is_err() {
            break;
        }
        if lose {
            // The core has to act on the keys before its connection ends.
            tokio::time::sleep(Duration::from_millis(300)).await;
            break;
        }
    }
    back.abort();
}

#[tokio::test]
async fn an_answer_to_a_question_answered_at_the_keyboard_sends_no_key_against_real_core() {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let request = fixture.request().await;
    let mut feed = fixture
        .client
        .server_stream::<_, StreamInboxResponse>(
            inbox_methods::STREAM_INBOX,
            &StreamInboxRequest {
                resume_cursor: None,
                enable_resume: false,
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("open StreamInbox");
    let first = feed.recv().await.unwrap().expect("first snapshot");
    assert!(matches!(
        first.event,
        Some(stream_inbox_response::Event::Snapshot(_))
    ));

    fixture.press("1");
    fixture.shows(2).await;
    let late = fixture.answer(&request, question(1)).await;
    assert_eq!(late.unwrap(), InboxRequestStatus::Superseded as i32);
    // The refusal also brings the current question to everyone who still sees the earlier one.
    let shown = tokio::time::timeout(Duration::from_secs(5), async {
        while let Ok(Some(frame)) = feed.recv().await {
            let entries = match frame.event {
                Some(stream_inbox_response::Event::Snapshot(inbox)) => inbox.entries,
                Some(stream_inbox_response::Event::Entry(entry)) => vec![entry],
                _ => Vec::new(),
            };
            let command = entries
                .into_iter()
                .find(|entry| fixture.is_agent(entry))
                .and_then(|entry| entry.permission)
                .and_then(|permission| permission.command);
            if command.as_deref() == Some("touch file-2") {
                return true;
            }
        }
        false
    })
    .await;
    let after_late = fixture.typed();
    let current = fixture.answer(&request, question(2)).await;
    fixture.shows(3).await;
    let after_current = fixture.typed();
    feed.cancel();
    fixture.stop().await;

    assert_eq!(after_late, "1", "only the keyboard's own key");
    assert_eq!(shown, Ok(true), "the feed shows the current question");
    assert_eq!(current.unwrap(), InboxRequestStatus::Sent as i32);
    assert_eq!(after_current, "11");
}

#[tokio::test]
async fn an_answer_whose_first_send_has_an_unknown_outcome_sends_no_key_to_the_next_question_against_real_core()
 {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let request = fixture.request().await;
    fixture.lose_next_receipt.store(true, Ordering::SeqCst);
    let unknown = fixture.answer(&request, question(1)).await;
    fixture.shows(2).await;
    // The computer reads its core again before it can answer.
    let mut again = fixture.answer(&request, question(1)).await;
    for _ in 0..100 {
        if again.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        again = fixture.answer(&request, question(1)).await;
    }
    assert_eq!(again.unwrap(), InboxRequestStatus::Superseded as i32);
    let after_again = fixture.typed();
    let current = fixture.answer(&request, question(2)).await;
    fixture.shows(3).await;
    let after_current = fixture.typed();
    fixture.stop().await;

    let unknown = unknown.expect_err("the receipt was lost");
    assert!(
        format!("{unknown:?}").contains("outcome_unknown"),
        "{unknown:?}"
    );
    assert_eq!(after_again, "1", "only the first send");
    assert_eq!(current.unwrap(), InboxRequestStatus::Sent as i32);
    assert_eq!(after_current, "11");
}

#[tokio::test]
async fn an_answer_that_names_no_question_is_sent_as_before_against_real_core() {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let request = fixture.request().await;
    fixture.press("1");
    fixture.shows(2).await;
    let unnamed = fixture.answer(&request, String::new()).await;
    fixture.shows(3).await;
    let typed = fixture.typed();
    fixture.stop().await;

    assert_eq!(unnamed.unwrap(), InboxRequestStatus::Sent as i32);
    assert_eq!(typed, "11");
}

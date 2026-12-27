//! An answer in Chat reaches only the question it is for, against a live isolated `herdr-core` (`hc`): an agent can ask
//! again within one blocked request, and the computer does not always know that the earlier question was answered.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sigo_channel::session::MuxSession;
use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, RunningDaemon, start_daemon};
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::chat::v1::chat_service::methods as chat_methods;
use sigo_protocol::chat::v1::chat_service_watch_response::Update;
use sigo_protocol::chat::v1::chat_status::Phase;
use sigo_protocol::chat::v1::{
    ChatQuestionAnswer, ChatRefusalCode, ChatRequest, ChatServiceAnswerRequest,
    ChatServiceAnswerResponse, ChatServiceWatchRequest, ChatServiceWatchResponse,
};
use sigo_protocol::environment::v1::CoreSourceKind;
use sigo_protocol::terminals::v1::{
    AgentRequest, GetInboxRequest, GetInboxResponse, InboxEntry, InboxQuickReplyInput,
    InboxQuickReplyInputKind, InboxRequestStatus, ReplyInboxRequest, ReplyInboxResponse,
    TerminalRef, inbox_service::methods as inbox_methods,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, ServerResponseStream};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use uuid::Uuid;

use crate::inbox_early_and_marks::{connect_local_unix_mux, resolve_hc, run_hc};

/// Stands in for Antigravity, whose questions the computer reads from the screen. Each key answers the question on
/// the screen and draws the next one. It reports `blocked` once, so all of them share one request.
///
/// Chat reads only a version it knows, and asks the program in the terminal for it. So this one answers `--version`
/// and runs under its own path instead of the interpreter's: the test must not need the real agent on the computer.
const AGENT: &str = r#"#!/usr/bin/perl
use strict;
$| = 1;
my ($typed, $renamed) = @ARGV;
if ($typed eq '--version') { print "1.6.0\n"; exit; }
exit 1 if $typed =~ /^-/;
exec { $^X } $0, $0, $typed, 'renamed' unless $renamed;
sub ask {
    print "\e[2J\e[HRequesting permission for:\r\n   touch file-$_[0]\r\n\r\nRun this command?\r\n",
        "> 1. Yes, run command\r\n  2. No, cancel\r\n\r\n",
        "  \xe2\x86\x91/\xe2\x86\x93 Navigate \xc2\xb7 tab Amend\r\nesc to cancel\r\n";
}
system('stty', 'raw', '-echo');
my $number = 1;
ask($number);
print "\e]7501;state=blocked:app=antigravity:kind=permission\e\\";
open(my $log, '>>', $typed) or die;
while (sysread(STDIN, my $key, 1)) {
    syswrite($log, $key);
    ask(++$number);
}
"#;

/// The same agent, with so much in color above its question that the core sends the screen in several pieces. The
/// characters have three bytes, so that some of them lie across a cut.
fn agent_with_a_full_screen() -> String {
    let above = r#"\e[2J\e[H", (map { my $row = $_; (map { "\e[38;2;$row;$_;9m\xe4\xbf\xae\xe2\x94\x82" } 1 .. 60), "\e[0m\r\n" } 1 .. 100), "\r\nRequesting"#;
    let agent = AGENT.replace(r"\e[2J\e[HRequesting", above);
    assert_ne!(agent, AGENT);
    agent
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
        Self::start_with(AGENT).await
    }

    async fn start_with(script: &str) -> Option<Self> {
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
        let agent = root.join("agy");
        fs::write(&agent, script).unwrap();
        fs::set_permissions(&agent, fs::Permissions::from_mode(0o755)).unwrap();
        let started: serde_json::Value = serde_json::from_str(&run_hc(
            &hc,
            &root,
            &hc_socket,
            &[
                "run",
                "--bg",
                "--no-parent",
                "--no-notify",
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
            remote_updater: None,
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

    /// A Quick reply says which blocked request it is for, not which of its questions.
    async fn quick_reply(&self, request: &AgentRequest) -> Result<i32, RpcError> {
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
                },
                RpcCallOptions::default(),
            )
            .await
            .map(|reply| reply.status)
    }

    async fn terminal(&self) -> TerminalRef {
        self.request().await.reference.expect("a reference")
    }

    async fn chat(&self, terminal: &TerminalRef) -> ServerResponseStream<ChatServiceWatchResponse> {
        self.client
            .server_stream(
                chat_methods::WATCH,
                &ChatServiceWatchRequest {
                    terminal: Some(terminal.clone()),
                    rows: 30,
                },
                RpcCallOptions::default(),
            )
            .await
            .expect("watch the chat")
    }

    /// Says Yes to `request`. None when it worked.
    async fn say_yes(
        &self,
        terminal: &TerminalRef,
        request: &ChatRequest,
    ) -> Option<ChatRefusalCode> {
        let question = &request.questions[0];
        self.client
            .unary::<_, ChatServiceAnswerResponse>(
                chat_methods::ANSWER,
                &ChatServiceAnswerRequest {
                    terminal: Some(terminal.clone()),
                    request_id: request.id.clone(),
                    answers: vec![ChatQuestionAnswer {
                        question_id: question.id.clone(),
                        option_ids: vec![question.options[0].id.clone()],
                        text: String::new(),
                    }],
                },
                RpcCallOptions::default(),
            )
            .await
            .expect("the computer answers")
            .refusal
            .map(|refusal| refusal.code())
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

/// The question about `file-<number>`, once the chat shows it.
async fn asks(
    chat: &mut ServerResponseStream<ChatServiceWatchResponse>,
    number: u32,
) -> ChatRequest {
    let wanted = format!("touch file-{number}");
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let update = chat.recv().await.unwrap().expect("the chat goes on").update;
            let status = match update {
                Some(Update::Full(full)) => full.status,
                Some(Update::Changed(changed)) => changed.status,
                None => None,
            };
            if let Some(request) =
                status
                    .and_then(|status| status.phase)
                    .and_then(|phase| match phase {
                        Phase::Asking(asking) => asking.request,
                        _ => None,
                    })
                && request.command == wanted
            {
                return request;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the chat never asked about file-{number}"))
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_question_below_a_full_screen_is_read_whole_and_answered() {
    let Some(fixture) = Fixture::start_with(&agent_with_a_full_screen()).await else {
        return;
    };
    let terminal = fixture.terminal().await;
    let mut chat = fixture.chat(&terminal).await;
    for number in 1..=3 {
        let request = asks(&mut chat, number).await;
        assert_eq!(request.questions[0].options.len(), 2, "{request:?}");
        assert_eq!(fixture.say_yes(&terminal, &request).await, None);
    }
    fixture.shows(4).await;
    fixture.stop().await;
}

#[tokio::test]
async fn an_answer_to_a_question_answered_at_the_keyboard_sends_no_key_against_real_core() {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let terminal = fixture.terminal().await;
    let mut chat = fixture.chat(&terminal).await;
    let first = asks(&mut chat, 1).await;

    fixture.press("1");
    fixture.shows(2).await;
    let late = fixture.say_yes(&terminal, &first).await;
    let after_late = fixture.typed();
    let second = asks(&mut chat, 2).await;
    let current = fixture.say_yes(&terminal, &second).await;
    fixture.shows(3).await;
    let after_current = fixture.typed();
    chat.cancel();
    fixture.stop().await;

    assert_eq!(late, Some(ChatRefusalCode::Stale));
    assert_eq!(after_late, "1", "only the keyboard's own key");
    assert_eq!(current, None);
    assert_eq!(after_current, "1\r");
}

#[tokio::test]
async fn an_answer_whose_first_send_has_an_unknown_outcome_sends_no_key_to_the_next_question_against_real_core()
 {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let terminal = fixture.terminal().await;
    let mut chat = fixture.chat(&terminal).await;
    let first = asks(&mut chat, 1).await;
    fixture.lose_next_receipt.store(true, Ordering::SeqCst);
    let unknown = fixture.say_yes(&terminal, &first).await;
    fixture.shows(2).await;
    let second = asks(&mut chat, 2).await;
    let again = fixture.say_yes(&terminal, &first).await;
    let after_again = fixture.typed();
    let current = fixture.say_yes(&terminal, &second).await;
    fixture.shows(3).await;
    let after_current = fixture.typed();
    chat.cancel();
    fixture.stop().await;

    assert_eq!(unknown, Some(ChatRefusalCode::NotConfirmed));
    assert_eq!(again, Some(ChatRefusalCode::Stale));
    assert_eq!(after_again, "\r", "only the first send");
    assert_eq!(current, None);
    assert_eq!(after_current, "\r\r");
}

#[tokio::test]
async fn a_quick_reply_goes_to_the_question_on_the_screen_once_against_real_core() {
    let Some(fixture) = Fixture::start().await else {
        return;
    };
    let request = fixture.request().await;
    fixture.press("1");
    fixture.shows(2).await;
    let first = fixture.quick_reply(&request).await;
    fixture.shows(3).await;
    let second = fixture.quick_reply(&request).await;
    let typed = fixture.typed();
    fixture.stop().await;

    assert_eq!(first.unwrap(), InboxRequestStatus::Sent as i32);
    assert_eq!(second.unwrap(), InboxRequestStatus::Handled as i32);
    assert_eq!(typed, "11");
}

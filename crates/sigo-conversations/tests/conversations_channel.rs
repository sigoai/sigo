//! Black-box contract tests for `sigo-conversations` through its public facade:
//! Claude/Codex session discovery, transcript tailing, Chat view RPC, image cancellation,
//! Stop, Control commands/config, Relay revocation teardown, and the ACP Chat bridge.

use std::collections::HashMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::json;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_conversations::{
    AnswerClaim, AnswerKeyFailure, CallerContextPort, ChatHandlerHolder, ConversationAccessPort,
    Conversations, ConversationsConfig, InboxSeenPort, NativeCallerInput, NativeCallerPane,
    PortFuture, TerminalFacts, TerminalInputPort,
};
use sigo_protocol::conversations::v1::{
    ChannelEndReason, ChannelRequest, ChannelResponse, CloseConversation,
    ConversationsServiceClient, ConversationsServiceServer, GetCallerContextRequest, ImageCancel,
    ImageSlice, LoadOlder, MessageKind, NoticeTone, OpenConversation, ReadSuggestion, SendMessage,
    StopTurn, UnavailableReason, channel_request, channel_response, conversation_entry,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_rpc::{
    BidiStream, RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcRouter,
    TerminalOwnerCall, Trailer, WorkbenchCall,
};
use sigo_types::time::UnixMs;
use tokio::net::UnixStream;
use tokio::sync::watch;
use uuid::Uuid;

const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[derive(Default)]
struct FakeTerminalState {
    facts: HashMap<String, TerminalFacts>,
    sent_texts: Vec<String>,
    sent_keys: Vec<Vec<String>>,
    screen_text: String,
    interrupt_outcome: String,
    put_dir: PathBuf,
    saved_images: AtomicU64,
}

struct FakeTerminal {
    environment_id: String,
    state: Arc<StdMutex<FakeTerminalState>>,
}

impl FakeTerminal {
    fn new(environment_id: &str, state: Arc<StdMutex<FakeTerminalState>>) -> Self {
        Self {
            environment_id: environment_id.to_owned(),
            state,
        }
    }
}

impl TerminalInputPort for FakeTerminal {
    fn environment_id(&self) -> String {
        self.environment_id.clone()
    }

    fn resolve_terminal_facts<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalFacts>> {
        let facts = self
            .state
            .lock()
            .unwrap()
            .facts
            .get(&reference.terminal_id)
            .cloned();
        Box::pin(async move { facts })
    }

    fn read_terminal_text<'a>(
        &'a self,
        _reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<String>> {
        let text = self.state.lock().unwrap().screen_text.clone();
        Box::pin(async move { Some(text) })
    }

    fn send_chat_message<'a>(
        &'a self,
        _reference: &'a TerminalRef,
        text: String,
        clear_lines: Option<usize>,
    ) -> PortFuture<'a, Result<(), sigo_protocol::conversations::v1::SendFailureReason>> {
        let mut state = self.state.lock().unwrap();
        if let Some(lines) = clear_lines {
            state.sent_keys.push(vec!["ctrl+u".to_owned(); lines]);
        }
        state.sent_texts.push(text);
        Box::pin(async { Ok(()) })
    }

    fn stop_turn<'a>(
        &'a self,
        _reference: &'a TerminalRef,
    ) -> PortFuture<'a, Result<(), sigo_protocol::conversations::v1::StopFailureReason>> {
        let outcome = self.state.lock().unwrap().interrupt_outcome.clone();
        Box::pin(async move {
            if outcome == "stopped" {
                Ok(())
            } else {
                Err(sigo_protocol::conversations::v1::StopFailureReason::NotStopped)
            }
        })
    }

    fn press_answer_key<'a>(
        &'a self,
        _reference: &'a TerminalRef,
        key: &'a str,
    ) -> PortFuture<'a, Result<(), AnswerKeyFailure>> {
        self.state
            .lock()
            .unwrap()
            .sent_keys
            .push(vec![key.to_owned()]);
        Box::pin(async { Ok(()) })
    }

    fn save_terminal_image<'a>(
        &'a self,
        _reference: &'a TerminalRef,
        media_type: &'a str,
        bytes: &'a [u8],
        _cancel: watch::Receiver<bool>,
    ) -> PortFuture<'a, Result<String, sigo_protocol::conversations::v1::ImageFailureReason>> {
        let state = self.state.lock().unwrap();
        let ext = media_type.rsplit('/').next().unwrap_or("bin");
        let n = state.saved_images.fetch_add(1, Ordering::Relaxed);
        let dest = state.put_dir.join(format!("image-{n}.{ext}"));
        fs::write(&dest, bytes).unwrap();
        let quoted = format!("'{}'", dest.display());
        Box::pin(async move { Ok(quoted) })
    }
}

#[derive(Default)]
struct FakeInboxState {
    credits: Vec<ChatHandlerHolder>,
    claims: Vec<ChatHandlerHolder>,
    restores: usize,
}

struct FakeInbox {
    state: Arc<StdMutex<FakeInboxState>>,
}

impl InboxSeenPort for FakeInbox {
    fn credit_chat_handler(&self, _reference: &TerminalRef, holder: ChatHandlerHolder) {
        self.state.lock().unwrap().credits.push(holder);
    }

    fn claim_answer_handler(
        &self,
        _reference: &TerminalRef,
        holder: ChatHandlerHolder,
        _since_ms: Option<UnixMs>,
    ) -> Result<AnswerClaim, sigo_types::error::DomainError> {
        self.state.lock().unwrap().claims.push(holder);
        Ok(AnswerClaim::new(()))
    }

    fn restore_answer_handler(&self, _reference: &TerminalRef, _claim: AnswerClaim) {
        self.state.lock().unwrap().restores += 1;
    }
}

struct TestWorkbenchCtx {
    call: RpcContext,
    session_id: String,
}

impl RpcCapability for TestWorkbenchCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl WorkbenchCall for TestWorkbenchCtx {
    fn rpc_context(&self) -> &RpcContext {
        &self.call
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> String {
        self.session_id.clone()
    }
}

#[derive(Clone)]
struct TestLocalCtx {
    input: NativeCallerInput,
}

impl RpcCapability for TestLocalCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl TerminalOwnerCall for TestLocalCtx {
    fn terminal_peer(&self) -> Arc<dyn std::any::Any + Send + Sync> {
        Arc::new(self.input.clone())
    }
}

struct FakeAccess;

impl ConversationAccessPort for FakeAccess {
    fn may_control(&self, _session_id: &str) -> bool {
        true
    }

    fn holder(&self, session_id: &str) -> ChatHandlerHolder {
        if session_id.starts_with("relay:") {
            ChatHandlerHolder::Device {
                name: Some("phone".to_owned()),
            }
        } else {
            ChatHandlerHolder::Computer
        }
    }
}

struct FakeContext {
    input: NativeCallerInput,
}

impl CallerContextPort for FakeContext {
    fn native_caller_input(
        &self,
        peer: Arc<dyn std::any::Any + Send + Sync>,
    ) -> PortFuture<'_, NativeCallerInput> {
        let input = peer
            .downcast_ref::<NativeCallerInput>()
            .cloned()
            .unwrap_or_else(|| self.input.clone());
        Box::pin(async move { input })
    }
}

#[derive(Clone)]
struct DummyCtx;

impl RpcCapability for DummyCtx {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FakeCaller {
    Owner,
    Revokable,
}

struct FakeAuthorizer {
    native_input: NativeCallerInput,
    revocation: watch::Receiver<bool>,
}

impl RpcAuthorizer for FakeAuthorizer {
    type Caller = FakeCaller;
    type PublicCtx = DummyCtx;
    type LocalOwnerCtx = TestLocalCtx;
    type RelayDeviceCtx = DummyCtx;
    type TrustedRelayCtx = DummyCtx;
    type WorkbenchCtx = TestWorkbenchCtx;
    type RuntimeInternalCtx = DummyCtx;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        (*caller == FakeCaller::Revokable).then(|| self.revocation.clone())
    }

    fn authorize_public(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_local_owner(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        Ok(TestLocalCtx {
            input: self.native_input.clone(),
        })
    }

    fn authorize_relay_device(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        let session_id = match caller {
            FakeCaller::Owner => "local",
            FakeCaller::Revokable => "relay:phone",
        };
        Ok(TestWorkbenchCtx {
            call: context,
            session_id: session_id.to_owned(),
        })
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        Ok(DummyCtx)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

fn spawn_router(
    auth: FakeAuthorizer,
    service: Conversations,
    caller: FakeCaller,
) -> (RpcClient, MuxSession, tokio::task::JoinHandle<()>) {
    let router =
        Arc::new(RpcRouter::new(auth).with_service(ConversationsServiceServer::new(service)));
    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_session = MuxSession::open_local_unix(
        server_sock,
        SessionRole::Responder,
        SessionOptions::default(),
    )
    .unwrap();
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let dispatch = tokio::spawn(async move {
        while let Some(stream) = server_session.accept_stream().await {
            let router = Arc::clone(&router);
            tokio::spawn(async move {
                router.dispatch_stream(stream, &caller).await;
            });
        }
    });
    (
        RpcClient::new(client_session.clone()),
        client_session,
        dispatch,
    )
}

async fn recv_response(
    stream: &mut BidiStream<ChannelRequest, ChannelResponse>,
) -> Option<ChannelResponse> {
    tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .expect("timed out waiting for ChannelResponse")
        .expect("rpc stream error")
}

fn seed_claude_home(claude_home: &Path, session_id: &str, transcript_entries: usize) -> PathBuf {
    fs::create_dir_all(claude_home.join("sessions")).unwrap();
    fs::create_dir_all(claude_home.join("projects/-work-app")).unwrap();
    let transcript = claude_home
        .join("projects/-work-app")
        .join(format!("{session_id}.jsonl"));
    let mut f = fs::File::create(&transcript).unwrap();
    for i in 1..=transcript_entries {
        writeln!(
            f,
            "{}",
            json!({
                "type": "assistant",
                "uuid": format!("note-{i}"),
                "isSidechain": false,
                "message": { "role": "assistant", "content": [{ "type": "text", "text": format!("Note {i}") }] }
            })
        )
        .unwrap();
    }
    fs::write(
        claude_home.join("sessions/4242.json"),
        serde_json::to_string(&json!({
            "pid": 4242,
            "sessionId": session_id,
            "cwd": "/work/app"
        }))
        .unwrap(),
    )
    .unwrap();
    transcript
}

fn seed_codex(state_dir: &Path, root: &Path) -> (String, String, PathBuf, PathBuf) {
    let codex_reports = state_dir.join("codex-chat");
    fs::create_dir_all(&codex_reports).unwrap();
    let token = "019b0000-0000-7000-8000-000000000099";
    let session = "019b0000-0000-7000-8000-0000000000aa";
    let rollout = root.join("codex.rollout.jsonl");
    fs::write(
        &rollout,
        format!(
            "{}\n{}\n",
            json!({ "type": "session_meta", "payload": { "id": session, "cwd": "/work/app", "cli_version": "0.175.0" } }),
            json!({ "type": "event_msg", "payload": { "type": "item_completed", "item": { "type": "UserMessage", "id": "cu1", "content": [{ "type": "text", "text": "Fix bug" }] } } }),
        ),
    )
    .unwrap();
    fs::write(
        codex_reports.join(format!("{token}.json")),
        serde_json::to_string(&json!({
            "session_id": session,
            "transcript_path": rollout.to_string_lossy(),
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        codex_reports.join(format!("{token}.permission.json")),
        serde_json::to_string(&json!({
            "hook_event_name": "PermissionRequest",
            "session_id": session,
            "tool_name": "Bash",
            "tool_input": { "command": "git push", "description": "Push changes" }
        }))
        .unwrap(),
    )
    .unwrap();
    (token.to_owned(), session.to_owned(), rollout, codex_reports)
}

#[tokio::test]
async fn channel_supports_claude_codex_images_and_control_flow() {
    let root = temp_dir("sigo-conv-int");
    let state_dir = root.join("state");
    let claude_home = root.join(".claude");
    let put_dir = root.join("staged");
    fs::create_dir_all(&state_dir).unwrap();
    fs::create_dir_all(&put_dir).unwrap();

    let claude_session = "00000000-0000-4000-8000-000000000042";
    let claude_transcript = seed_claude_home(&claude_home, claude_session, 210);
    let (codex_token, codex_session, codex_rollout, _codex_reports) = seed_codex(&state_dir, &root);

    let publisher_account = "publisher-test-account";
    let publisher_service = "https://publisher.test";
    let env_id = "env-test-1";
    let rule = "─".repeat(40);

    let terminal_state = Arc::new(StdMutex::new(FakeTerminalState {
        facts: HashMap::from([
            (
                "t-claude".to_owned(),
                TerminalFacts {
                    app: Some("claude-code".to_owned()),
                    pid: Some(4242),
                    ..TerminalFacts::default()
                },
            ),
            (
                "t-codex".to_owned(),
                TerminalFacts {
                    app: Some("codex".to_owned()),
                    pid: Some(1002),
                    labels: std::collections::BTreeMap::from([(
                        "sigo.codex-chat".to_owned(),
                        codex_token.clone(),
                    )]),
                    ..TerminalFacts::default()
                },
            ),
            (
                "t-publisher".to_owned(),
                TerminalFacts {
                    app: Some("codex".to_owned()),
                    pid: Some(7777),
                    labels: std::collections::BTreeMap::from([(
                        "sigo.codex-chat".to_owned(),
                        codex_token.clone(),
                    )]),
                    ..TerminalFacts::default()
                },
            ),
            ("t-plain".to_owned(), TerminalFacts::default()),
        ]),
        sent_texts: Vec::new(),
        sent_keys: Vec::new(),
        screen_text: format!("{rule}\n❯\u{00a0}run the tests\n{rule}\n"),
        interrupt_outcome: "stopped".to_owned(),
        put_dir: put_dir.clone(),
        saved_images: AtomicU64::new(0),
    }));
    let inbox_state = Arc::new(StdMutex::new(FakeInboxState::default()));

    let config = ConversationsConfig::new(
        claude_home.clone(),
        state_dir.join("codex-chat"),
        state_dir.join("chat-bridges"),
    );
    let native_input = NativeCallerInput {
        is_native_unix: true,
        environment_id: Some(env_id.to_owned()),
        account_id: Some(publisher_account.to_owned()),
        service_origin: Some(publisher_service.to_owned()),
        pane: Some(NativeCallerPane {
            environment_id: env_id.parse().unwrap(),
            core_id: "core-mock-1".parse().unwrap(),
            terminal_id: "t-publisher".parse().unwrap(),
            agent: Some("codex".to_owned()),
            foreground_pid: Some(7777),
            created_at: Some(1_700_000_000_003),
        }),
    };
    let service = Conversations::new(
        config,
        Arc::new(FakeTerminal::new(env_id, Arc::clone(&terminal_state))),
        Arc::new(FakeInbox {
            state: Arc::clone(&inbox_state),
        }),
        Arc::new(FakeAccess),
        Arc::new(FakeContext {
            input: native_input.clone(),
        }),
    );
    let (revoke_tx, revoke_rx) = watch::channel(false);
    let auth = FakeAuthorizer {
        native_input,
        revocation: revoke_rx.clone(),
    };
    let (rpc, _session, dispatch) = spawn_router(auth, service, FakeCaller::Owner);
    let client = ConversationsServiceClient::new(rpc);

    let context = client
        .get_caller_context(&GetCallerContextRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(context.environment_id, env_id);
    assert_eq!(context.account_id.as_deref(), Some(publisher_account));
    assert_eq!(context.service_origin.as_deref(), Some(publisher_service));
    let terminal = context
        .terminal
        .expect("native caller matches the reported pane");
    assert_eq!(terminal.terminal_id, "t-publisher");
    let conversation = context
        .conversation
        .expect("Codex report confirms the conversation");
    assert_eq!(conversation.agent, "codex");
    assert_eq!(conversation.id, codex_session);

    let mut call = client.channel(RpcCallOptions::default()).unwrap();

    // Claude subscription: 200 latest entries + older page of remaining 10.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(TerminalRef {
                environment_id: env_id.to_owned(),
                core_id: "core-mock-1".to_owned(),
                terminal_id: "t-claude".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let opened = recv_response(&mut call).await.unwrap();
    assert_eq!(opened.id, 1);
    match opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, claude_session);
            assert_eq!(ev.entries.len(), 200);
            assert!(ev.more);
        }
        other => panic!("expected Opened, got {other:?}"),
    }

    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Older(LoadOlder { seq: 1 })),
    })
    .await
    .unwrap();
    let older = recv_response(&mut call).await.unwrap();
    match older.payload {
        Some(channel_response::Payload::Older(ev)) => {
            assert_eq!(ev.seq, 1);
            assert_eq!(ev.entries.len(), 10);
            assert!(!ev.more);
        }
        other => panic!("expected Older, got {other:?}"),
    }

    // Live transcript append streams without reopening.
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&claude_transcript)
            .unwrap();
        writeln!(
            f,
            "{}",
            json!({
                "type": "assistant",
                "uuid": "live-1",
                "isSidechain": false,
                "message": { "role": "assistant", "content": [{ "type": "text", "text": "live update" }] }
            })
        )
        .unwrap();
    }
    let live = recv_response(&mut call).await.unwrap();
    match live.payload {
        Some(channel_response::Payload::Entries(ev)) => assert_eq!(ev.entries.len(), 1),
        other => panic!("expected Entries, got {other:?}"),
    }

    // Send clears input then pastes.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 2,
            text: "hello agent".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 2
    ));
    {
        let state = terminal_state.lock().unwrap();
        assert_eq!(state.sent_texts.as_slice(), ["hello agent"]);
        assert_eq!(state.sent_keys, Vec::<Vec<String>>::new());
    }
    assert_eq!(
        inbox_state.lock().unwrap().credits,
        vec![ChatHandlerHolder::Computer]
    );

    // Suggestion reads screen text.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Suggestion(ReadSuggestion {
            seq: 3,
        })),
    })
    .await
    .unwrap();
    let suggestion = recv_response(&mut call).await.unwrap();
    match suggestion.payload {
        Some(channel_response::Payload::Suggestion(ev)) => {
            assert_eq!(ev.seq, 3);
            assert_eq!(ev.text.as_deref(), Some("run the tests"));
        }
        other => panic!("expected Suggestion, got {other:?}"),
    }

    // Stop calls terminal interrupt.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Stop(StopTurn { seq: 4 })),
    })
    .await
    .unwrap();
    let stopped = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        stopped.payload,
        Some(channel_response::Payload::Stopped(s)) if s.seq == 4
    ));

    // Image upload followed by image_cancel leaves only the valid second image.
    let png = BASE64_STANDARD.decode(TINY_PNG_B64).unwrap();
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Image(ImageSlice {
            seq: 5,
            media_type: "image/png".to_owned(),
            total: u32::try_from(png.len()).unwrap(),
            offset: 0,
            data: png[..16].to_vec(),
            last: false,
        })),
    })
    .await
    .unwrap();
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::ImageCancel(ImageCancel {
            seq: 5,
        })),
    })
    .await
    .unwrap();
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Image(ImageSlice {
            seq: 6,
            media_type: "image/png".to_owned(),
            total: u32::try_from(png.len()).unwrap(),
            offset: 0,
            data: png.clone(),
            last: true,
        })),
    })
    .await
    .unwrap();
    let saved = recv_response(&mut call).await.unwrap();
    match saved.payload {
        Some(channel_response::Payload::ImageSaved(ev)) => {
            assert_eq!(ev.seq, 6);
            assert!(ev.path.starts_with('\'') && ev.path.ends_with('\''));
        }
        other => panic!("expected ImageSaved for seq=6, got {other:?}"),
    }
    assert_eq!(fs::read_dir(&put_dir).unwrap().count(), 1);

    // Codex subscription reads rollout + PermissionRequest hook report.
    call.send(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(TerminalRef {
                environment_id: env_id.to_owned(),
                core_id: "core-mock-1".to_owned(),
                terminal_id: "t-codex".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let codex_opened = recv_response(&mut call).await.unwrap();
    assert_eq!(codex_opened.id, 2);
    match codex_opened.payload {
        Some(channel_response::Payload::Opened(ev)) => {
            assert_eq!(ev.conversation_id, codex_session);
            assert_eq!(ev.entries.len(), 2);
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Message(ref m)) if m.kind == MessageKind::User as i32
            ));
            assert!(matches!(
                ev.entries[1].kind,
                Some(conversation_entry::Kind::Permission(ref p)) if p.question == "Push changes"
            ));
        }
        other => panic!("expected Codex Opened, got {other:?}"),
    }

    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&codex_rollout)
            .unwrap();
        writeln!(
            f,
            "{}",
            json!({ "type": "event_msg", "payload": { "type": "turn_aborted", "turn_id": "t99", "reason": "interrupted" } })
        )
        .unwrap();
    }
    let aborted = recv_response(&mut call).await.unwrap();
    assert_eq!(aborted.id, 2);
    match aborted.payload {
        Some(channel_response::Payload::Entries(ev)) => {
            assert!(matches!(
                ev.entries[0].kind,
                Some(conversation_entry::Kind::Notice(ref n)) if n.tone == NoticeTone::Stopped as i32
            ));
        }
        other => panic!("expected Codex Stopped notice, got {other:?}"),
    }

    // Plain terminal is refused with NotAgentTerminal.
    call.send(&ChannelRequest {
        id: 3,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(TerminalRef {
                environment_id: env_id.to_owned(),
                core_id: "core-mock-1".to_owned(),
                terminal_id: "t-plain".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let plain = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        plain.payload,
        Some(channel_response::Payload::Unavailable(u))
            if u.reason == UnavailableReason::NotAgentTerminal as i32
    ));

    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.send(&ChannelRequest {
        id: 2,
        payload: Some(channel_request::Payload::Close(CloseConversation {})),
    })
    .await
    .unwrap();
    call.close_requests();
    assert!(recv_response(&mut call).await.is_none());

    // Relay revocation tears down a live channel with EndEvent { AccessRevoked }.
    let (rpc, _relay_session, _relay_dispatch) = spawn_router(
        FakeAuthorizer {
            native_input: NativeCallerInput::default(),
            revocation: revoke_rx,
        },
        Conversations::new(
            ConversationsConfig::new(
                claude_home.clone(),
                state_dir.join("codex-chat"),
                state_dir.join("chat-bridges"),
            ),
            Arc::new(FakeTerminal::new(env_id, Arc::clone(&terminal_state))),
            Arc::new(FakeInbox {
                state: Arc::clone(&inbox_state),
            }),
            Arc::new(FakeAccess),
            Arc::new(FakeContext {
                input: NativeCallerInput::default(),
            }),
        ),
        FakeCaller::Revokable,
    );
    let relay_client = ConversationsServiceClient::new(rpc);
    let mut relay_call = relay_client.channel(RpcCallOptions::default()).unwrap();
    relay_call
        .send(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(TerminalRef {
                    environment_id: env_id.to_owned(),
                    core_id: "core-mock-1".to_owned(),
                    terminal_id: "t-claude".to_owned(),
                }),
                resume: None,
            })),
        })
        .await
        .unwrap();
    let first = recv_response(&mut relay_call).await.unwrap();
    assert!(matches!(
        first.payload,
        Some(channel_response::Payload::Opened(_))
    ));
    revoke_tx.send(true).unwrap();
    let end = recv_response(&mut relay_call).await.unwrap();
    assert_eq!(end.id, 0);
    assert!(matches!(
        end.payload,
        Some(channel_response::Payload::End(e))
            if e.reason == ChannelEndReason::AccessRevoked as i32
    ));
    assert!(recv_response(&mut relay_call).await.is_none());

    dispatch.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn send_guards_terminal_drafts_and_blocking_screens() {
    let root = temp_dir("sigo-conv-draft");
    let state_dir = root.join("state");
    let claude_home = root.join(".claude");
    fs::create_dir_all(&state_dir).unwrap();
    let claude_session = "00000000-0000-4000-8000-000000000043";
    seed_claude_home(&claude_home, claude_session, 3);
    let env_id = "env-draft";
    let rule = "─".repeat(40);
    let terminal_state = Arc::new(StdMutex::new(FakeTerminalState {
        facts: HashMap::from([(
            "t-claude".to_owned(),
            TerminalFacts {
                app: Some("claude-code".to_owned()),
                pid: Some(4242),
                ..TerminalFacts::default()
            },
        )]),
        sent_texts: Vec::new(),
        sent_keys: Vec::new(),
        screen_text: format!("{rule}\n❯\u{00a0}run the tests\n{rule}\n"),
        interrupt_outcome: "stopped".to_owned(),
        put_dir: root.join("staged"),
        saved_images: AtomicU64::new(0),
    }));
    let config = ConversationsConfig::new(
        claude_home.clone(),
        state_dir.join("codex-chat"),
        state_dir.join("chat-bridges"),
    );
    let service = Conversations::new(
        config,
        Arc::new(FakeTerminal::new(env_id, Arc::clone(&terminal_state))),
        Arc::new(FakeInbox {
            state: Arc::new(StdMutex::new(FakeInboxState::default())),
        }),
        Arc::new(FakeAccess),
        Arc::new(FakeContext {
            input: NativeCallerInput::default(),
        }),
    );
    let (_tx, rx) = watch::channel(false);
    let auth = FakeAuthorizer {
        native_input: NativeCallerInput::default(),
        revocation: rx,
    };
    let (rpc, _session, dispatch) = spawn_router(auth, service, FakeCaller::Owner);
    let client = ConversationsServiceClient::new(rpc);
    let mut call = client.channel(RpcCallOptions::default()).unwrap();
    let reference = TerminalRef {
        environment_id: env_id.to_owned(),
        core_id: "core-mock-1".to_owned(),
        terminal_id: "t-claude".to_owned(),
    };
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(reference),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(_))
    ));

    // Normal input: sends directly with zero clear keys.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 1,
            text: "first".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 1
    ));

    // User-typed draft: rejected with draft text and zero input sent.
    terminal_state.lock().unwrap().screen_text = format!("{rule}\n❯ fix the bug\n{rule}\n");
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 2,
            text: "second".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let refused = recv_response(&mut call).await.unwrap();
    match refused.payload {
        Some(channel_response::Payload::SendFailed(failed)) => {
            assert_eq!(failed.seq, 2);
            assert_eq!(
                failed.reason,
                sigo_protocol::conversations::v1::SendFailureReason::HasDraft as i32
            );
            assert_eq!(failed.draft.as_deref(), Some("fix the bug"));
        }
        other => panic!("expected SendFailed HasDraft, got {other:?}"),
    }
    assert!(
        terminal_state.lock().unwrap().sent_texts == ["first"],
        "draft rejection must send no text"
    );

    // Explicit replacement clears exactly the draft lines, then sends.
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 3,
            text: "replacement".to_owned(),
            replace_draft: true,
        })),
    })
    .await
    .unwrap();
    let sent = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        sent.payload,
        Some(channel_response::Payload::Sent(s)) if s.seq == 3
    ));
    {
        let state = terminal_state.lock().unwrap();
        assert_eq!(state.sent_texts, ["first", "replacement"]);
        assert_eq!(state.sent_keys, vec![vec!["ctrl+u".to_owned()]]);
    }

    // Blocking update screen: zero keys/text, SendFailed(Blocked), NeedsTerminal event.
    terminal_state.lock().unwrap().screen_text = "Update available\nUpdate now\nSkip\n".to_owned();
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Send(SendMessage {
            seq: 4,
            text: "blocked".to_owned(),
            replace_draft: false,
        })),
    })
    .await
    .unwrap();
    let mut saw_blocked = false;
    let mut saw_needs_terminal = false;
    while !(saw_blocked && saw_needs_terminal) {
        let Ok(Some(frame)) =
            tokio::time::timeout(Duration::from_millis(500), recv_response(&mut call)).await
        else {
            break;
        };
        match frame.payload {
            Some(channel_response::Payload::NeedsTerminal(event)) => {
                saw_needs_terminal = event.active;
            }
            Some(channel_response::Payload::SendFailed(failed)) => {
                assert_eq!(failed.seq, 4);
                assert_eq!(
                    failed.reason,
                    sigo_protocol::conversations::v1::SendFailureReason::Blocked as i32
                );
                saw_blocked = true;
            }
            other => panic!("unexpected frame while waiting for blocked send: {other:?}"),
        }
    }
    assert!(saw_blocked);
    assert!(saw_needs_terminal);
    {
        let state = terminal_state.lock().unwrap();
        assert_eq!(state.sent_texts, ["first", "replacement"]);
        assert_eq!(state.sent_keys.len(), 1);
    }

    dispatch.abort();
    let _ = fs::remove_dir_all(&root);
}

/// Codex accepts its own completion popup on Enter while the cursor sits in a `$skill` or `@file`
/// token, which leaves the message as an unsent draft (measured on codex-cli 0.179.0, SIGO-1302).
/// A message ending in a space has no open popup, so Chat pastes Codex messages that way.
#[tokio::test]
async fn codex_messages_are_pasted_with_the_completion_popup_closed() {
    let root = temp_dir("sigo-conv-codex-send");
    let state_dir = root.join("state");
    fs::create_dir_all(&state_dir).unwrap();
    let (codex_token, _session, _rollout, _reports) = seed_codex(&state_dir, &root);
    let env_id = "env-codex-send";
    let terminal_state = Arc::new(StdMutex::new(FakeTerminalState {
        facts: HashMap::from([(
            "t-codex".to_owned(),
            TerminalFacts {
                app: Some("codex".to_owned()),
                pid: Some(1002),
                labels: std::collections::BTreeMap::from([(
                    "sigo.codex-chat".to_owned(),
                    codex_token,
                )]),
                ..TerminalFacts::default()
            },
        )]),
        sent_texts: Vec::new(),
        sent_keys: Vec::new(),
        screen_text: "› Ask Codex to do anything\n\n  GPT · proj · master · Context 0% used\n"
            .to_owned(),
        interrupt_outcome: "stopped".to_owned(),
        put_dir: root.join("staged"),
        saved_images: AtomicU64::new(0),
    }));
    let service = Conversations::new(
        ConversationsConfig::new(
            root.join(".claude"),
            state_dir.join("codex-chat"),
            state_dir.join("chat-bridges"),
        ),
        Arc::new(FakeTerminal::new(env_id, Arc::clone(&terminal_state))),
        Arc::new(FakeInbox {
            state: Arc::new(StdMutex::new(FakeInboxState::default())),
        }),
        Arc::new(FakeAccess),
        Arc::new(FakeContext {
            input: NativeCallerInput::default(),
        }),
    );
    let (_tx, rx) = watch::channel(false);
    let auth = FakeAuthorizer {
        native_input: NativeCallerInput::default(),
        revocation: rx,
    };
    let (rpc, _session, dispatch) = spawn_router(auth, service, FakeCaller::Owner);
    let client = ConversationsServiceClient::new(rpc);
    let mut call = client.channel(RpcCallOptions::default()).unwrap();
    call.send(&ChannelRequest {
        id: 1,
        payload: Some(channel_request::Payload::Open(OpenConversation {
            reference: Some(TerminalRef {
                environment_id: env_id.to_owned(),
                core_id: "core-mock-1".to_owned(),
                terminal_id: "t-codex".to_owned(),
            }),
            resume: None,
        })),
    })
    .await
    .unwrap();
    let opened = recv_response(&mut call).await.unwrap();
    assert!(matches!(
        opened.payload,
        Some(channel_response::Payload::Opened(_))
    ));

    let messages = [
        "$design",
        "please run $design-review",
        "look at @README",
        "$design alpha beta",
        "already spaced ",
    ];
    for (index, text) in messages.iter().enumerate() {
        let seq = u64::try_from(index).unwrap() + 1;
        call.send(&ChannelRequest {
            id: 1,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text: (*text).to_owned(),
                replace_draft: false,
            })),
        })
        .await
        .unwrap();
        let sent = recv_response(&mut call).await.unwrap();
        assert!(
            matches!(sent.payload, Some(channel_response::Payload::Sent(s)) if s.seq == seq),
            "message {text:?} was not sent"
        );
    }
    assert_eq!(
        terminal_state.lock().unwrap().sent_texts,
        [
            "$design ",
            "please run $design-review ",
            "look at @README ",
            "$design alpha beta ",
            "already spaced ",
        ]
    );

    dispatch.abort();
    let _ = fs::remove_dir_all(&root);
}

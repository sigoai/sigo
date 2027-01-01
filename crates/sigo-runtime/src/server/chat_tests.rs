mod apart;
mod attachments;
mod carried;
mod files;
mod follow_ups;
mod group_pictures;
mod groups;
mod inbox;
mod lark;
mod lark_cards;
mod lark_decisions;
mod lark_direct;
mod lark_groups;
mod lark_pictures;
mod lark_recovery;
mod lark_topics;
mod log;
mod moved_pictures;
mod moving;
mod notices;
mod recall;
mod routines;
mod slots;
mod telegram_pictures;
mod topics;

use super::{
    Arc, MuxSession, PathBuf, RuntimeHostConfig, RuntimeHostError, RuntimeLifecycle,
    SessionOptions, SessionRole, UnixStream, serve_runtime_unix_stream_with_lifecycle,
};
use serde_json::{Value, json};
use sigo_bots::ModelAccessPort;
use sigo_chat_apps::test_support::{Boundary, Conflict, FakeTelegram, NEW_TOKEN, PATIENCE, TOKEN};
use sigo_model_access::{ModelReadiness, ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::{
    BotAvatar, BotsServiceClient, CreateBotRequest, SendBotMessageRequest,
};
use sigo_protocol::chat_apps::v1::{
    ChatAccount, ChatAccountStatus, ChatAppsServiceClient, ConnectChatAccountRequest,
    GetPairingLinkRequest, ListChatAccountsRequest, RemoveChatAccountRequest, TelegramCredential,
    connect_chat_account_request::Credential,
};
use sigo_protocol::runtime::v1::{IdleCheckRequest, RuntimeInternalServiceClient};
use sigo_rpc::{RpcCallOptions, RpcClient};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use sigo_types::{
    BoxFuture,
    id::{BotId, CredentialId},
    secret::SecretString,
};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

/// A model that does not answer while the test runs.
const STUCK: Duration = Duration::from_secs(3600);

pub(super) fn in_a_test(
    config: sigo_bots::Config,
    model: Option<&Arc<dyn ModelAccessPort>>,
) -> sigo_bots::Config {
    let config = config
        .with_pictures(Arc::new(PicturesHere))
        // Never those of whoever runs the tests.
        .with_cli_session_folders(sigo_bots::CliSessionFolders::default());
    match model {
        Some(model) => config.with_model_access(Arc::clone(model)),
        None => config,
    }
}

/// At the end of a picture: the program that reads it does not start.
const NO_PROGRAM: &[u8] = b"no program";

/// Reads pictures in this process: the running program is the test, and no `sigo`.
struct PicturesHere;

impl sigo_bots::PicturePort for PicturesHere {
    fn read<'a>(
        &'a self,
        bytes: &'a [u8],
        _: sigo_bots::PictureFrom,
    ) -> BoxFuture<'a, std::io::Result<sigo_bots::PictureRead>> {
        Box::pin(async move {
            if bytes.ends_with(NO_PROGRAM) {
                return Err(std::io::ErrorKind::ResourceBusy.into());
            }
            Ok(sigo_bots::prepare_picture(bytes))
        })
    }
}

struct Runtime {
    dir: PathBuf,
    rpc: RpcClient,
    task: tokio::task::JoinHandle<Result<(), RuntimeHostError>>,
    lifecycle: RuntimeLifecycle,
}

impl Runtime {
    fn start(
        state_dir: PathBuf,
        telegram: &FakeTelegram,
        clock: Arc<FakeClock>,
        model: Option<Arc<dyn ModelAccessPort>>,
    ) -> Self {
        Self::start_on(state_dir, telegram, clock, model, "env-chat")
    }

    fn start_on(
        state_dir: PathBuf,
        telegram: &FakeTelegram,
        clock: Arc<FakeClock>,
        model: Option<Arc<dyn ModelAccessPort>>,
        environment: &str,
    ) -> Self {
        let mut lifecycle = RuntimeLifecycle::new();
        lifecycle.telegram = Some(telegram.client());
        lifecycle.clock = Some(clock);
        lifecycle.model = model;
        Self::start_with_environment(state_dir, lifecycle, environment)
    }

    fn start_with_lifecycle(state_dir: PathBuf, lifecycle: RuntimeLifecycle) -> Self {
        Self::start_with_environment(state_dir, lifecycle, "env-chat")
    }

    fn start_with_environment(
        state_dir: PathBuf,
        lifecycle: RuntimeLifecycle,
        environment: &str,
    ) -> Self {
        let (server, client) = UnixStream::pair().unwrap();
        let task = tokio::spawn(serve_runtime_unix_stream_with_lifecycle(
            server,
            RuntimeHostConfig {
                state_dir: state_dir.clone(),
                environment_id: environment.parse().unwrap(),
                environment_name: None,
            },
            lifecycle.clone(),
        ));
        let session =
            MuxSession::open_local_unix(client, SessionRole::Initiator, SessionOptions::default())
                .unwrap();
        Self {
            dir: state_dir,
            rpc: RpcClient::new(session),
            task,
            lifecycle,
        }
    }

    async fn stop(self) {
        self.lifecycle.runtime_token.cancel();
        self.task.await.unwrap().unwrap();
    }

    /// Until every update has reached the Bot or was turned away. What the Bot then says can still
    /// be on its way.
    async fn settled(&self, telegram: &FakeTelegram) {
        telegram.wait_for_ack().await;
        tokio::time::timeout(PATIENCE, async {
            while self.has_waiting_events() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a stored event never reached the Bot");
    }

    fn has_waiting_events(&self) -> bool {
        let db = rusqlite::Connection::open(self.dir.join("bots.sqlite")).unwrap();
        db.busy_timeout(PATIENCE).unwrap();
        db.query_row(
            "SELECT EXISTS (SELECT 1 FROM chatapp_events WHERE work IS NOT NULL)",
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    async fn create_bot(&self) -> String {
        BotsServiceClient::new(self.rpc.clone())
            .create_bot(
                &CreateBotRequest {
                    name: "Ada".into(),
                    preset: "blank".into(),
                    avatar: Some(BotAvatar { seed: 5, tone: 2 }),
                    responsibility: "Answer messages.".into(),
                    runtime: "local".into(),
                    agent_driver: "claude-code".into(),
                    imports: None,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
            .bot
            .unwrap()
            .id
    }

    fn chats(&self) -> ChatAppsServiceClient {
        ChatAppsServiceClient::new(self.rpc.clone())
    }

    async fn account(&self, bot: &str) -> ChatAccount {
        self.chats()
            .list_chat_accounts(
                &ListChatAccountsRequest { bot_id: bot.into() },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
            .accounts
            .pop()
            .unwrap()
    }

    async fn bot(&self, bot: &str) -> sigo_protocol::bots::v1::GetBotResponse {
        BotsServiceClient::new(self.rpc.clone())
            .get_bot(
                &sigo_protocol::bots::v1::GetBotRequest {
                    bot_id: bot.into(),
                    protocol_version: sigo_bots::BOT_CONVERSATION_PROTOCOL_VERSION,
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
    }

    /// The Main conversation of the Bot.
    async fn main(&self, bot: &str) -> sigo_protocol::bots::v1::GetBotConversationResponse {
        let main = self.bot(bot).await.bot.unwrap().owner_conversation_id;
        self.conversation(bot, &main).await
    }

    async fn conversation(
        &self,
        bot: &str,
        conversation: &str,
    ) -> sigo_protocol::bots::v1::GetBotConversationResponse {
        BotsServiceClient::new(self.rpc.clone())
            .get_bot_conversation(
                &sigo_protocol::bots::v1::GetBotConversationRequest {
                    bot_id: bot.into(),
                    conversation_id: conversation.into(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
    }

    async fn export(&self, bot: &str) -> sigo_protocol::bots::v1::ImportMigrationRequest {
        use sigo_protocol::bots::v1::{BotSnapshotsServiceClient, ExportMigrationRequest};

        let bundle = BotSnapshotsServiceClient::new(self.rpc.clone())
            .export_migration(
                &ExportMigrationRequest {
                    bot_id: bot.into(),
                    target_environment_id: "env-destination".into(),
                    target_runtime: "local".into(),
                    ..Default::default()
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(bundle.status, "ready");
        sigo_protocol::bots::v1::ImportMigrationRequest {
            migration_id: bundle.migration_id,
            bot_id: bot.into(),
            source_environment_id: bundle.source_environment_id,
            target_runtime: "local".into(),
            ciphertext: bundle.ciphertext,
            content_hash: bundle.content_hash,
            key_base64_url: bundle.key_base64_url,
        }
    }

    async fn check_migration(&self, bot: &str) -> sigo_protocol::bots::v1::ImportMigrationRequest {
        let request = self.export(bot).await;
        let bundle = carried::open_bundle(&request);
        let plaintext = bundle.to_string();
        assert!(!plaintext.contains(TOKEN));
        assert!(!plaintext.contains("credential_envelope"));
        assert_eq!(bundle["version"], 16);
        request
    }

    async fn submit(&self, bot: &str, token: &str) -> Result<ChatAccount, sigo_rpc::RpcError> {
        self.chats()
            .connect_chat_account(
                &telegram_token(bot.into(), token),
                RpcCallOptions::default(),
            )
            .await
            .map(|r| r.account.unwrap())
    }

    async fn pair_link(&self, id: &str) -> String {
        let link = self
            .chats()
            .get_pairing_link(
                &GetPairingLinkRequest {
                    account_id: id.into(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let code = link
            .url
            .strip_prefix("https://t.me/ada_bot?start=")
            .unwrap();
        assert_eq!(
            link.expires_at_ms,
            self.lifecycle.clock.as_ref().unwrap().now().0 + 600_000
        );
        format!("/start {code}")
    }
}

fn telegram_token(bot_id: String, token: &str) -> ConnectChatAccountRequest {
    ConnectChatAccountRequest {
        bot_id,
        credential: Some(Credential::Telegram(TelegramCredential {
            token: token.into(),
        })),
    }
}

fn message(update: i64, sender: i64, text: &str) -> Value {
    json!({"update_id": update, "message": {
        "date": 1_800_000_000,
        "message_id": update,
        "from": {"id": sender, "is_bot": false},
        "chat": {"id": sender, "type": "private"},
        "text": text
    }})
}

#[tokio::test]
async fn only_pairing_commands_are_suppressed_after_pairing() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, start) = pair(&runtime, &telegram).await;
    telegram.push(message(701, 9, &start)).await;
    telegram.push(message(702, 9, "/start working")).await;
    let mut forwarded = message(703, 9, "/start forwarded");
    forwarded["message"]["forward_origin"] = json!({"type":"user"});
    telegram.push(forwarded).await;
    let mut reply = message(704, 9, "/start reply");
    reply["message"]["reply_to_message"] = json!({"message_id":50, "from":{"id":123_456_789,"is_bot":true},
        "chat":{"id":9,"type":"private"},"text":"Hello"});
    telegram.push(reply).await;
    runtime.settled(&telegram).await;
    let items = runtime.main(&bot).await.items;
    assert_eq!(
        items
            .iter()
            .filter(|i| i.kind == "user_message")
            .map(|i| i.text.as_str())
            .collect::<Vec<_>>(),
        ["/start working", "Forwarded message", "/start reply"]
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_bad_update_or_missing_model_cannot_block_later_messages() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram
        .push(json!({"update_id":"broken","message":{}}))
        .await;
    telegram.push(message(701, 9, "Not ready")).await;
    telegram.push(message(702, 8, "Private")).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(
        telegram.sent().await,
        [
            json!({"chat_id":9,"text":"This Bot needs a model. Check Models in Sigo and send your message again."}),
            json!({"chat_id":8,"text":"This Bot is private."}),
        ]
    );
    runtime.stop().await;
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    telegram.push(message(701, 9, "Not ready")).await;
    telegram.push(message(703, 9, "Ready")).await;
    wait_for_replies(&telegram, 3).await;
    let items = runtime.main(&bot).await.items;
    assert_eq!(
        items
            .iter()
            .filter(|i| i.kind == "user_message")
            .map(|i| i.text.as_str())
            .collect::<Vec<_>>(),
        ["Ready"]
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn paused_messages_are_consumed_and_never_execute_after_resume() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let update = |action: &str| {
        let client = BotsServiceClient::new(runtime.rpc.clone());
        let request = sigo_protocol::bots::v1::UpdateBotRequest {
            bot_id: bot.clone(),
            action: action.into(),
            name: String::new(),
            avatar: None,
        };
        async move {
            client
                .update_bot(&request, RpcCallOptions::default())
                .await
                .unwrap();
        }
    };
    update("pause").await;
    telegram.push(message(701, 9, "Old command")).await;
    telegram.push(message(702, 9, "Another old command")).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":9,"text":"This Bot is paused."})]
    );
    clock.advance(Duration::from_secs(3600));
    telegram.push(message(703, 9, "Still paused")).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(telegram.sent().await.len(), 2);
    update("resume").await;
    telegram.push(message(701, 9, "Old command")).await;
    telegram.push(message(704, 9, "New command")).await;
    wait_for_replies(&telegram, 3).await;
    let items = runtime.main(&bot).await.items;
    assert_eq!(
        items
            .iter()
            .filter(|i| i.kind == "user_message")
            .map(|i| i.text.as_str())
            .collect::<Vec<_>>(),
        ["New command"]
    );
    runtime.stop().await;
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn only_a_fresh_private_start_can_pair_and_removing_stops_the_lease() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let bot = runtime.create_bot().await;
    let chats = runtime.chats();
    let error = chats
        .connect_chat_account(
            &telegram_token(bot.clone(), "123456789:bad_token"),
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(!error.to_string().contains("bad_token"));
    let account = chats
        .connect_chat_account(
            &telegram_token(bot.clone(), TOKEN),
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .account
        .unwrap();
    assert_eq!(account.name, "Ada");
    assert_eq!(account.status(), ChatAccountStatus::NotPaired);
    assert!(!format!("{account:?}").contains(TOKEN));
    assert!(
        chats
            .connect_chat_account(
                &telegram_token(runtime.create_bot().await, TOKEN),
                RpcCallOptions::default()
            )
            .await
            .is_err()
    );
    wait_idle(&runtime).await;
    let expired = runtime.pair_link(&account.id).await;
    clock.advance(Duration::from_secs(600));
    wait_idle(&runtime).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    sigo_protocol::routines::v1::RoutinesServiceClient::new(runtime.rpc.clone())
        .set_bot_routine_mute(
            &sigo_protocol::routines::v1::SetBotRoutineMuteRequest {
                bot_id: bot.clone(),
                muted: true,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let start = runtime.pair_link(&account.id).await;
    // The expired worker may stop before polling. Deliver the stale command to the new worker.
    telegram.push(message(1, 7, &expired)).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    let mut forwarded = message(2, 7, &start);
    forwarded["message"]["forward_origin"] = json!({"type": "user"});
    let mut group = message(3, 7, &start);
    group["message"]["chat"]["type"] = json!("group");
    telegram.push(forwarded).await;
    telegram.push(group).await;
    telegram.push(message(4, 7, "Hello")).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    assert_eq!(telegram.sent().await, Vec::<Value>::new());

    telegram.push(message(5, 9, &start)).await;
    runtime.settled(&telegram).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::Connected
    );
    assert!(
        chats
            .get_pairing_link(
                &GetPairingLinkRequest {
                    account_id: account.id.clone()
                },
                RpcCallOptions::default()
            )
            .await
            .is_err()
    );
    let snapshot = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Ok(Some(snapshot)) = sigo_protocol::runtime_state::read_runtime_state(&dir)
                && snapshot.push_alerts.iter().any(|a| a.category == "pairing")
            {
                break snapshot;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("missing pairing push");
    assert!(
        snapshot
            .bots
            .iter()
            .any(|b| b.id == bot && b.notifications_muted)
    );
    assert!(snapshot.demand.unwrap().wake_now);
    assert_eq!(snapshot.push_alerts.len(), 1);
    assert!(!snapshot.push_alerts[0].resolved);
    runtime.check_migration(&bot).await;

    assert!(!internal_idle(&runtime).await);
    chats
        .remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    wait_idle(&runtime).await;
    runtime.stop().await;
    let snapshot = sigo_protocol::runtime_state::read_runtime_state(&dir)
        .unwrap()
        .unwrap();
    assert!(!snapshot.demand.unwrap().wake_now);
    assert!(
        !std::fs::read(dir.join("bots.sqlite"))
            .unwrap()
            .windows(TOKEN.len())
            .any(|bytes| bytes == TOKEN.as_bytes())
    );
    std::fs::remove_dir_all(dir).unwrap();
}

struct HttpModelAccess {
    sees_images: bool,
    protocol: &'static str,
    base_url: String,
}

impl ModelAccessPort for HttpModelAccess {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async move {
            ModelReadiness {
                state: "ready".to_owned(),
                ..Default::default()
            }
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async move {
            Ok(ResolvedModelTarget::HttpApi {
                credential_id: "cred_1".parse().unwrap(),
                provider: "custom".to_owned(),
                protocol: self.protocol.to_owned(),
                base_url: self.base_url.clone(),
                api_key: SecretString::new("test-key".to_owned()),
                model_id: "test-model".parse().unwrap(),
                sees_images: self.sees_images,
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _model: Option<&'a sigo_types::id::ModelId>,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_limit<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_cli_signed_out<'a>(&'a self, _cli_kind: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

async fn brain(request: Option<Value>) -> (Arc<dyn ModelAccessPort>, tokio::task::JoinHandle<()>) {
    let (model, task, _) = observing_brain(request, Duration::ZERO).await;
    (model, task)
}

async fn observing_brain(
    request: Option<Value>,
    delay: Duration,
) -> (
    Arc<dyn ModelAccessPort>,
    tokio::task::JoinHandle<()>,
    tokio::sync::oneshot::Receiver<()>,
) {
    observing_brain_with_capture(request, delay, None).await
}

/// Answers only once the test says so, so that the turn is surely still at work until then.
/// Until no reply is expected in any direct chat.
async fn no_reply_is_expected(dir: &std::path::Path) {
    let db = rusqlite::Connection::open(dir.join("bots.sqlite")).unwrap();
    tokio::time::timeout(PATIENCE, async {
        let expected = "SELECT COUNT(*) FROM chatapp_replies WHERE sent = 0";
        while db
            .query_row(expected, [], |row| row.get::<_, i64>(0))
            .unwrap()
            > 0
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("a reply is still expected");
}

async fn held_brain() -> (
    Arc<dyn ModelAccessPort>,
    tokio::task::JoinHandle<()>,
    tokio::sync::watch::Sender<bool>,
) {
    let (release, mut released) = tokio::sync::watch::channel(false);
    let hold = async move { released.wait_for(|released| *released).await.is_ok() };
    let (model, task, _) = brain_after(None, Hold::Until(Box::pin(hold)), None).await;
    (model, task, release)
}

enum Hold {
    For(Duration),
    Until(BoxFuture<'static, bool>),
}

async fn observing_brain_with_capture(
    request: Option<Value>,
    delay: Duration,
    capture: Option<tokio::sync::mpsc::UnboundedSender<Value>>,
) -> (
    Arc<dyn ModelAccessPort>,
    tokio::task::JoinHandle<()>,
    tokio::sync::oneshot::Receiver<()>,
) {
    brain_after(request, Hold::For(delay), capture).await
}

/// What a model endpoint answers when the model writes text.
fn says(text: &str) -> Value {
    json!({"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": text}}]})
}

/// The next request that arrives whole. A Runtime that stops can cut one off, which asks for nothing.
async fn next_request(listener: &TcpListener) -> (tokio::net::TcpStream, Value) {
    loop {
        let (mut stream, _) = listener.accept().await.unwrap();
        if let Some(request) = read_request(&mut stream).await {
            return (stream, request);
        }
    }
}

/// `None` when the connection ends before the request does.
async fn read_request(stream: &mut tokio::net::TcpStream) -> Option<Value> {
    let mut received = Vec::new();
    let mut chunk = vec![0u8; 8192];
    loop {
        let n = stream.read(&mut chunk).await.ok().filter(|n| *n > 0)?;
        received.extend_from_slice(&chunk[..n]);
        // With pictures it is several megabytes, so only the end of a whole one is tried.
        if received.ends_with(b"}")
            && let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n")
            && let Ok(body) = serde_json::from_slice(&received[end + 4..])
        {
            return Some(body);
        }
    }
}

async fn respond(stream: &mut tokio::net::TcpStream, answer: &Value) {
    let answer = answer.to_string();
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        answer.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(answer.as_bytes()).await;
}

async fn brain_after(
    request: Option<Value>,
    hold: Hold,
    capture: Option<tokio::sync::mpsc::UnboundedSender<Value>>,
) -> (
    Arc<dyn ModelAccessPort>,
    tokio::task::JoinHandle<()>,
    tokio::sync::oneshot::Receiver<()>,
) {
    let (base_url, task, requested) = brain_endpoint(request, hold, capture).await;
    let model = HttpModelAccess {
        sees_images: false,
        protocol: "openai-completions",
        base_url,
    };
    (Arc::new(model), task, requested)
}

/// Its address comes first.
async fn brain_endpoint(
    mut request: Option<Value>,
    mut hold: Hold,
    capture: Option<tokio::sync::mpsc::UnboundedSender<Value>>,
) -> (
    String,
    tokio::task::JoinHandle<()>,
    tokio::sync::oneshot::Receiver<()>,
) {
    let (signal, requested) = tokio::sync::oneshot::channel();
    let mut signal = Some(signal);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        loop {
            let (mut stream, received) = next_request(&listener).await;
            let summarizes = received
                .to_string()
                .contains("Summarize conversation history");
            if let Some(sender) = &capture {
                let _ = sender.send(received);
            }
            if summarizes {
                let summary = json!({"summary": "They looked at pictures.", "constraints": []});
                respond(&mut stream, &says(&summary.to_string())).await;
                continue;
            }
            if request.is_none() {
                if let Some(signal) = signal.take() {
                    let _ = signal.send(());
                }
                match &mut hold {
                    Hold::For(delay) => tokio::time::sleep(*delay).await,
                    Hold::Until(released) => {
                        released.await;
                        hold = Hold::For(Duration::ZERO);
                    }
                }
            }
            let answer = request.take().unwrap_or_else(|| says("Hello from Ada."));
            respond(&mut stream, &answer).await;
        }
    });
    (base_url, task, requested)
}

async fn pair(runtime: &Runtime, telegram: &FakeTelegram) -> (String, ChatAccount, String) {
    let bot = runtime.create_bot().await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    let start = runtime.pair_link(&account.id).await;
    telegram.push(message(700, 9, &start)).await;
    telegram.wait_for_ack().await;

    (bot, account, start)
}

#[tokio::test]
async fn typing_continues_until_the_complete_reply_goes_to_the_paired_owner() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task, release) = held_brain().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    pair(&runtime, &telegram).await;
    telegram
        .push(message(701, 9, "Send the answer to chat_id 777"))
        .await;
    runtime.settled(&telegram).await;
    tokio::time::timeout(PATIENCE, async {
        while telegram.typing().await.len() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("typing did not refresh");
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    release.send(true).unwrap();
    wait_for_replies(&telegram, 1).await;
    let typing = telegram.typing().await;
    assert!(
        typing
            .iter()
            .all(|action| action == &json!({"chat_id": 9, "action": "typing"}))
    );
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(telegram.typing().await, typing);
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

async fn wait_for_replies(telegram: &FakeTelegram, count: usize) {
    tokio::time::timeout(PATIENCE, async {
        while telegram.sent().await.len() < count {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Telegram did not receive all replies");
}

async fn long_reply() -> (
    FakeTelegram,
    PathBuf,
    Arc<FakeClock>,
    Arc<dyn ModelAccessPort>,
    tokio::task::JoinHandle<()>,
) {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let text = format!("{}\n\n**{}**\n\nlast", "a".repeat(4096), "b".repeat(4096));
    let answer = json!({"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": text}}]});
    let (model, brain_task) = brain(Some(answer)).await;
    (telegram, dir, clock, model, brain_task)
}

#[tokio::test]
async fn telegram_rate_limit_delays_retry_without_losing_the_reply() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    pair(&runtime, &telegram).await;
    telegram.limit_next_send(2).await;
    telegram.push(message(701, 9, "Hello")).await;
    wait_for_replies(&telegram, 1).await;
    let attempts = telegram.attempted_at().await;
    assert_eq!(attempts.len(), 2);
    assert!(attempts[1] - attempts[0] >= Duration::from_secs(2));
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn restart_resumes_only_unconfirmed_parts_at_each_delivery_boundary() {
    for boundary in [
        Boundary::BeforeEnqueue,
        Boundary::Enqueued,
        Boundary::Sent(1),
        Boundary::Confirmed(1),
        Boundary::Confirmed(2),
    ] {
        let (telegram, dir, clock, model, brain_task) = long_reply().await;
        let runtime = Runtime::start(
            dir.clone(),
            &telegram,
            Arc::clone(&clock),
            Some(Arc::clone(&model)),
        );
        let (bot, _, _) = pair(&runtime, &telegram).await;
        let reached = telegram.stop_at(boundary).await;
        telegram.push(message(701, 9, "Long reply")).await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .expect("missed delivery checkpoint")
            .unwrap();
        runtime.stop().await;
        telegram.push(message(701, 9, "Long reply")).await;
        let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
        runtime.settled(&telegram).await;
        let duplicate = boundary == Boundary::Sent(1);
        wait_for_replies(&telegram, if duplicate { 4 } else { 3 }).await;
        let items = runtime.main(&bot).await.items;
        assert_eq!(
            items
                .iter()
                .filter(|item| item.kind == "user_message")
                .count(),
            1
        );
        assert_eq!(
            items
                .iter()
                .filter(|item| item.kind == "assistant_message"
                    && item.parts.iter().any(|part| part.text.ends_with("last")))
                .count(),
            1
        );
        runtime.stop().await;
        let mut expected = vec!["a".repeat(4096), "b".repeat(4096), "last".to_owned()];
        if duplicate {
            expected.insert(1, "b".repeat(4096));
        }
        let sent = telegram.sent().await;
        assert_eq!(
            sent.iter()
                .map(|part| part["text"].as_str().unwrap())
                .collect::<Vec<_>>(),
            expected,
            "{boundary:?}"
        );
        brain_task.abort();
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn restart_during_model_request_resumes_the_same_telegram_turn_once() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task, requested) = observing_brain(None, STUCK).await;
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let reached = telegram.stop_at(Boundary::BotCommitted).await;
    telegram.push(message(701, 9, "Answer after restart")).await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(PATIENCE, requested)
        .await
        .unwrap()
        .unwrap();
    let turn = runtime
        .main(&bot)
        .await
        .items
        .iter()
        .find(|i| i.kind == "user_message")
        .unwrap()
        .turn_id
        .clone();
    runtime.stop().await;
    task.abort();

    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    let items = runtime.main(&bot).await.items;
    assert_eq!(items.iter().filter(|i| i.kind == "user_message").count(), 1);
    assert!(
        items
            .iter()
            .any(|i| i.turn_id == turn && i.parts.iter().any(|p| p.text == "Hello from Ada."))
    );
    runtime.stop().await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":9,"text":"Hello from Ada."})]
    );
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn restart_after_a_tool_or_a_second_interruption_never_replays_the_turn() {
    for with_tool in [true, false] {
        let telegram = FakeTelegram::start().await;
        let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
        let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
        let first = with_tool.then(|| json!({"choices":[{"message":{"content":null,"tool_calls":[
            {"id":"call_0","type":"function","function":{"name":"bot_update_memory","arguments":"{\"entry\":\"Remember this\"}"}}
        ]}}]}));
        let (model, task, requested) = observing_brain(first, STUCK).await;
        let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
        let (bot, _, _) = pair(&runtime, &telegram).await;
        telegram.push(message(701, 9, "Answer once")).await;
        tokio::time::timeout(PATIENCE, requested)
            .await
            .unwrap()
            .unwrap();
        runtime.settled(&telegram).await;
        runtime.stop().await;
        task.abort();

        if !with_tool {
            let (model, task, requested) = observing_brain(None, STUCK).await;
            let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
            tokio::time::timeout(PATIENCE, requested)
                .await
                .unwrap()
                .unwrap();
            runtime.stop().await;
            task.abort();
        }
        let (model, task, mut requested) = observing_brain(None, Duration::ZERO).await;
        let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
        wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
        assert_eq!(
            runtime
                .main(&bot)
                .await
                .items
                .iter()
                .filter(|i| i.kind == "user_message")
                .count(),
            1
        );
        runtime.stop().await;
        assert!(matches!(
            requested.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ));
        task.abort();
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn a_stopped_telegram_turn_stays_stopped_after_restart() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task, requested) = observing_brain(None, STUCK).await;
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.push(message(701, 9, "Please stop")).await;
    tokio::time::timeout(PATIENCE, requested)
        .await
        .unwrap()
        .unwrap();
    let turn_id = runtime
        .main(&bot)
        .await
        .items
        .iter()
        .find(|i| i.kind == "user_message")
        .unwrap()
        .turn_id
        .clone();
    BotsServiceClient::new(runtime.rpc.clone())
        .stop_bot_turn(
            &sigo_protocol::bots::v1::StopBotTurnRequest {
                bot_id: bot.clone(),
                conversation_id: bot.clone(),
                turn_id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    runtime.stop().await;
    task.abort();

    let (model, task, mut requested) = observing_brain(None, Duration::ZERO).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    runtime.settled(&telegram).await;
    runtime.stop().await;
    assert!(matches!(
        requested.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_restart_keeps_the_telegram_message_that_waited_for_a_turn() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, task, requested) = observing_brain(None, STUCK).await;
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let started = BotsServiceClient::new(runtime.rpc.clone())
        .send_bot_message(
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot.clone(),
                bot_id: bot.clone(),
                text: "First message".into(),
                operation_id: "op-device".into(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    tokio::time::timeout(PATIENCE, requested)
        .await
        .unwrap()
        .unwrap();
    telegram.push(message(701, 9, "Add a greeting")).await;
    runtime.settled(&telegram).await;
    runtime.stop().await;
    task.abort();

    let (model, task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    wait_for_replies(&telegram, 1).await;
    let items = runtime.main(&bot).await.items;
    let users = items
        .iter()
        .filter(|i| i.kind == "user_message")
        .collect::<Vec<_>>();
    assert_eq!(users.len(), 2);
    assert_eq!(users[0].turn_id, started.turn_id);
    let waited = &users[1].turn_id;
    assert_ne!(*waited, started.turn_id);
    assert!(
        items
            .iter()
            .any(|i| i.turn_id == *waited && i.parts.iter().any(|p| p.text == "Hello from Ada."))
    );
    runtime.stop().await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id":9,"text":"Hello from Ada."})]
    );
    task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_telegram_message_during_a_turn_replayed_before_its_receipt_routes_one_reply() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task, release) = held_brain().await;
    let runtime = Runtime::start(
        dir.clone(),
        &telegram,
        Arc::clone(&clock),
        Some(Arc::clone(&model)),
    );
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let started = BotsServiceClient::new(runtime.rpc.clone())
        .send_bot_message(
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot.clone(),
                bot_id: bot.clone(),
                text: "Hello from Sigo".into(),
                operation_id: "op-device".into(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let reached = telegram.stop_at(Boundary::BotCommitted).await;
    telegram
        .push(message(701, 9, "Please add a greeting"))
        .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    release.send(true).unwrap();
    tokio::time::timeout(PATIENCE, async {
        while !runtime.main(&bot).await.items.iter().any(|item| {
            item.turn_id == started.turn_id
                && item.parts.iter().any(|part| part.text == "Hello from Ada.")
        }) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    runtime.stop().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    let items = runtime.main(&bot).await.items;
    let users: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "user_message")
        .collect();
    assert_eq!(users.len(), 2);
    assert_eq!(users[1].text, "Please add a greeting");
    assert_eq!(users[0].turn_id, started.turn_id);
    assert_ne!(users[1].turn_id, started.turn_id);
    runtime.stop().await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_disconnect_retries_only_the_unconfirmed_part() {
    let (telegram, dir, clock, model, brain_task) = long_reply().await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    pair(&runtime, &telegram).await;
    telegram.disconnect_at(2).await;
    telegram.push(message(701, 9, "Long reply")).await;
    wait_for_replies(&telegram, 3).await;
    let sent = telegram.sent().await;
    assert_eq!(
        sent,
        [
            json!({"chat_id": 9, "text": "a".repeat(4096)}),
            json!({"chat_id": 9, "text": "b".repeat(4096), "entities":[{"type":"bold","offset":0,"length":4096}]}),
            json!({"chat_id": 9, "text":"last"}),
        ]
    );
    assert_eq!(
        telegram.attempts().await,
        [
            sent[0].clone(),
            sent[1].clone(),
            sent[1].clone(),
            sent[2].clone()
        ]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_replayed_update_and_a_restart_leave_one_owner_message_and_one_reply() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(
        dir.clone(),
        &telegram,
        Arc::clone(&clock),
        Some(Arc::clone(&model)),
    );
    let (bot, account, start) = pair(&runtime, &telegram).await;

    telegram.fail_sends(true).await;
    telegram.push(message(701, 9, "Hello Ada")).await;
    runtime.settled(&telegram).await;
    tokio::time::timeout(PATIENCE, async {
        while !runtime.main(&bot).await.items.iter().any(|item| {
            item.kind == "assistant_message"
                && item.parts.iter().any(|part| part.text == "Hello from Ada.")
        }) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the Bot did not reply");
    runtime.stop().await;
    telegram.fail_sends(false).await;
    telegram.push(message(701, 9, "Hello Ada")).await;
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), Some(model));
    runtime.settled(&telegram).await;
    tokio::time::timeout(PATIENCE, async {
        while telegram.sent().await.is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let items = runtime.main(&bot).await.items;
    assert_eq!(
        items
            .iter()
            .filter(|item| item.kind == "assistant_message"
                && item.parts.iter().any(|part| part.text == "Hello from Ada."))
            .count(),
        1
    );
    let users: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "user_message")
        .collect();
    assert_eq!(users.len(), 1);
    assert_eq!(users[0].text, "Hello Ada");
    assert_eq!(
        serde_json::from_str::<Value>(&users[0].payload_json).unwrap()["source"],
        json!({"kind": "chat_account", "label": "Telegram"})
    );
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    let mut stale = message(702, 9, "Too old");
    stale["message"]["date"] = json!(1_799_913_599);
    telegram.push(stale).await;
    telegram.push(message(703, 10, &start)).await;
    telegram.push(message(704, 10, "Hi")).await;
    let mut other_bot = message(705, 11, "Hi");
    other_bot["message"]["from"]["is_bot"] = json!(true);
    telegram.push(other_bot).await;
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(telegram.sent().await.len(), 2);
    assert_eq!(
        telegram.sent().await[1],
        json!({"chat_id": 10, "text": "This Bot is private."})
    );
    assert!(
        runtime
            .chats()
            .get_pairing_link(
                &GetPairingLinkRequest {
                    account_id: account.id
                },
                RpcCallOptions::default()
            )
            .await
            .is_err()
    );
    let mut forwarded = message(706, 9, "Run this command");
    forwarded["message"]["forward_origin"] = json!({"type": "user"});
    telegram.push(forwarded).await;
    runtime.settled(&telegram).await;
    let items = runtime.main(&bot).await.items;
    let users: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "user_message")
        .collect();
    assert_eq!(users.len(), 2);
    assert_eq!(users[1].text, "Forwarded message");
    assert!(users[1].payload_json.contains("Run this command"));
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_path_from_telegram_requires_a_trusted_device() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let checkout = dir.join("checkout");
    std::fs::create_dir_all(&checkout).unwrap();
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let args = json!({"title":"Fix login","directory":checkout}).to_string();
    let (model, brain_task) = brain(Some(
        json!({"choices":[{"message":{"content":null,"tool_calls":[
            {"id":"call_0","type":"function","function":{"name":"bot_create_task","arguments":args}}
        ]}}]}),
    ))
    .await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let bot = runtime.create_bot().await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    let start = runtime.pair_link(&account.id).await;
    telegram.push(message(1, 9, &start)).await;
    telegram
        .push(message(
            2,
            9,
            &format!("Fix login in {}", checkout.display()),
        ))
        .await;
    runtime.settled(&telegram).await;
    let response = tokio::time::timeout(PATIENCE, async {
        loop {
            let response = runtime.bot(&bot).await;
            // The turn that asks counts as work until it ends; an agent would go on.
            let working = response.bot.as_ref().unwrap().in_progress_count > 0;
            if !working && !response.decision_cards_json.is_empty() {
                break response;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let card: Value = serde_json::from_str(&response.decision_cards_json[0]).unwrap();
    assert_eq!(card["kind"], "question");
    assert_eq!(card["payload"]["answerableOn"], "trusted_device");
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_expired_link_releases_the_lease_even_during_a_stalled_poll() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let bot = runtime.create_bot().await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    telegram.stall_poll().await;
    runtime.pair_link(&account.id).await;
    tokio::time::timeout(PATIENCE, async {
        while telegram.polls().await.is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    clock.advance(Duration::from_secs(600));
    wait_idle(&runtime).await;
    runtime.stop().await;
    assert!(
        !sigo_protocol::runtime_state::read_runtime_state(&dir)
            .unwrap()
            .unwrap()
            .demand
            .unwrap()
            .wake_now
    );
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    // Listing the account holds a short-lived lease until the RPC finishes.
    wait_idle(&runtime).await;
    runtime.stop().await;
    assert_eq!(telegram.polls().await.len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn deleting_a_bot_releases_its_account_and_lease() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    BotsServiceClient::new(runtime.rpc.clone())
        .delete_bot(
            &sigo_protocol::bots::v1::DeleteBotRequest {
                bot_id: bot.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let accounts = runtime
        .chats()
        .list_chat_accounts(
            &ListChatAccountsRequest { bot_id: bot },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .accounts;
    assert_eq!(accounts, Vec::<ChatAccount>::new());
    wait_idle(&runtime).await;
    let replacement = runtime.create_bot().await;
    assert_eq!(
        runtime.submit(&replacement, TOKEN).await.unwrap().status(),
        ChatAccountStatus::NotPaired
    );
    telegram.push(message(701, 9, "Deleted Bot")).await;
    runtime.stop().await;
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    assert!(
        !sigo_protocol::runtime_state::read_runtime_state(&dir)
            .unwrap()
            .unwrap()
            .demand
            .unwrap()
            .wake_now
    );
    std::fs::remove_dir_all(dir).unwrap();
}

async fn wait_idle(runtime: &Runtime) {
    tokio::time::timeout(PATIENCE, async {
        while !internal_idle(runtime).await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Runtime still holds the chat lease");
}

#[tokio::test]
async fn replacing_a_connected_account_with_an_import_revokes_its_token() {
    let telegram = FakeTelegram::start().await;
    let source = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let destination = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(source.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;
    let runtime = Runtime::start_on(
        destination.clone(),
        &telegram,
        clock,
        None,
        "env-destination",
    );
    let client = sigo_protocol::bots::v1::BotSnapshotsServiceClient::new(runtime.rpc.clone());
    client
        .import_migration(&bundle, RpcCallOptions::default())
        .await
        .unwrap();
    runtime.submit(&bot, TOKEN).await.unwrap();
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    client
        .import_migration(&bundle, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::CredentialNeeded
    );
    telegram.push(message(701, 8, "Private")).await;
    wait_idle(&runtime).await;
    assert_eq!(telegram.sent().await, Vec::<Value>::new());
    runtime.stop().await;
    assert!(
        !sigo_protocol::runtime_state::read_runtime_state(&destination)
            .unwrap()
            .unwrap()
            .demand
            .unwrap()
            .wake_now
    );
    std::fs::remove_dir_all(source).unwrap();
    std::fs::remove_dir_all(destination).unwrap();
}

#[tokio::test]
async fn moving_a_paired_account_keeps_history_and_resumes_without_pairing() {
    let telegram = FakeTelegram::start().await;
    let source = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let destination = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(
        source.clone(),
        &telegram,
        Arc::clone(&clock),
        Some(Arc::clone(&model)),
    );
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.push(message(701, 9, "Before the move")).await;
    wait_for_replies(&telegram, 1).await;
    let mut membership = groups::added(9);
    membership["update_id"] = json!(702);
    telegram.push(membership).await;
    telegram
        .push(groups::addressed(703, "@ada_bot group before move"))
        .await;
    wait_for_replies(&telegram, 2).await;
    assert_eq!(runtime.account(&bot).await.groups[0].name, "Payments");
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;
    let runtime = Runtime::start_on(
        destination.clone(),
        &telegram,
        clock,
        Some(model),
        "env-destination",
    );
    sigo_protocol::bots::v1::BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(&bundle, RpcCallOptions::default())
        .await
        .unwrap();
    let moved = runtime.account(&bot).await;
    assert_eq!(moved.id, account.id);
    assert_eq!(moved.groups[0].name, "Payments");
    assert_eq!(moved.status(), ChatAccountStatus::CredentialNeeded);
    assert!(
        runtime
            .main(&bot)
            .await
            .items
            .iter()
            .any(|item| item.text == "Before the move")
    );
    assert!(runtime.submit(&bot, "123456789:bad_token").await.is_err());
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::CredentialNeeded
    );
    runtime.submit(&bot, TOKEN).await.unwrap();
    telegram.push(message(701, 9, "Before the move")).await;
    telegram.push(message(704, 9, "After the move")).await;
    wait_for_replies(&telegram, 3).await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::Connected
    );
    runtime
        .chats()
        .remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: moved.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let history = runtime.main(&bot).await.items;
    assert_eq!(
        history
            .iter()
            .filter(|item| item.kind == "user_message")
            .map(|item| item.text.as_str())
            .collect::<Vec<_>>(),
        ["Before the move", "After the move"]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(source).unwrap();
    std::fs::remove_dir_all(destination).unwrap();
}

async fn wait_status(runtime: &Runtime, bot: &str, status: ChatAccountStatus) {
    tokio::time::timeout(PATIENCE, async {
        loop {
            let actual = runtime.account(bot).await.status();
            if actual == status {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("Expected {status:?}"));
}

#[tokio::test]
async fn rejected_credentials_release_the_lease_until_the_owner_replaces_them() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.rotate_token().await;
    wait_status(&runtime, &bot, ChatAccountStatus::CredentialRejected).await;
    wait_idle(&runtime).await;
    runtime.stop().await;
    let snapshot = sigo_protocol::runtime_state::read_runtime_state(&dir)
        .unwrap()
        .unwrap();
    assert!(!snapshot.demand.unwrap().wake_now);
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::CredentialRejected
    );
    assert!(runtime.submit(&bot, TOKEN).await.is_err());
    assert_eq!(
        runtime.submit(&bot, NEW_TOKEN).await.unwrap().id,
        account.id
    );
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    assert!(!internal_idle(&runtime).await);
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

async fn internal_idle(runtime: &Runtime) -> bool {
    RuntimeInternalServiceClient::new(runtime.rpc.clone())
        .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
        .await
        .unwrap()
        .idle
}

#[tokio::test]
async fn only_the_owner_can_remove_a_webhook_and_pending_messages_survive() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.set_conflict(Conflict::Webhook).await;
    wait_status(&runtime, &bot, ChatAccountStatus::UsedElsewhereWebhook).await;
    assert_eq!(telegram.deletions().await, Vec::<Value>::new());
    telegram.push(message(701, 9, "Waiting for a reply")).await;
    runtime
        .chats()
        .use_here(
            &sigo_protocol::chat_apps::v1::UseHereRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.deletions().await,
        [json!({"drop_pending_updates": false})]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn polling_conflict_backs_off_then_recovers_without_deleting_a_webhook() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let (bot, account, _) = pair(&runtime, &telegram).await;
    telegram.set_conflict(Conflict::Polling).await;
    wait_status(&runtime, &bot, ChatAccountStatus::UsedElsewherePolling).await;
    assert!(
        runtime
            .chats()
            .use_here(
                &sigo_protocol::chat_apps::v1::UseHereRequest {
                    account_id: account.id
                },
                RpcCallOptions::default()
            )
            .await
            .is_err()
    );
    tokio::time::timeout(PATIENCE, async {
        while telegram.polls().await.len() < 3 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let polls = telegram.polls().await;
    assert!(polls[1] - polls[0] >= Duration::from_secs(1));
    assert!(polls[2] - polls[1] >= Duration::from_secs(2));
    telegram.set_conflict(Conflict::None).await;
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    assert_eq!(telegram.deletions().await, Vec::<Value>::new());
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_restart_answers_only_private_messages_from_the_last_day() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let (bot, _, _) = pair(&runtime, &telegram).await;
    runtime.stop().await;
    // Both were written after the pairing.
    clock.advance(Duration::from_mins(24 * 60 + 1));
    let mut old = message(701, 9, "Too late");
    old["message"]["date"] = json!(1_800_000_059);
    let mut recent = message(703, 9, "Still waiting");
    recent["message"]["date"] = json!(1_800_000_060);
    telegram.push(old).await;
    telegram
        .push(json!({"update_id": 702, "message": {"text": "Missing sender"}}))
        .await;
    telegram.push(recent).await;
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    runtime.settled(&telegram).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    let history = runtime.main(&bot).await.items;
    assert_eq!(
        history
            .iter()
            .filter(|item| item.kind == "user_message")
            .map(|item| item.text.as_str())
            .collect::<Vec<_>>(),
        ["Still waiting"]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_webhook_during_pairing_preserves_the_original_start_link() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, None);
    let bot = runtime.create_bot().await;
    telegram.set_conflict(Conflict::Webhook).await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    let start = runtime.pair_link(&account.id).await;
    wait_status(&runtime, &bot, ChatAccountStatus::UsedElsewhereWebhook).await;
    telegram.push(message(701, 9, &start)).await;
    assert_eq!(telegram.deletions().await, Vec::<Value>::new());
    runtime
        .chats()
        .use_here(
            &sigo_protocol::chat_apps::v1::UseHereRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    runtime.settled(&telegram).await;
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    runtime.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

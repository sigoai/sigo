use super::{
    Arc, MuxSession, PathBuf, RuntimeHostConfig, RuntimeHostError, RuntimeLifecycle,
    SessionOptions, SessionRole, UnixStream, serve_runtime_unix_stream_with_lifecycle,
};
use serde_json::{Value, json};
use sigo_bots::ModelAccessPort;
use sigo_chat_apps::test_support::{FakeTelegram, TOKEN};
use sigo_model_access::{ModelReadiness, ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::{BotAvatar, BotsServiceClient, CreateBotRequest};
use sigo_protocol::chat_apps::v1::{
    ChatAccount, ChatAccountStatus, ChatAppsServiceClient, GetPairingLinkRequest,
    ListChatAccountsRequest, RemoveChatAccountRequest, SubmitTelegramTokenRequest,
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

struct Runtime {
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
        let (server, client) = UnixStream::pair().unwrap();
        let mut lifecycle = RuntimeLifecycle::new();
        lifecycle.telegram = Some(telegram.address);
        lifecycle.clock = Some(clock);
        lifecycle.model = model;
        let task = tokio::spawn(serve_runtime_unix_stream_with_lifecycle(
            server,
            RuntimeHostConfig {
                state_dir,
                environment_id: "env-chat".parse().unwrap(),
                environment_name: None,
            },
            lifecycle.clone(),
        ));
        let session =
            MuxSession::open_local_unix(client, SessionRole::Initiator, SessionOptions::default())
                .unwrap();
        Self {
            rpc: RpcClient::new(session),
            task,
            lifecycle,
        }
    }

    async fn stop(self) {
        self.lifecycle.runtime_token.cancel();
        self.task.await.unwrap().unwrap();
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

    async fn check_migration(&self, bot: &str) {
        use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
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
        let key = URL_SAFE_NO_PAD.decode(bundle.key_base64_url).unwrap();
        let packed = URL_SAFE_NO_PAD.decode(bundle.ciphertext).unwrap();
        let aad = format!(
            "Sigo bot-migration-bundle v1\0{}\0env-chat\0env-destination\0{bot}",
            bundle.migration_id
        );
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).unwrap());
        let nonce = Nonce::try_assume_unique_for_key(&packed[1..13]).unwrap();
        let mut ciphertext = packed[13..].to_vec();
        let bytes = key
            .open_in_place(nonce, Aad::from(aad.as_bytes()), &mut ciphertext)
            .unwrap();
        let plaintext = std::str::from_utf8(bytes).unwrap();
        assert!(!plaintext.contains(TOKEN));
        assert!(!plaintext.contains("token_envelope"));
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
async fn only_a_fresh_private_start_can_pair_and_removing_stops_the_lease() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let runtime = Runtime::start(dir.clone(), &telegram, Arc::clone(&clock), None);
    let bot = runtime.create_bot().await;
    let chats = runtime.chats();
    let submit = |bot_id: String, token: &str| SubmitTelegramTokenRequest {
        bot_id,
        token: token.into(),
    };
    let error = chats
        .submit_telegram_token(
            &submit(bot.clone(), "123456789:bad_token"),
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(!error.to_string().contains("bad_token"));
    let account = chats
        .submit_telegram_token(&submit(bot.clone(), TOKEN), RpcCallOptions::default())
        .await
        .unwrap()
        .account
        .unwrap();
    assert_eq!(account.name, "Ada");
    assert_eq!(account.status(), ChatAccountStatus::NotPaired);
    assert!(!format!("{account:?}").contains(TOKEN));
    assert!(
        chats
            .submit_telegram_token(
                &submit(runtime.create_bot().await, TOKEN),
                RpcCallOptions::default()
            )
            .await
            .is_err()
    );
    let internal = RuntimeInternalServiceClient::new(runtime.rpc.clone());
    assert!(
        internal
            .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
            .await
            .unwrap()
            .idle
    );
    let expired = runtime.pair_link(&account.id).await;
    clock.advance(Duration::from_secs(600));
    telegram.push(message(1, 7, &expired)).await;
    telegram.wait_for_ack().await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    tokio::time::timeout(Duration::from_secs(5), async {
        while !internal
            .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
            .await
            .unwrap()
            .idle
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("expired pairing lease");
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
    let mut forwarded = message(2, 7, &start);
    forwarded["message"]["forward_origin"] = json!({"type": "user"});
    let mut group = message(3, 7, &start);
    group["message"]["chat"]["type"] = json!("group");
    telegram.push(forwarded).await;
    telegram.push(group).await;
    telegram.push(message(4, 7, "Hello")).await;
    telegram.wait_for_ack().await;
    assert_eq!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::NotPaired
    );
    assert_eq!(telegram.sent().await, Vec::<Value>::new());

    telegram.push(message(5, 9, &start)).await;
    telegram.wait_for_ack().await;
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
    let snapshot = tokio::time::timeout(Duration::from_secs(3), async {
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

    assert!(
        !internal
            .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
            .await
            .unwrap()
            .idle
    );
    chats
        .remove_chat_account(
            &RemoveChatAccountRequest {
                account_id: account.id,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(
        internal
            .idle_check(&IdleCheckRequest {}, RpcCallOptions::default())
            .await
            .unwrap()
            .idle
    );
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
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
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

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

async fn brain(
    mut request: Option<Value>,
) -> (Arc<dyn ModelAccessPort>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut received = Vec::new();
            let mut chunk = [0u8; 8192];
            loop {
                let n = stream.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&chunk[..n]);
                if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n")
                    && serde_json::from_slice::<Value>(&received[end + 4..]).is_ok()
                {
                    break;
                }
            }
            let answer = request.take().unwrap_or_else(|| json!({"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "Hello from Ada."}}]})).to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                answer.len()
            );
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(answer.as_bytes()).await;
        }
    });
    (
        Arc::new(HttpModelAccess {
            protocol: "openai-completions",
            base_url,
        }),
        task,
    )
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
    let bot = runtime.create_bot().await;
    let account = runtime
        .chats()
        .submit_telegram_token(
            &SubmitTelegramTokenRequest {
                bot_id: bot.clone(),
                token: TOKEN.into(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .account
        .unwrap();
    let start = runtime.pair_link(&account.id).await;
    telegram.push(message(700, 9, &start)).await;
    telegram.wait_for_ack().await;

    telegram.fail_sends(true).await;
    telegram.push(message(701, 9, "Hello Ada")).await;
    telegram.wait_for_ack().await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while !runtime.bot(&bot).await.items.iter().any(|item| {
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
    telegram.wait_for_ack().await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while telegram.sent().await.is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let items = runtime.bot(&bot).await.items;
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
    telegram.wait_for_ack().await;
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
    telegram.wait_for_ack().await;
    let items = runtime.bot(&bot).await.items;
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
    let account = runtime
        .chats()
        .submit_telegram_token(
            &SubmitTelegramTokenRequest {
                bot_id: bot.clone(),
                token: TOKEN.into(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .account
        .unwrap();
    let start = runtime.pair_link(&account.id).await;
    telegram.push(message(1, 9, &start)).await;
    telegram
        .push(message(
            2,
            9,
            &format!("Fix login in {}", checkout.display()),
        ))
        .await;
    telegram.wait_for_ack().await;
    let response = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let response = runtime.bot(&bot).await;
            if !response.decision_cards_json.is_empty() {
                break response;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(response.bot.unwrap().in_progress_count, 0);
    let card: Value = serde_json::from_str(&response.decision_cards_json[0]).unwrap();
    assert_eq!(card["kind"], "question");
    assert_eq!(card["payload"]["answerableOn"], "trusted_device");
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

//! The first message makes the first Bot (ADR-0118), as a client of the Bots service sees it.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::{FakeActivity, HttpModelAccess, SavedSocket, clock, open_state_with_model, start_rpc};
use serde_json::{Value, json};
use sigo_bots::{BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, ModelAccessPort};
use sigo_coding_plans::StoredModelFacts;
use sigo_model_access::{
    ModelReadiness, ModelReadinessFix, ModelReadinessState, ModelTargetError, ResolvedModelTarget,
};
use sigo_protocol::bots::v1::{
    BotsServiceClient, DeleteBotRequest, GetBotRequest, ListBotsRequest, ListBotsResponse,
    SendFirstBotMessageRequest, SendFirstBotMessageResponse, StreamBotsRequest,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, CredentialId};
use sigo_types::time::UnixMs;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::sync::Notify;

/// A computer whose models the test switches on and off.
struct Models {
    /// A model is there for the first Bot.
    available: AtomicBool,
    /// Looking at the computer again finds a model.
    found_on_refresh: bool,
    /// The model still answers after the Bot was made.
    holds: AtomicBool,
    /// Looking at the model of the new Bot takes until `go`.
    waits: AtomicBool,
    asked: Notify,
    go: Notify,
    endpoint: HttpModelAccess,
}

fn no_model() -> ModelReadiness {
    ModelReadiness {
        state: ModelReadinessState::NoModel,
        fix: Some(ModelReadinessFix::OpenModelSettings),
        ..Default::default()
    }
}

fn readiness(ready: bool) -> ModelReadiness {
    if ready {
        ModelReadiness {
            state: ModelReadinessState::Ready,
            ..Default::default()
        }
    } else {
        no_model()
    }
}

impl ModelAccessPort for Models {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn first_bot_model(&self) -> BoxFuture<'_, Option<ModelReadiness>> {
        let ready = self.available.load(Ordering::SeqCst);
        Box::pin(async move { Some(readiness(ready)) })
    }

    fn stored_model_facts(&self) -> BoxFuture<'_, StoredModelFacts> {
        Box::pin(async { StoredModelFacts::default() })
    }

    fn assign_first_bot_model<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async move {
            if self.waits.load(Ordering::SeqCst) {
                self.asked.notify_one();
                self.go.notified().await;
            }
            readiness(self.holds.load(Ordering::SeqCst))
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        self.endpoint.resolve_model_target(bot_id)
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        if self.found_on_refresh {
            self.available.store(true, Ordering::SeqCst);
        }
        Box::pin(async {})
    }
}

/// An HTTP model that says the same to everyone.
async fn answering_endpoint() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut received = Vec::new();
                let mut chunk = [0_u8; 8192];
                while let Ok(read @ 1..) = stream.read(&mut chunk).await {
                    received.extend_from_slice(&chunk[..read]);
                    let body = received.windows(4).position(|w| w == b"\r\n\r\n");
                    if body.is_some_and(|at| {
                        serde_json::from_slice::<Value>(&received[at + 4..]).is_ok()
                    }) {
                        break;
                    }
                }
                let answer = json!({"choices": [{
                    "finish_reason": "stop",
                    "message": {"role": "assistant", "content": "On it."},
                }]})
                .to_string();
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    answer.len()
                );
                let _ = stream.write_all((head + &answer).as_bytes()).await;
            });
        }
    });
    url
}

struct Bench {
    dir: PathBuf,
    models: Arc<Models>,
    state: Arc<BotsServiceState>,
}

impl Bench {
    async fn open(available: bool, found_on_refresh: bool) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-first-bot-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let models = Arc::new(Models {
            available: AtomicBool::new(available),
            found_on_refresh,
            holds: AtomicBool::new(true),
            waits: AtomicBool::new(false),
            asked: Notify::new(),
            go: Notify::new(),
            endpoint: HttpModelAccess {
                protocol: "openai-completions",
                base_url: answering_endpoint().await,
            },
        });
        let state = Self::state(&dir, &models).await;
        Self { dir, models, state }
    }

    async fn state(dir: &Path, models: &Arc<Models>) -> Arc<BotsServiceState> {
        let model: Arc<dyn ModelAccessPort> = Arc::<Models>::clone(models);
        open_state_with_model(dir, &FakeActivity::new(), clock(), model, SavedSocket(None)).await
    }

    /// The Runtime ends where it stands and another one starts on the same files.
    async fn restart(self) -> Self {
        self.state.shutdown();
        self.state.close().await;
        let Self { dir, models, .. } = self;
        let state = Self::state(&dir, &models).await;
        Self { dir, models, state }
    }

    /// A client, and what keeps its connection open.
    fn client(&self) -> (BotsServiceClient, impl Sized + use<>) {
        let (client, tasks, session, revocation, dispatch) = start_rpc(&self.state);
        (client, (tasks, session, revocation, dispatch))
    }

    async fn close(self) {
        self.state.shutdown();
        self.state.close().await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn send(
    client: &BotsServiceClient,
    text: &str,
    operation_id: &str,
) -> Result<SendFirstBotMessageResponse, RpcError> {
    client
        .send_first_bot_message(
            &SendFirstBotMessageRequest {
                text: text.to_owned(),
                operation_id: operation_id.to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
}

async fn list(client: &BotsServiceClient) -> ListBotsResponse {
    client
        .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
        .await
        .unwrap()
}

/// What the owner wrote, once the Bot is done and answered.
async fn answered_messages(client: &BotsServiceClient, bot_id: &str) -> Vec<String> {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let request = GetBotRequest {
                bot_id: bot_id.to_owned(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            };
            let bot = client
                .get_bot(&request, RpcCallOptions::default())
                .await
                .unwrap();
            let asked: Vec<_> = bot
                .items
                .iter()
                .filter(|item| item.kind == "user_message")
                .collect();
            let answered = |turn: &str| {
                bot.items.iter().any(|item| {
                    item.kind == "assistant_message"
                        && item.turn_id == turn
                        && item.parts.iter().any(|part| part.text == "On it.")
                })
            };
            if !asked.is_empty()
                && bot.active_turn_json.is_empty()
                && asked.iter().any(|item| answered(&item.turn_id))
            {
                return asked.iter().map(|item| item.text.clone()).collect();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the Bot answers")
}

#[tokio::test]
async fn the_first_message_makes_the_bot_that_was_announced_and_gets_an_answer() {
    let bench = Bench::open(true, false).await;
    let (client, _client_link) = bench.client();

    let before = list(&client).await;
    assert_eq!(before.bots, []);
    let first = before.first_bot.expect("a first Bot is announced");
    assert_eq!(first.name, "Nova");
    let readiness: Value = serde_json::from_str(&first.model_readiness_json).unwrap();
    assert_eq!(readiness["state"], "ready");
    assert!(list(&client).await.bots.is_empty(), "asking makes nothing");

    let sent = send(&client, "Check the build", "op_first").await.unwrap();
    let bot = sent.bot.unwrap();
    assert_eq!((&bot.name, &bot.avatar), (&first.name, &first.avatar));
    let asked = answered_messages(&client, &bot.id).await;
    assert_eq!(asked, ["Check the build"]);
    let after = list(&client).await;
    assert_eq!(after.bots.len(), 1);
    assert_eq!(after.first_bot, None);
    bench.close().await;
}

#[tokio::test]
async fn a_repeated_message_changes_nothing() {
    let bench = Bench::open(true, false).await;
    let (client, _client_link) = bench.client();
    let sent = send(&client, "Check the build", "op_same").await.unwrap();
    let again = send(&client, "Check the build", "op_same").await.unwrap();
    let bot = sent.bot.unwrap();
    assert_eq!(again.bot.unwrap().id, bot.id);
    assert_eq!(again.user_item.unwrap().id, sent.user_item.unwrap().id);
    assert_eq!(list(&client).await.bots.len(), 1);
    assert_eq!(
        answered_messages(&client, &bot.id).await,
        ["Check the build"]
    );
    bench.close().await;
}

#[tokio::test]
async fn two_devices_at_once_get_one_bot_with_both_messages() {
    let bench = Bench::open(true, false).await;
    let (phone, _phone_link) = bench.client();
    let (desktop, _desktop_link) = bench.client();
    let (one, two) = tokio::join!(
        send(&phone, "From the phone", "op_phone"),
        send(&desktop, "From the desktop", "op_desktop"),
    );
    let (one, two) = (one.unwrap().bot.unwrap(), two.unwrap().bot.unwrap());
    assert_eq!(one.id, two.id);
    assert_eq!(list(&phone).await.bots.len(), 1);
    let mut asked = answered_messages(&phone, &one.id).await;
    asked.sort();
    assert_eq!(asked, ["From the desktop", "From the phone"]);
    bench.close().await;
}

#[tokio::test]
async fn without_a_model_the_message_is_refused_and_no_bot_is_made() {
    let bench = Bench::open(false, false).await;
    let (client, _client_link) = bench.client();
    let first = list(&client).await.first_bot.unwrap();
    let shown: Value = serde_json::from_str(&first.model_readiness_json).unwrap();
    assert_eq!(shown["state"], "no_model");
    assert_eq!(shown["fix"]["kind"], "open_model_settings");

    let error = send(&client, "Check the build", "op_refused")
        .await
        .unwrap_err();
    let RpcError::Status { domain_code, .. } = error else {
        panic!("not an answer of the service: {error}");
    };
    assert_eq!(domain_code, "model_not_ready");
    let after = list(&client).await;
    assert_eq!(after.bots, []);
    assert!(after.first_bot.is_some());

    // The person adds a model, and the same message goes through.
    bench.models.available.store(true, Ordering::SeqCst);
    let sent = send(&client, "Check the build", "op_refused").await;
    assert!(sent.is_ok());
    bench.close().await;
}

#[tokio::test]
async fn a_model_that_arrived_since_the_last_look_is_found() {
    let bench = Bench::open(false, true).await;
    let (client, _client_link) = bench.client();
    assert!(send(&client, "Check the build", "op_found").await.is_ok());
    bench.close().await;
}

#[tokio::test]
async fn a_message_that_cannot_be_sent_leaves_no_bot() {
    let bench = Bench::open(true, false).await;
    let (client, _client_link) = bench.client();
    bench.models.holds.store(false, Ordering::SeqCst);
    assert!(send(&client, "Check the build", "op_failed").await.is_err());
    let after = list(&client).await;
    assert!(after.bots.is_empty(), "no Bot without a message");
    assert!(after.first_bot.is_some());

    bench.models.holds.store(true, Ordering::SeqCst);
    let sent = send(&client, "Check the build", "op_failed").await.unwrap();
    let asked = answered_messages(&client, &sent.bot.unwrap().id).await;
    assert_eq!(asked, ["Check the build"]);
    bench.close().await;
}

#[tokio::test]
async fn deleting_the_last_bot_announces_the_first_one_again() {
    let bench = Bench::open(true, false).await;
    let (client, _client_link) = bench.client();
    let mut stream = client
        .stream_bots(
            &StreamBotsRequest {
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let snapshot: Value =
        serde_json::from_str(&stream.recv().await.unwrap().unwrap().event_json).unwrap();
    assert_eq!(snapshot["kind"], "snapshot");
    assert_eq!(snapshot["firstBot"]["name"], "Nova");

    let first = send(&client, "Check the build", "op_one").await.unwrap();
    let first = first.bot.unwrap().id;
    answered_messages(&client, &first).await;
    client
        .delete_bot(
            &DeleteBotRequest {
                bot_id: first.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(list(&client).await.first_bot.is_some());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let frame = stream.recv().await.unwrap().expect("the stream goes on");
            let event: Value = serde_json::from_str(&frame.event_json).unwrap_or_default();
            if event["kind"] == "bots_updated" && event["bots"] == json!([]) {
                break assert_eq!(event["firstBot"]["modelReadiness"]["state"], "ready");
            }
        }
    })
    .await
    .expect("open clients learn it");

    let second = send(&client, "Start over", "op_two").await.unwrap();
    assert_ne!(second.bot.unwrap().id, first);
    bench.close().await;
}

#[tokio::test]
async fn a_restart_while_the_first_message_is_on_its_way_leaves_no_empty_bot() {
    let bench = Bench::open(true, false).await;
    bench.models.waits.store(true, Ordering::SeqCst);
    let (client, client_link) = bench.client();
    let sending = tokio::spawn(async move { send(&client, "Check the build", "op_cut").await });
    bench.models.asked.notified().await;
    let bench = bench.restart().await;
    sending.abort();
    drop(client_link);
    bench.models.waits.store(false, Ordering::SeqCst);

    let (client, _client_link) = bench.client();
    let after = list(&client).await;
    assert_eq!(after.bots, []);
    assert!(after.first_bot.is_some(), "the first Bot is still offered");
    let sent = send(&client, "Check the build", "op_cut").await.unwrap();
    let asked = answered_messages(&client, &sent.bot.unwrap().id).await;
    assert_eq!(asked, ["Check the build"]);
    bench.close().await;
}

#[tokio::test]
async fn a_client_that_leaves_while_it_sends_gets_its_bot_with_the_message() {
    let bench = Bench::open(true, false).await;
    bench.models.waits.store(true, Ordering::SeqCst);
    let (client, _client_link) = bench.client();
    let sender = client.clone();
    let sending = tokio::spawn(async move { send(&sender, "Check the build", "op_left").await });
    bench.models.asked.notified().await;
    sending.abort();
    assert!(sending.await.unwrap_err().is_cancelled());
    assert_eq!(list(&client).await.bots, [], "no Bot without its message");
    bench.models.waits.store(false, Ordering::SeqCst);
    bench.models.go.notify_one();

    // The call goes on without its client, and trying again adds nothing.
    let sent = send(&client, "Check the build", "op_left").await.unwrap();
    let asked = answered_messages(&client, &sent.bot.unwrap().id).await;
    assert_eq!(asked, ["Check the build"]);
    assert_eq!(list(&client).await.bots.len(), 1);
    bench.close().await;
}

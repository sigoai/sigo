use std::fs;
use std::path::PathBuf;

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_channel::{carrier::memory_carrier_pair, limits::MAX_SECURE_CHANNEL_FRAME};
use sigo_protocol::bots::v1::{BotsServiceClient, GetBotInboxRequest, ListBotsRequest};
use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeLimitedPlan, RuntimeModelFacts, RuntimeStateSnapshot,
};
use sigo_protocol::runtime_state::write_runtime_state;
use sigo_protocol::tasks::v1::TasksServiceClient;
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, decode_open_header};

use super::*;
use crate::{RuntimeSupervisor, RuntimeSupervisorConfig};
use sigo_host_state::SupervisionRegistry;

fn codex_only() -> BoxFuture<'static, Option<Vec<DetectedCliAgent>>> {
    let mut agents = undiscovered_host_runtimes(7);
    for agent in &mut agents {
        if agent.id.as_str() == "codex" {
            "ready".clone_into(&mut agent.status);
        }
    }
    Box::pin(std::future::ready(Some(agents)))
}

/// A Host daemon whose Runtime cannot start, and a client of it.
struct Bench {
    dir: PathBuf,
    supervisor: RuntimeSupervisor,
    rpc: RpcClient,
}

impl Bench {
    fn new(state: Option<RuntimeStateSnapshot>) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-first-bot-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        if let Some(state) = state {
            write_runtime_state(&dir, &state, None).unwrap();
        }
        let supervisor = RuntimeSupervisor::with_plan_probe(
            RuntimeSupervisorConfig {
                state_dir: dir.clone(),
                fallback_environment_id: "env-test".parse().unwrap(),
                executable: Some(dir.join("must-never-spawn")),
                idle_timeout: Duration::from_mins(1),
                retry_base_ms: 500,
                retry_max_ms: 5_000,
            },
            SupervisionRegistry::new(),
            codex_only,
        );
        let (client, server) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let client =
            MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
        let server =
            MuxSession::open_local(server, SessionRole::Responder, SessionOptions::default());
        let serving = supervisor.clone();
        tokio::spawn(async move {
            while let Some(stream) = server.accept_stream().await {
                let serving = serving.clone();
                tokio::spawn(async move {
                    let header = decode_open_header(&stream.options().metadata).unwrap();
                    serving
                        .forward_rpc_stream_with_token(
                            stream,
                            header,
                            "test",
                            CancellationToken::new(),
                        )
                        .await;
                });
            }
        });
        Self {
            dir,
            supervisor,
            rpc: RpcClient::new(client),
        }
    }

    fn bots(&self) -> BotsServiceClient {
        BotsServiceClient::new(self.rpc.clone())
    }

    async fn close(self) {
        self.supervisor.shutdown().await;
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn stream_request() -> StreamBotsRequest {
    StreamBotsRequest {
        protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        include_inbox: true,
        ..Default::default()
    }
}

fn parsed(frame: Option<StreamBotsResponse>) -> Value {
    serde_json::from_str(&frame.expect("the stream goes on").event_json).unwrap()
}

#[tokio::test]
async fn opening_the_bots_page_describes_the_first_bot_without_a_runtime() {
    let bench = Bench::new(None);
    let list = bench
        .bots()
        .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(list.environment_id, "env-test");
    assert_eq!(list.bots, []);
    let first = list.first_bot.unwrap();
    assert_eq!(first.name, "Nova");
    let readiness: Value = serde_json::from_str(&first.model_readiness_json).unwrap();
    assert_eq!(readiness["state"], "ready");
    assert_eq!(readiness["codingPlan"], "codex");

    let mut stream = bench
        .bots()
        .stream_bots(&stream_request(), RpcCallOptions::default())
        .await
        .unwrap();
    let snapshot = stream.recv().await.unwrap().unwrap();
    assert!(snapshot.inbox.as_ref().is_some_and(|inbox| inbox.reset));
    let snapshot = parsed(Some(snapshot));
    assert_eq!(snapshot["kind"], "snapshot");
    assert_eq!(
        snapshot["firstBot"]["avatar"],
        json!({"seed": 5, "tone": 5})
    );
    assert_eq!(snapshot["firstBot"].get("modelReadiness"), None);
    let update = parsed(stream.recv().await.unwrap());
    assert_eq!(update["kind"], "bots_updated");
    assert_eq!(update["firstBot"]["modelReadiness"]["state"], "ready");

    let inbox = TasksServiceClient::new(bench.rpc.clone())
        .get_bot_inbox(&GetBotInboxRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(inbox.local_tasks, Some(LocalTaskInbox::default()));

    assert_eq!(bench.supervisor.active_pid(), None);
    let left = fs::read_dir(&bench.dir).unwrap().count();
    assert_eq!(left, 0, "asking writes nothing");
    bench.close().await;
}

#[tokio::test]
async fn what_the_last_runtime_knew_about_models_counts() {
    let limited = |resets_at| RuntimeStateSnapshot {
        model_facts: Some(RuntimeModelFacts {
            limited_plans: vec![RuntimeLimitedPlan {
                coding_plan: "codex".to_owned(),
                resets_at: Some(resets_at),
            }],
            key_ready: false,
        }),
        ..Default::default()
    };
    for (resets_at, state) in [(i64::MAX, "limit_reached"), (1, "ready")] {
        let bench = Bench::new(Some(limited(resets_at)));
        let list = bench
            .bots()
            .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        let readiness: Value =
            serde_json::from_str(&list.first_bot.unwrap().model_readiness_json).unwrap();
        assert_eq!(readiness["state"], state);
        bench.close().await;
    }
}

#[tokio::test]
async fn a_computer_that_has_or_may_have_a_bot_asks_the_runtime() {
    let with_bot = Bench::new(Some(RuntimeStateSnapshot {
        has_configured_work: true,
        bots: vec![RuntimeBot {
            id: "bot_1".to_owned(),
            ..Default::default()
        }],
        ..Default::default()
    }));
    let unreadable = Bench::new(None);
    fs::write(unreadable.dir.join("runtime-state.pb"), [0xff; 8]).unwrap();
    // The last Runtime could not read the store, so it named no Bot and left no word of them.
    let unread = Bench::new(None);
    fs::write(unread.dir.join("bots.sqlite"), b"").unwrap();
    let degraded = Bench::new(Some(RuntimeStateSnapshot {
        has_webhook_endpoints: true,
        ..Default::default()
    }));
    for bench in [with_bot, unreadable, unread, degraded] {
        let error = bench
            .bots()
            .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
            .await
            .unwrap_err();
        let RpcError::Status { domain_code, .. } = error else {
            panic!("not an answer: {error}");
        };
        assert_eq!(domain_code, "runtime_unavailable");
        bench.close().await;
    }
}

#[tokio::test]
async fn an_open_stream_goes_on_from_the_runtime_that_starts() {
    let dir = std::env::temp_dir().join(format!("sigo-first-bot-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let mut answers = FirstBotAnswers::new(&dir, "env-test".parse().unwrap());
    answers.set_probe(codex_only);
    let (client, server) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let server = MuxSession::open_local(server, SessionRole::Responder, SessionOptions::default());
    let running = watch::Sender::new(false);
    let watching = running.subscribe();
    let answered = tokio::spawn(async move {
        let incoming = server.accept_stream().await.unwrap();
        answers
            .answer(
                Question::StreamBots,
                incoming,
                watching,
                &CancellationToken::new(),
            )
            .await
    });
    let mut stream = BotsServiceClient::new(RpcClient::new(client))
        .stream_bots(&stream_request(), RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(parsed(stream.recv().await.unwrap())["kind"], "snapshot");
    running.send_replace(true);
    let Answer::LeftToRuntime { request, .. } = answered.await.unwrap() else {
        panic!("the Runtime takes the stream over");
    };
    assert_eq!(
        StreamBotsRequest::decode(request.as_slice()).unwrap(),
        stream_request()
    );
    let _ = fs::remove_dir_all(&dir);
}

//! Migration drift of one `bots.sqlite` namespace takes down only the services of that namespace.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::Connection;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_host_state::DegradedCode;
use sigo_protocol::bots::v1::{
    BotAvatar, BotSnapshotsServiceClient, BotsServiceClient, CreateBotRequest,
    ExportMigrationRequest, GetBotInboxRequest, GetSnapshotKeyRequest, ListBotsRequest,
    ListLocalTasksRequest, StreamBotsRequest,
};
use sigo_protocol::chat_apps::v1::{ChatAppsServiceClient, ListChatAccountsRequest};
use sigo_protocol::connectors::v2::{ConnectorsServiceClient, ListConnectorsRequest};
use sigo_protocol::model_access::v1::{GetOverviewRequest, ModelAccessServiceClient};
use sigo_protocol::routines::v1::{
    CreateRoutineRequest, ListRoutinesRequest, RoutineTriggerInput, RoutinesServiceClient,
    RunRoutineNowRequest, ScheduleTrigger, routine_trigger_input::Trigger as TriggerInputOneof,
};
use sigo_protocol::runtime::v1::{
    DrainRequest, IdleCheckRequest, RuntimeInternalServiceClient, WakeRequest, WakeSource,
};
use sigo_protocol::runtime_state::read_runtime_state;
use sigo_protocol::skills::v1::{ListSkillsRequest, SkillsServiceClient};
use sigo_protocol::tasks::v1::TasksServiceClient;
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, StatusCode};
use sigo_runtime::{RuntimeHostConfig, serve_runtime_unix_stream};
use tokio::net::UnixStream;
use tokio::task::JoinHandle;
use uuid::Uuid;

const NAMESPACES: [&str; 7] = [
    "chat-apps",
    "bots",
    "routines",
    "skills",
    "model-access",
    "connectors",
    "tasks",
];

struct StateDir(PathBuf);

impl StateDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-runtime-drift-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        Self(dir)
    }

    fn sql(&self, sql: &str) {
        self.conn().execute_batch(sql).unwrap();
    }

    fn conn(&self) -> Connection {
        Connection::open(self.0.join("bots.sqlite")).unwrap()
    }

    /// Renames the first applied migration and returns the name it had.
    fn drift(&self, namespace: &str) -> String {
        let name: String = self
            .conn()
            .query_row(
                "SELECT name FROM schema_migrations WHERE namespace = ?1 ORDER BY version LIMIT 1",
                [namespace],
                |row| row.get(0),
            )
            .unwrap();
        self.rename(namespace, &name, "from_another_build");
        name
    }

    fn rename(&self, namespace: &str, from: &str, to: &str) {
        self.sql(&format!(
            "UPDATE schema_migrations SET name = '{to}'
             WHERE namespace = '{namespace}' AND name = '{from}';"
        ));
    }
}

impl Drop for StateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Runtime {
    server: JoinHandle<Result<(), sigo_runtime::RuntimeHostError>>,
    rpc: RpcClient,
}

impl Runtime {
    fn start(state_dir: &Path) -> Self {
        let (server, client) = UnixStream::pair().unwrap();
        let server = tokio::spawn(serve_runtime_unix_stream(
            server,
            RuntimeHostConfig {
                state_dir: state_dir.to_path_buf(),
                environment_id: "env-drift".parse().unwrap(),
                environment_name: Some("Drift Mac".to_owned()),
            },
        ));
        let session =
            MuxSession::open_local_unix(client, SessionRole::Initiator, SessionOptions::default())
                .unwrap();
        Self {
            server,
            rpc: RpcClient::new(session),
        }
    }

    fn internal(&self) -> RuntimeInternalServiceClient {
        RuntimeInternalServiceClient::new(self.rpc.clone())
    }

    async fn stop(self) {
        self.internal()
            .drain(&DrainRequest {}, RpcCallOptions::default())
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), self.server)
            .await
            .expect("the Runtime drains")
            .unwrap()
            .unwrap();
    }

    /// Calls one read of the service that owns `namespace`.
    async fn read(&self, namespace: &str) -> Result<(), RpcError> {
        let rpc = self.rpc.clone();
        let options = RpcCallOptions::default();
        match namespace {
            "bots" => BotsServiceClient::new(rpc)
                .list_bots(&ListBotsRequest {}, options)
                .await
                .map(|response| assert_eq!(response.bots.len(), 1)),
            "routines" => RoutinesServiceClient::new(rpc)
                .list_routines(&ListRoutinesRequest::default(), options)
                .await
                .map(|response| assert_eq!(response.routines.len(), 1)),
            "skills" => SkillsServiceClient::new(rpc)
                .list_skills(&ListSkillsRequest::default(), options)
                .await
                .map(|_| ()),
            "model-access" => ModelAccessServiceClient::new(rpc)
                .get_overview(&GetOverviewRequest::default(), options)
                .await
                .map(|_| ()),
            "chat-apps" => ChatAppsServiceClient::new(rpc)
                .list_chat_accounts(
                    &ListChatAccountsRequest {
                        bot_id: "bot_any".to_owned(),
                    },
                    options,
                )
                .await
                .map(|_| ()),
            "connectors" => ConnectorsServiceClient::new(rpc)
                .list_connectors(&ListConnectorsRequest::default(), options)
                .await
                .map(|_| ()),
            "tasks" => TasksServiceClient::new(rpc)
                .list_local_tasks(
                    &ListLocalTasksRequest {
                        bot_id: "bot_any".to_owned(),
                    },
                    options,
                )
                .await
                .map(|_| ()),
            other => panic!("unknown namespace {other}"),
        }
    }
}

fn assert_drift(err: &RpcError, namespace: &str) {
    let RpcError::Status {
        status,
        domain_code,
        message,
        ..
    } = err
    else {
        panic!("expected a status, got {err:?}")
    };
    assert_eq!(domain_code, "store_migration_drift", "{message}");
    assert_eq!(*status, StatusCode::FailedPrecondition as i32);
    assert!(message.contains(&format!("'{namespace}'")), "{message}");
    assert!(message.contains("from_another_build"), "{message}");
    assert!(message.contains("sigo daemon stop && mkdir"), "{message}");
}

#[tokio::test]
async fn a_failed_preset_skill_binding_rolls_back_new_bot_and_its_materials() {
    let state = StateDir::new();
    let runtime = Runtime::start(&state.0);
    let bots = BotsServiceClient::new(runtime.rpc.clone());
    let list = || bots.list_bots(&ListBotsRequest {}, RpcCallOptions::default());
    assert_eq!(list().await.unwrap().bots, vec![]);
    state.sql(
        "CREATE TRIGGER fail_binding AFTER INSERT ON skill_bot_bindings
         BEGIN SELECT RAISE(ABORT, 'binding failed'); END;",
    );
    let request = CreateBotRequest {
        name: "Sentinel".to_owned(),
        preset: "issue-to-pr".to_owned(),
        avatar: Some(BotAvatar { seed: 5, tone: 2 }),
        responsibility: "Watch.".to_owned(),
        runtime: "local".to_owned(),
        agent_driver: "claude-code".to_owned(),
        imports: None,
    };
    let result = bots.create_bot(&request, RpcCallOptions::default()).await;
    assert!(result.is_err());
    assert_eq!(list().await.unwrap().bots, vec![]);
    let materials = state.0.join("bots");
    assert!(!materials.exists() || materials.read_dir().unwrap().next().is_none());

    state.sql("DROP TRIGGER fail_binding");
    let created = bots
        .create_bot(&request, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(list().await.unwrap().bots.len(), 1);
    assert_eq!(created.documents.len(), 2);
    runtime.stop().await;
}

/// A Runtime state directory with one Bot and one Routine that is due.
async fn state_with_a_bot_and_a_due_routine() -> (StateDir, String, String) {
    let state = StateDir::new();
    let runtime = Runtime::start(&state.0);
    let bot = BotsServiceClient::new(runtime.rpc.clone())
        .create_bot(
            &CreateBotRequest {
                name: "Sentinel".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 5, tone: 2 }),
                responsibility: "Watch.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .bot
        .unwrap();
    let routine = RoutinesServiceClient::new(runtime.rpc.clone())
        .create_routine(
            &CreateRoutineRequest {
                bot_id: bot.id.clone(),
                name: "Hourly".to_owned(),
                instructions: "Look around.".to_owned(),
                trigger: Some(RoutineTriggerInput {
                    trigger: Some(TriggerInputOneof::Schedule(ScheduleTrigger {
                        schedule_kind: "interval".to_owned(),
                        has_interval_ms: true,
                        interval_ms: 3_600_000,
                        ..ScheduleTrigger::default()
                    })),
                }),
                ..CreateRoutineRequest::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .routine
        .unwrap();
    runtime.stop().await;
    (state, bot.id, routine.id)
}

#[tokio::test]
async fn drift_in_one_namespace_fails_only_its_own_service() {
    let (state, ..) = state_with_a_bot_and_a_due_routine().await;
    for drifted in NAMESPACES {
        let original = state.drift(drifted);
        let runtime = Runtime::start(&state.0);
        for namespace in NAMESPACES {
            let result = runtime.read(namespace).await;
            // The Bots service answers for Local Tasks, so its own drift closes both.
            if namespace == drifted || (namespace, drifted) == ("tasks", "bots") {
                assert_drift(&result.unwrap_err(), drifted);
            } else {
                result.unwrap_or_else(|err| panic!("{namespace} with {drifted} drifted: {err:?}"));
            }
        }
        runtime.stop().await;

        let degraded = sigo_runtime::degraded_capabilities(&state.0);
        assert_eq!(degraded.len(), 1, "{degraded:?}");
        assert_eq!(degraded[0].module, format!("{drifted}_store"));
        assert_eq!(degraded[0].code, DegradedCode::StoreDegraded);
        assert!(degraded[0].recovery_action.contains("bots.sqlite"));

        state.rename(drifted, "from_another_build", &original);
        assert_eq!(sigo_runtime::degraded_capabilities(&state.0), vec![]);
    }
}

#[tokio::test]
async fn drifted_bots_answer_every_call_and_never_run() {
    let (state, _, routine_id) = state_with_a_bot_and_a_due_routine().await;
    state.sql("UPDATE routine_routines SET next_run_at = 1;");
    state.drift("bots");
    let count = |table: &str| -> i64 {
        state
            .conn()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    };
    let items = count("bot_conversation_items");

    let runtime = Runtime::start(&state.0);
    let options = RpcCallOptions::default;
    let bots = BotsServiceClient::new(runtime.rpc.clone());
    assert_drift(
        &TasksServiceClient::new(runtime.rpc.clone())
            .get_bot_inbox(&GetBotInboxRequest::default(), options())
            .await
            .unwrap_err(),
        "bots",
    );
    let streamed = match bots
        .stream_bots(
            &StreamBotsRequest {
                protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
                ..StreamBotsRequest::default()
            },
            options(),
        )
        .await
    {
        Ok(mut stream) => stream.recv().await.map(|_| ()).unwrap_err(),
        Err(err) => err,
    };
    assert_drift(&streamed, "bots");
    assert_drift(
        &BotSnapshotsServiceClient::new(runtime.rpc.clone())
            .get_snapshot_key(&GetSnapshotKeyRequest::default(), options())
            .await
            .unwrap_err(),
        "bots",
    );

    // The due Routine neither runs nor keeps the Runtime awake for a Bot that cannot answer.
    let internal = runtime.internal();
    let wake = internal
        .wake(
            &WakeRequest {
                source: WakeSource::Schedule as i32,
                detail: None,
            },
            options(),
        )
        .await
        .unwrap();
    assert_eq!(wake.next_wake_at_ms, None);
    let run = RoutinesServiceClient::new(runtime.rpc.clone())
        .run_routine_now(
            &RunRoutineNowRequest {
                routine_id,
                ..RunRoutineNowRequest::default()
            },
            options(),
        )
        .await
        .unwrap_err();
    assert_drift(&run, "bots");
    let idle = internal
        .idle_check(&IdleCheckRequest {}, options())
        .await
        .unwrap();
    assert!(idle.idle);
    assert_eq!(idle.next_wake_at_ms, None);
    runtime.stop().await;

    let demand = read_runtime_state(&state.0)
        .unwrap()
        .unwrap()
        .demand
        .unwrap();
    assert!(!demand.wake_now);
    assert_eq!(demand.next_wake_at_ms, None);
    assert_eq!(count("bot_conversation_items"), items);
}

/// A bundle without the Routines or Skills of a Bot would lose them on the target computer.
#[tokio::test]
async fn a_bot_does_not_move_while_one_of_its_namespaces_is_drifted() {
    let (state, bot_id, _) = state_with_a_bot_and_a_due_routine().await;
    for namespace in ["routines", "skills", "connectors"] {
        let original = state.drift(namespace);
        let runtime = Runtime::start(&state.0);
        let err = BotSnapshotsServiceClient::new(runtime.rpc.clone())
            .export_migration(
                &ExportMigrationRequest {
                    bot_id: bot_id.clone(),
                    target_environment_id: "env-target".to_owned(),
                    target_runtime: "local".to_owned(),
                    ..ExportMigrationRequest::default()
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert_drift(&err, namespace);
        runtime.stop().await;
        state.rename(namespace, "from_another_build", &original);
    }
}

/// What the updater runs on a copy before it switches releases.
#[test]
fn an_upgrade_rehearsal_reports_drift_without_failing() {
    let state = StateDir::new();
    let path = state.0.join("bots.sqlite");
    assert_eq!(sigo_runtime::rehearse_bots_store(&path).unwrap(), vec![]);
    state.drift("bots");
    state.drift("skills");
    let drifts = sigo_runtime::rehearse_bots_store(&path).unwrap();
    assert_eq!(drifts.len(), 2);
    assert_eq!(drifts[0].namespace, "bots");
    assert_eq!(drifts[1].namespace, "skills");
    let unchanged: i64 = state
        .conn()
        .query_row(
            "SELECT count(*) FROM schema_migrations WHERE name = 'from_another_build'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(unchanged, 2);

    // Local Tasks are opened for the Bots as well, and their drift is still told once.
    state.drift("tasks");
    let drifts = sigo_runtime::rehearse_bots_store(&path).unwrap();
    let namespaces: Vec<_> = drifts.iter().map(|it| it.namespace.as_str()).collect();
    assert_eq!(namespaces, ["bots", "tasks", "skills"]);
}

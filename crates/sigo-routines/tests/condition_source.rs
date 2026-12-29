//! A `Condition` watches a repository only. A Routine that watched a service is off, says why, and
//! runs again once its owner gives it another trigger (ADR-0110).

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::{Connection, params};
use serde_json::json;
use sigo_protocol::routines::v1::{
    CheckConditionsRequest, ConditionSource, ConditionTrigger, CreateRoutineRequest,
    GetRoutineRequest, ListRoutinesRequest, RoutineSummary, RoutineTriggerInput,
    RoutinesServiceClient, ScheduleTrigger, ToggleRoutineRequest, UpdateRoutineRequest,
    routine_trigger::Trigger as TriggerOneof, routine_trigger_input::Trigger as InputTrigger,
};
use sigo_routines::{
    ActivityLease, BotDirectoryPort, BotRoutinesMigrationBundle, Config, RoutinesServiceState,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_store::{SchemaPlan, SqliteStore, StoreConfig, StoreError};
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, codes};
use sigo_types::id::BotId;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use uuid::Uuid;

mod support;
use support::{Unlinked, rpc_client};

const REASON: &str = "A condition can only watch a repository, not a service. Edit this routine \
                      and choose Schedule or Webhook, then turn it on.";

struct NoActivity;

impl sigo_routines::RoutineActivityPort for NoActivity {
    fn acquire_lease(&self) -> ActivityLease {
        Box::new(())
    }

    fn set_next_wake_at_ms(&self, _wake_at: Option<UnixMs>) {}
}

struct ActiveBots;

impl BotDirectoryPort for ActiveBots {
    fn is_bot_active<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, Result<bool, DomainError>> {
        Box::pin(async { Ok(true) })
    }
}

struct TestStore {
    dir: PathBuf,
    clock: Arc<FakeClock>,
}

impl TestStore {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-condition-source-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        Self {
            dir,
            clock: Arc::new(FakeClock::new(UnixMs(1_760_000_000_000))),
        }
    }

    /// A database of the release before connector conditions were removed.
    fn before_the_removal() -> Self {
        let store = Self::new();
        let plan = sigo_routines::schema_plan();
        let published = SchemaPlan {
            namespace: plan.namespace,
            migrations: &plan.migrations[..2],
        };
        drop(store.sqlite(&published).unwrap());
        store
    }

    fn sqlite(&self, plan: &SchemaPlan) -> Result<SqliteStore, StoreError> {
        SqliteStore::open(
            self.dir.join("bots.sqlite"),
            Some(plan),
            StoreConfig::default(),
        )
    }

    fn conn(&self) -> Connection {
        Connection::open(self.dir.join("bots.sqlite")).unwrap()
    }

    async fn open(&self) -> RoutinesServiceState {
        let sqlite = self.sqlite(&sigo_routines::schema_plan()).unwrap();
        RoutinesServiceState::open(
            Config::new(
                self.dir.clone(),
                "01234567-89ab-4cde-8012-3456789abcde".parse().unwrap(),
                sqlite,
                Arc::new(NoActivity),
                Arc::new(ActiveBots),
                Arc::new(Unlinked),
            )
            .with_clock(Arc::<FakeClock>::clone(&self.clock)),
        )
        .await
        .unwrap()
    }

    /// Writes a Condition Routine as the previous release stored it: on, due and armed.
    fn insert_condition(&self, id: &str, source: &serde_json::Value) {
        let trigger = json!({
            "kind": "condition",
            "source": source,
            "operator": "gte",
            "threshold": 5.0,
            "pollIntervalMs": 60_000,
        })
        .to_string();
        let conn = self.conn();
        let old_schema = conn
            .prepare("SELECT model_slot FROM routine_routines LIMIT 0")
            .is_ok();
        let (column, value) = if old_schema {
            ("model_slot,", "'brain',")
        } else {
            ("", "")
        };
        conn.execute(
            &format!(
                "INSERT INTO routine_routines (
                id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json,
                {column} enabled, cooldown_ms, next_run_at, version, created_at, updated_at
             ) VALUES (?1, 'env', 'bot_test1', ?1, 'Look.', 'condition', ?2,
                {value} 1, 0, 1, 4, 1, 1)"
            ),
            params![id, trigger],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_condition_states (routine_id, state, updated_at)
             VALUES (?1, 'armed', 1)",
            params![id],
        )
        .unwrap();
    }
}

impl Drop for TestStore {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn service_source() -> serde_json::Value {
    json!({
        "sourceKind": "connector",
        "connectionId": "conn_linear1",
        "toolName": "linear_list_issues",
        "args": { "team": "SIGO" },
        "metric": "count",
    })
}

fn repository_source() -> serde_json::Value {
    json!({ "sourceKind": "repository", "repoPath": "/tmp/repo", "metric": "open_prs" })
}

fn condition(source_kind: &str) -> RoutineTriggerInput {
    RoutineTriggerInput {
        trigger: Some(InputTrigger::Condition(ConditionTrigger {
            source: Some(ConditionSource {
                source_kind: source_kind.to_owned(),
                repo_path: "/tmp/repo".to_owned(),
                metric: "open_prs".to_owned(),
            }),
            operator: "changed".to_owned(),
            poll_interval_ms: 60_000,
            ..ConditionTrigger::default()
        })),
    }
}

fn hourly() -> RoutineTriggerInput {
    RoutineTriggerInput {
        trigger: Some(InputTrigger::Schedule(ScheduleTrigger {
            schedule_kind: "interval".to_owned(),
            has_interval_ms: true,
            interval_ms: 3_600_000,
            ..ScheduleTrigger::default()
        })),
    }
}

/// The code and the message that a refused call answers with.
fn refusal<T: std::fmt::Debug>(answer: Result<T, RpcError>) -> (String, String) {
    match answer.unwrap_err() {
        RpcError::Status {
            domain_code,
            message,
            ..
        } => (domain_code, message),
        other => panic!("expected a status, got {other:?}"),
    }
}

async fn get(client: &RoutinesServiceClient, id: &str) -> RoutineSummary {
    let request = GetRoutineRequest {
        routine_id: id.to_owned(),
    };
    client
        .get_routine(&request, RpcCallOptions::default())
        .await
        .unwrap()
        .routine
        .unwrap()
}

fn assert_off_with_reason(routine: &RoutineSummary) {
    assert!(!routine.enabled);
    assert!(!routine.has_next_run_at);
    assert!(routine.has_disabled_reason);
    assert_eq!(routine.disabled_reason, REASON);
    let Some(TriggerOneof::Condition(condition)) =
        routine.trigger.as_ref().and_then(|t| t.trigger.as_ref())
    else {
        panic!("expected a condition, got {:?}", routine.trigger)
    };
    assert_eq!(condition.source, None);
    assert_eq!(routine.condition_state, None);
}

#[tokio::test]
async fn a_condition_on_a_service_is_rejected_and_names_the_next_step() {
    let store = TestStore::new();
    let state = store.open().await;
    let client = rpc_client(&state);
    let create = |trigger| CreateRoutineRequest {
        bot_id: "bot_test1".to_owned(),
        name: "Watch".to_owned(),
        instructions: "Look.".to_owned(),
        trigger: Some(trigger),
        ..CreateRoutineRequest::default()
    };

    let (code, message) = refusal(
        client
            .create_routine(&create(condition("connector")), RpcCallOptions::default())
            .await,
    );
    assert_eq!(code, codes::INVALID_REQUEST);
    assert_eq!(
        message,
        "A condition can only watch a repository. To follow a service, use a Schedule or Webhook \
         trigger."
    );

    let routine = client
        .create_routine(&create(condition("repository")), RpcCallOptions::default())
        .await
        .unwrap()
        .routine
        .unwrap();
    assert!(!routine.has_disabled_reason);
    let (code, _) = refusal(
        client
            .update_routine(
                &UpdateRoutineRequest {
                    routine_id: routine.id.clone(),
                    trigger: Some(condition("connector")),
                    ..UpdateRoutineRequest::default()
                },
                RpcCallOptions::default(),
            )
            .await,
    );
    assert_eq!(code, codes::INVALID_REQUEST);
    assert_eq!(get(&client, &routine.id).await, routine);
}

#[tokio::test]
async fn the_upgrade_turns_off_conditions_on_a_service_and_leaves_repository_conditions() {
    let store = TestStore::before_the_removal();
    store.insert_condition("rtn_service1", &service_source());
    store.insert_condition("rtn_repo1", &repository_source());

    let state = store.open().await;
    let client = rpc_client(&state);
    let listed = client
        .list_routines(&ListRoutinesRequest::default(), RpcCallOptions::default())
        .await
        .unwrap()
        .routines;
    assert_eq!(listed.len(), 2);

    let service = get(&client, "rtn_service1").await;
    assert_off_with_reason(&service);
    assert_eq!(service.version, 5);

    let repository = get(&client, "rtn_repo1").await;
    assert!(repository.enabled);
    assert!(!repository.has_disabled_reason);
    assert_eq!(repository.next_run_at, 1);
    assert_eq!(repository.version, 4);
    assert_eq!(repository.condition_state.unwrap().state, "armed");
}

#[tokio::test]
async fn a_failed_upgrade_changes_nothing() {
    let store = TestStore::before_the_removal();
    store.insert_condition("rtn_service1", &service_source());
    let conn = store.conn();
    conn.execute_batch(
        "CREATE TRIGGER routine_refuse_update BEFORE UPDATE ON routine_routines
         BEGIN SELECT RAISE(ABORT, 'refused'); END;",
    )
    .unwrap();
    let snapshot = || -> (String, i64, i64, i64) {
        let schema = conn
            .query_row(
                "SELECT group_concat(sql) FROM sqlite_master WHERE name LIKE 'routine_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let (enabled, next_run_at) = conn
            .query_row(
                "SELECT enabled, next_run_at FROM routine_routines",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let applied = conn
            .query_row(
                "SELECT max(version) FROM schema_migrations WHERE namespace = 'routines'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        (schema, enabled, next_run_at, applied)
    };
    let before = snapshot();

    let Err(err) = store.sqlite(&sigo_routines::schema_plan()) else {
        panic!("the upgrade must fail")
    };
    assert!(err.to_string().contains("refused"), "{err}");
    assert_eq!(snapshot(), before);
    assert_eq!((before.1, before.2, before.3), (1, 1, 2));
}

#[tokio::test]
async fn a_turned_off_routine_runs_again_only_with_another_trigger() {
    let store = TestStore::before_the_removal();
    store.insert_condition("rtn_service1", &service_source());
    let state = store.open().await;
    let client = rpc_client(&state);

    let toggle = ToggleRoutineRequest {
        routine_id: "rtn_service1".to_owned(),
        enabled: true,
        ..ToggleRoutineRequest::default()
    };
    let (code, message) = refusal(
        client
            .toggle_routine(&toggle, RpcCallOptions::default())
            .await,
    );
    assert_eq!(code, codes::INVALID_REQUEST);
    assert_eq!(message, REASON);
    let (_, message) = refusal(
        client
            .update_routine(
                &UpdateRoutineRequest {
                    routine_id: "rtn_service1".to_owned(),
                    has_enabled: true,
                    enabled: true,
                    ..UpdateRoutineRequest::default()
                },
                RpcCallOptions::default(),
            )
            .await,
    );
    assert_eq!(message, REASON);

    // A new name does not give it a trigger.
    let renamed = client
        .update_routine(
            &UpdateRoutineRequest {
                routine_id: "rtn_service1".to_owned(),
                has_name: true,
                name: "Linear watch".to_owned(),
                ..UpdateRoutineRequest::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .routine
        .unwrap();
    assert_eq!(renamed.name, "Linear watch");
    assert_off_with_reason(&renamed);

    let saved = client
        .update_routine(
            &UpdateRoutineRequest {
                routine_id: "rtn_service1".to_owned(),
                trigger: Some(hourly()),
                ..UpdateRoutineRequest::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .routine
        .unwrap();
    assert!(!saved.has_disabled_reason);
    assert!(!saved.enabled);
    let enabled = client
        .toggle_routine(&toggle, RpcCallOptions::default())
        .await
        .unwrap()
        .routine
        .unwrap();
    assert!(enabled.enabled);
    assert!(enabled.has_next_run_at);
}

/// The previous release runs on the upgraded store after a rolled-back update, and can turn on or
/// create such a Routine there.
#[tokio::test]
async fn a_condition_on_a_service_that_an_older_release_turned_on_is_turned_off_when_due() {
    let store = TestStore::new();
    let state = store.open().await;
    let client = rpc_client(&state);
    store.insert_condition("rtn_service1", &service_source());

    let checked = client
        .check_conditions(
            &CheckConditionsRequest::default(),
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
        .checked;
    assert_eq!(checked, vec![]);
    assert_off_with_reason(&get(&client, "rtn_service1").await);
    store.clock.advance(Duration::from_hours(1));
    assert!(!state.runtime_snapshot(store.clock.now().0).await.due_now);
}

#[tokio::test]
async fn a_moved_bot_brings_a_condition_on_a_service_turned_off() {
    let store = TestStore::new();
    let state = store.open().await;
    let client = rpc_client(&state);
    let entry = |id: &str, source: serde_json::Value| {
        json!({
            "id": id,
            "name": id,
            "instructions": "Look.",
            "trigger": {
                "kind": "condition",
                "source": source,
                "operator": "changed",
                "pollIntervalMs": 60_000,
            },
            "modelSlot": "brain",
            "enabled": true,
            "cooldownMs": 0,
        })
    };
    let bundle: BotRoutinesMigrationBundle = serde_json::from_value(json!({
        "version": 1,
        "botId": "bot_test1",
        "notificationsMuted": false,
        "routines": [
            entry("rtn_service1", service_source()),
            // How a computer of this release writes a condition without a source.
            entry("rtn_removed1", json!({ "sourceKind": "removed" })),
            entry("rtn_blank1", json!({ "sourceKind": "repository" })),
            entry("rtn_repo1", repository_source()),
        ],
    }))
    .unwrap();
    state
        .import_migration_routines_tx(
            &store.conn(),
            &"env".parse().unwrap(),
            &"bot_test1".parse().unwrap(),
            &bundle,
            &HashMap::new(),
            store.clock.now().0,
        )
        .unwrap();

    assert_off_with_reason(&get(&client, "rtn_service1").await);
    assert_off_with_reason(&get(&client, "rtn_removed1").await);
    assert_off_with_reason(&get(&client, "rtn_blank1").await);
    let repository = get(&client, "rtn_repo1").await;
    assert!(repository.enabled);
    assert!(!repository.has_disabled_reason);
}

#[tokio::test]
async fn upgraded_schedules_stay_off_until_the_owner_fixes_the_trigger() {
    let store = TestStore::before_the_removal();
    for (id, trigger) in [
        (
            "rtn_interval",
            json!({"scheduleKind":"interval","intervalMs":299_999}),
        ),
        (
            "rtn_cron",
            json!({"scheduleKind":"cron","cron":"1,58 * * * *"}),
        ),
        (
            "rtn_valid",
            json!({"scheduleKind":"interval","intervalMs":300_000}),
        ),
    ] {
        store.conn().execute(
            "INSERT INTO routine_routines (
                id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json,
                model_slot, enabled, cooldown_ms, next_run_at, version, created_at, updated_at
             ) VALUES (?1, 'env', 'bot_test1', ?1, 'Look.', 'schedule', json_set(?2, '$.kind', 'schedule'),
                'brain', 1, 0, 1, 4, 1, 1)",
            params![id, trigger.to_string()],
        ).unwrap();
    }
    drop(store.open().await);
    let state = store.open().await;
    let client = rpc_client(&state);
    assert!(get(&client, "rtn_valid").await.enabled);
    for id in ["rtn_interval", "rtn_cron"] {
        let old = get(&client, id).await;
        assert!(!old.enabled && !old.has_next_run_at);
        assert_eq!(old.version, 5);
        assert!(old.disabled_reason.contains("five minutes"));
        let toggle = ToggleRoutineRequest {
            routine_id: id.to_owned(),
            enabled: true,
            ..Default::default()
        };
        assert_eq!(
            refusal(
                client
                    .toggle_routine(&toggle, RpcCallOptions::default())
                    .await
            )
            .0,
            codes::INVALID_SCHEDULE
        );
        let fixed = client
            .update_routine(
                &UpdateRoutineRequest {
                    routine_id: id.to_owned(),
                    trigger: Some(hourly()),
                    ..Default::default()
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
            .routine
            .unwrap();
        assert!(!fixed.has_disabled_reason && !fixed.enabled);
        assert!(
            client
                .toggle_routine(&toggle, RpcCallOptions::default())
                .await
                .unwrap()
                .routine
                .unwrap()
                .has_next_run_at
        );
    }
}

#[test]
fn copy_upgrade_removes_placeholder_outputs_and_rejects_hit_schema_drift() {
    let store = TestStore::new();
    let plan = sigo_routines::schema_plan();
    let previous = SchemaPlan {
        namespace: plan.namespace,
        migrations: &plan.migrations[..4],
    };
    drop(store.sqlite(&previous).unwrap());
    store.insert_condition("rtn_old", &repository_source());
    let mut conn = store.conn();
    conn.execute_batch("INSERT INTO routine_outputs (id, routine_id, bot_id, trigger_kind, trigger_summary, output_text, created_at)
        VALUES ('old','rtn_old','bot_test1','condition','test','Routine X ran: test', 1);").unwrap();
    let path = store.dir.join("bots.sqlite");
    sigo_store::rehearse_and_apply(&path, &mut conn, &plan).unwrap();
    assert!(conn.prepare("SELECT * FROM routine_outputs").is_err());
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM routine_hits", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row("SELECT id FROM routine_routines", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "rtn_old"
    );
    conn.execute("UPDATE schema_migrations SET checksum = 'changed' WHERE namespace = 'routines' AND version = 5",[]).unwrap();
    assert!(sigo_store::rehearse_and_apply(&path, &mut conn, &plan).is_err());
}

#[tokio::test]
async fn the_hit_upgrade_keeps_tainted_reports_private_to_their_bot() {
    let store = TestStore::new();
    let plan = sigo_routines::schema_plan();
    drop(
        store
            .sqlite(&SchemaPlan {
                namespace: plan.namespace,
                migrations: &plan.migrations[..5],
            })
            .unwrap(),
    );
    store.insert_condition("rtn_digest", &repository_source());
    store
        .conn()
        .execute_batch(
            "INSERT INTO routine_hits (
        id, operation_id, routine_id, bot_id, turn_id, conversation_id, name, instructions,
        trigger_kind, trigger_summary, trigger_input, manual, scheduled_for, created_at,
        tainted, status, report, finished_at)
        VALUES ('hit_digest','op_digest','rtn_digest','bot_test1','turn_digest','conv_digest',
          'Morning','Review','condition','test','{}',0,1,1,1,'reported','Two changes.\r\nBody',2);",
        )
        .unwrap();
    let service = store.open().await;
    let bot = "bot_test1".parse().unwrap();
    let detail = rpc_client(&service)
        .get_routine(
            &GetRoutineRequest {
                routine_id: "rtn_digest".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(detail.hits[0].tainted);
    assert_eq!(
        detail.hits[0].state,
        Some(sigo_protocol::routines::v1::routine_hit::State::Reported(
            "Two changes.".into()
        ))
    );
    // No Bot transcript is attached to this isolated Routines fixture.
    assert!(
        service
            .recent_reports(&bot, Some("Morning".into()))
            .await
            .is_err()
    );
    assert!(
        service
            .recent_reports(&"bot_other".parse().unwrap(), None)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        service
            .recent_reports(&bot, Some("Evening".into()))
            .await
            .unwrap()
            .is_empty()
    );
}

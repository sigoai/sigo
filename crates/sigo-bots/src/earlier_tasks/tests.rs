use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AnswerTaskFailureRequest, DeliveryPreview, ListLocalTasksRequest,
    LocalTask, LocalTaskState, TaskAttemptFailure, TaskAttemptOrigin, TaskAttemptState,
};
use sigo_store::{SchemaPlan, SqliteStore, StoreConfig, StoreError};
use sigo_types::BoxFuture;
use sigo_types::time::SystemClock;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use super::soul_without_time_limit;
use crate::attempt_machine::{AttemptEffect, AttemptId, SupervisorWake};
use crate::attempts::{AttemptExecutor, EffectOutcome, PendingEffect};
use crate::bots_service::BotsServiceState;
use crate::config::{ActivityLease, ActivityPort, Config, SavedCoreSelectionPort};
use crate::evidence::Changes;
use crate::foreman::Records;
use crate::live_preview::LivePreview;
use crate::local_tasks::LocalTaskWork;
use crate::store::{BOTS_MIGRATIONS, BotStore, BotsStore};

const EARLIER_ROWS: &str = include_str!("../../tests/fixtures/earlier_bot_tasks.sql");
/// What the last release before ADR-0103 had.
const LAST_RELEASE: SchemaPlan = SchemaPlan {
    namespace: "bots",
    migrations: BOTS_MIGRATIONS.split_at(5).0,
};
const EARLIER_TABLES: [&str; 4] = [
    "bot_tasks",
    "bot_runs",
    "bot_delegated_answers",
    "bot_delivery_proofs",
];

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-earlier-tasks-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        Self(dir)
    }

    fn database(&self) -> PathBuf {
        self.0.join("bots.sqlite")
    }

    /// A database as the last release left it, with `rows` in it.
    fn earlier(rows: &str) -> Self {
        let folder = Self::new();
        let old = SqliteStore::open(
            folder.database(),
            Some(&LAST_RELEASE),
            StoreConfig::default(),
        )
        .unwrap();
        let rows = rows.to_owned();
        old.write(move |conn| Ok(conn.execute_batch(&rows)?))
            .unwrap();
        old.close();
        folder
    }

    async fn open(&self) -> (BotStore, LocalTaskWork) {
        let store = BotStore::open_path(self.database()).await.unwrap();
        let work = LocalTaskWork::open(store.sqlite(), Arc::new(SystemClock))
            .await
            .unwrap()
            .unwrap();
        (store, work)
    }

    /// Every row of every table, for "nothing changed".
    fn dump(&self) -> BTreeMap<String, Vec<Vec<String>>> {
        let conn = Connection::open(self.database()).unwrap();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        tables
            .into_iter()
            .map(|table| {
                let mut statement = conn.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
                let columns = statement.column_count();
                let rows = statement
                    .query_map([], |row| {
                        (0..columns)
                            .map(|at| row.get_ref(at).map(|value| format!("{value:?}")))
                            .collect()
                    })
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                (table, rows)
            })
            .collect()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn tasks_of(work: &LocalTaskWork, bot: &str) -> BTreeMap<String, LocalTask> {
    let request = ListLocalTasksRequest {
        bot_id: bot.to_owned(),
    };
    let listed = work.list(request).await.unwrap();
    listed
        .tasks
        .into_iter()
        .map(|task| (task.id.clone(), task))
        .collect()
}

fn states(task: &LocalTask) -> Vec<(&str, TaskAttemptState, TaskAttemptOrigin)> {
    let attempts = task.attempts.iter();
    attempts
        .map(|attempt| (attempt.id.as_str(), attempt.state(), attempt.origin()))
        .collect()
}

fn reviews(task: &LocalTask) -> Vec<(u32, &str, &str)> {
    let revisions = task.revisions.iter();
    revisions
        .map(|it| (it.number, it.attempt_id.as_str(), it.review().as_str_name()))
        .collect()
}

fn effects(store: &BotStore) -> Vec<(String, AttemptEffect)> {
    store
        .sqlite()
        .read(|conn| {
            let mut rows =
                conn.prepare("SELECT task_id, effect FROM bot_attempt_effects ORDER BY id")?;
            let rows = rows.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .unwrap()
        .into_iter()
        .map(|(task, effect)| (task, serde_json::from_str(&effect).unwrap()))
        .collect()
}

#[tokio::test]
async fn upgrading_local_tasks_preserves_pending_and_accepted_results() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let before = SchemaPlan {
        namespace: "bots",
        migrations: BOTS_MIGRATIONS.split_at(21).0,
    };
    let tasks = SchemaPlan {
        namespace: "tasks",
        migrations: sigo_tasks::schema_plan().migrations.split_at(1).0,
    };
    for plan in [tasks, before] {
        SqliteStore::open(folder.database(), Some(&plan), StoreConfig::default())
            .unwrap()
            .close();
    }

    let (store, work) = folder.open().await;
    let task = "task_review".parse().unwrap();
    let revisions = store
        .sqlite()
        .read(move |conn| Ok(work.tasks.revisions(conn, &task).unwrap()))
        .unwrap();
    assert_eq!(revisions[1].review, sigo_tasks::ReviewStatus::Open);
    assert_eq!(revisions[1].reviewer, sigo_tasks::Reviewer::ComputerOwner);
    let tasks = tasks_of(&work, "bot_iris").await;
    let pending = &tasks["task_review"];
    let accepted = &tasks["task_done"];
    assert_eq!(
        pending.revisions[1].review().as_str_name(),
        "DELIVERY_REVIEW_STATE_OPEN"
    );
    assert_eq!(pending.revisions[1].number, 2);
    assert_eq!(pending.revisions[1].answer, None);
    assert_eq!(
        accepted.revisions[0].review().as_str_name(),
        "DELIVERY_REVIEW_STATE_ACCEPTED"
    );
    assert_eq!(accepted.accepted_revision, Some(1));
    assert_eq!(accepted.revisions[0].answer.unwrap().answered_at, 390);
    let evidence = pending.attempts[1].evidence.as_ref().unwrap();
    assert_eq!(pending.revisions[1].summary, "Second");
    assert_eq!(evidence.checks[0].item, "It is dark");
    let evidence = accepted.attempts[1].evidence.as_ref().unwrap();
    assert!(
        accepted.revisions[0]
            .summary
            .starts_with("Fixed the button")
    );
    assert_eq!(
        evidence.checks[0].note,
        "Marked as verified before Sigo recorded what shows it. Clicked it"
    );
    store.close().await;
    let (store, work) = folder.open().await;
    assert_eq!(tasks_of(&work, "bot_iris").await, tasks);
    store.close().await;
}

#[tokio::test]
async fn a_finished_task_keeps_its_text_its_work_and_its_result() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, work) = folder.open().await;
    let tasks = tasks_of(&work, "bot_iris").await;
    let done = &tasks["task_done"];

    assert_eq!(done.title, "Fix the login page");
    assert_eq!(done.checklist, ["The button works", "Tests pass", "Docs"]);
    assert!(
        done.description
            .starts_with("Pull request: #7 https://example.test/pr/7\n\n- [ ] The button works\n")
    );
    assert_eq!(done.state(), LocalTaskState::Done);
    assert_eq!(done.accepted_revision, Some(1));
    assert_eq!(
        states(done),
        [
            (
                "run_done1",
                TaskAttemptState::Lost,
                TaskAttemptOrigin::Dispatched
            ),
            (
                "run_done2",
                TaskAttemptState::Delivered,
                TaskAttemptOrigin::Restarted
            ),
        ]
    );
    assert_eq!(
        (done.attempts[1].started_at, done.attempts[1].ended_at),
        (Some(160), Some(200))
    );
    assert_eq!(
        done.revisions[0].summary,
        "Fixed the button\nChanged 4 files (+12 -3)\nPull request: #7 https://example.test/pr/7"
    );
    assert_eq!(done.revisions[0].presented_at, 200);
    assert_eq!(done.revisions[0].answer.unwrap().answered_at, 390);

    // Nothing recorded shows that an item was met, so it is not claimed.
    let evidence = done.attempts[1].evidence.as_ref().unwrap();
    let checks: Vec<_> = evidence
        .checks
        .iter()
        .map(|check| {
            (
                check.item.as_str(),
                check.finding().as_str_name(),
                check.note.as_str(),
            )
        })
        .collect();
    assert_eq!(
        checks,
        [
            (
                "The button works",
                "CHECKLIST_FINDING_NOT_VERIFIED",
                "Marked as verified before Sigo recorded what shows it. Clicked it"
            ),
            ("Tests pass", "CHECKLIST_FINDING_NOT_MET", "One is red"),
            ("Docs", "CHECKLIST_FINDING_NOT_VERIFIED", ""),
        ]
    );
    let Some((Changes::Captured(changes), _)) = work
        .changes_of(
            "task_done".parse().unwrap(),
            AttemptId::from_static("run_done2"),
            String::new(),
        )
        .await
        .unwrap()
    else {
        panic!("not captured");
    };
    assert_eq!(
        (changes.total_files, changes.added, changes.removed),
        (4, 12, 3)
    );
    let files: Vec<_> = changes
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.lines))
        .collect();
    assert_eq!(
        files,
        [
            ("src/login.ts", Some((10, 3))),
            ("new.md", Some((2, 0))),
            ("logo.png", None),
            ("lock.json", None),
        ]
    );

    let quiet = &tasks["task_quiet"];
    assert_eq!(quiet.state(), LocalTaskState::Done);
    assert_eq!(quiet.revisions[0].summary, "Nothing is wrong");
    store.close().await;
}

#[tokio::test]
async fn answers_of_the_bot_stay_with_the_attempt_that_asked() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, work) = folder.open().await;
    let done = &tasks_of(&work, "bot_iris").await["task_done"];
    let answers: Vec<_> = done
        .agent_requests
        .iter()
        .map(|it| {
            (
                it.id.as_str(),
                it.attempt_id.as_str(),
                it.questions[0].text.as_str(),
                it.answer.as_str(),
                it.correction.as_str(),
                it.answered_by_bot,
            )
        })
        .collect();
    assert_eq!(
        answers,
        [
            ("del_1", "run_done1", "Run the tests?", "yes", "", true),
            ("del_3", "run_done2", "Go on?", "yes", "", true),
            (
                "del_2",
                "run_done2",
                "Which port?",
                "3000",
                "Use 4000",
                true
            ),
        ]
    );
    let lost = &tasks_of(&work, "bot_nova").await["task_no_runs"];
    assert_eq!(lost.agent_requests[0].attempt_id, "task_no_runs-earlier");

    // No terminal shows these any more, so there is no ID that an answer could be sent to.
    let task = "task_done".parse().unwrap();
    store
        .sqlite()
        .read(|conn| {
            let records = Records { conn, task: &task }.all().unwrap();
            assert_eq!(records.len(), 3);
            for record in records {
                assert_eq!(record.chat_id, None);
                assert_eq!(record.asked.questions[0].id, None);
                let stored = serde_json::to_value(&record.asked).unwrap();
                assert_eq!(stored["questions"][0]["id"], "");
            }
            Ok(())
        })
        .unwrap();
    store.close().await;
}

#[tokio::test]
async fn work_in_progress_is_lost_and_the_bot_goes_on_from_there() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, work) = folder.open().await;
    let tasks = tasks_of(&work, "bot_iris").await;

    // The Bot starts it again by itself.
    let running = &tasks["task_running"];
    assert_eq!(running.attempts[0].state(), TaskAttemptState::Lost);
    assert_eq!(
        running.attempts[0].failure(),
        TaskAttemptFailure::TerminalGone
    );
    assert_eq!(running.open_decisions, []);
    // This one was started again already, so its owner decides.
    let blocked = &tasks["task_blocked"];
    assert_eq!(blocked.state(), LocalTaskState::NeedsYou);
    assert_eq!(blocked.attempts[1].state(), TaskAttemptState::Lost);
    // The start after the owner's words was the one that the Bot had.
    let told = &tasks["task_told"];
    assert_eq!(told.state(), LocalTaskState::NeedsYou);

    let wake = |id: &str| {
        AttemptEffect::WakeSupervisor(SupervisorWake::AttemptEnded(
            AttemptId::try_from(id).unwrap(),
        ))
    };
    let effects = effects(&store);
    let woken: Vec<_> = effects
        .iter()
        .filter(|(_, effect)| matches!(effect, AttemptEffect::WakeSupervisor(_)))
        .cloned()
        .collect();
    assert_eq!(
        woken,
        [
            ("task_running".to_owned(), wake("run_running")),
            ("task_torn".to_owned(), wake("run_torn2")),
            ("task_blocked".to_owned(), wake("run_blocked2")),
            ("task_told".to_owned(), wake("run_told2")),
        ]
    );

    // The old agent may still run: a new one starts only after that one was stopped.
    let answered = work
        .answer_failure(AnswerTaskFailureRequest {
            task_id: "task_blocked".to_owned(),
            attempt_id: "run_blocked2".to_owned(),
            operation_id: "op".to_owned(),
            restart: true,
            text: String::new(),
        })
        .await
        .unwrap();
    assert_eq!(answered.state(), LocalTaskState::Working);
    let after: Vec<_> = self::effects(&store)
        .into_iter()
        .filter(|(task, _)| task == "task_blocked")
        .map(|(_, effect)| effect)
        .collect();
    assert!(
        matches!(after[2], AttemptEffect::StopTerminal(_)),
        "{after:?}"
    );
    let AttemptEffect::StartTerminal { directory, .. } = &after[3] else {
        panic!("{after:?}");
    };
    assert_eq!(
        serde_json::to_value(directory).unwrap(),
        json!({"new_worktree": {"repository": "/repo"}})
    );
    store.close().await;
}

#[tokio::test]
async fn what_waited_for_the_owner_waits_on_the_task() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, work) = folder.open().await;
    let tasks = tasks_of(&work, "bot_iris").await;

    let review = &tasks["task_review"];
    assert_eq!(review.state(), LocalTaskState::NeedsYou);
    assert_eq!(
        reviews(review),
        [
            (1, "run_review1", "DELIVERY_REVIEW_STATE_CHANGES_REQUESTED"),
            (2, "run_review2", "DELIVERY_REVIEW_STATE_OPEN"),
        ]
    );
    assert_eq!(
        review.attempts[1].origin(),
        TaskAttemptOrigin::ChangesRequested
    );
    assert_eq!(review.attempts[1].feedback, "Darker, please");

    let failed = &tasks["task_failed"];
    assert_eq!(failed.state(), LocalTaskState::NeedsYou);
    assert_eq!(failed.attempts[2].state(), TaskAttemptState::Lost);
    assert_eq!(failed.open_decisions.len(), 1);

    assert_eq!(tasks["task_canceled"].state(), LocalTaskState::Canceled);
    assert_eq!(
        tasks["task_canceled"].attempts[0].state(),
        TaskAttemptState::Canceled
    );
    assert_eq!(tasks["task_planned"].state(), LocalTaskState::NobodyWorking);

    let cards: BTreeMap<String, String> = store
        .sqlite()
        .read(|conn| {
            let mut rows = conn.prepare("SELECT id, status FROM bot_decision_cards")?;
            let rows = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .unwrap();
    for moved in ["card_review2", "card_blocked", "card_failed"] {
        assert_eq!(cards[moved], "superseded", "{moved}");
    }
    for kept in ["card_turn", "card_parked", "card_torn"] {
        assert_eq!(cards[kept], "pending", "{kept}");
    }
    assert_eq!(cards["card_done"], "answered");
    // Two cards of the Bot itself, one Review and three failures.
    let iris = store
        .get_bot(&"bot_iris".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!((iris.needs_you_count, iris.in_progress_count), (6, 0));

    // An answer works like on any other Task.
    let accepted = work
        .accept(AcceptDeliveryRequest {
            task_id: "task_review".to_owned(),
            revision: 2,
            operation_id: "op".to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(accepted.state(), LocalTaskState::Done);
    store.close().await;
}

#[tokio::test]
async fn damaged_rows_are_read_as_far_as_they_go() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, work) = folder.open().await;
    let tasks = tasks_of(&work, "bot_nova").await;

    let torn = &tasks["task_torn"];
    assert_eq!(torn.title, "Two lines");
    assert_eq!(torn.checklist, [""; 0]);
    assert_eq!(
        states(torn),
        [
            (
                "run_torn1",
                TaskAttemptState::Lost,
                TaskAttemptOrigin::Dispatched
            ),
            (
                "run_torn2",
                TaskAttemptState::Lost,
                TaskAttemptOrigin::Restarted
            ),
        ]
    );

    let blank = &tasks["task_blank"];
    assert_eq!(blank.title, "Task #2");
    assert_eq!(blank.checklist, ["plain", "7", "a b"]);
    assert_eq!(blank.state(), LocalTaskState::Done);
    assert_eq!(reviews(blank)[0].1, "task_blank-earlier");

    let proofs = &tasks["task_proofs"];
    assert_eq!(
        reviews(proofs),
        [
            (1, "run_proofs", "DELIVERY_REVIEW_STATE_SUPERSEDED"),
            (2, "proof_second", "DELIVERY_REVIEW_STATE_SUPERSEDED"),
            (3, "proof_alone", "DELIVERY_REVIEW_STATE_ACCEPTED"),
        ]
    );
    let summaries: Vec<_> = proofs
        .revisions
        .iter()
        .map(|it| it.summary.as_str())
        .collect();
    assert_eq!(summaries, ["no json", r#"{"a":1}"#, "Alone"]);

    let no_runs = &tasks["task_no_runs"];
    assert_eq!(no_runs.state(), LocalTaskState::NeedsYou);
    store.close().await;
}

#[tokio::test]
async fn every_earlier_row_is_kept_whole() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let before = folder.dump();
    let (store, _) = folder.open().await;
    let (records, left): (BTreeMap<String, u32>, Option<String>) = store
        .sqlite()
        .read(|conn| {
            let mut rows =
                conn.prepare("SELECT kind, COUNT(*) FROM bot_earlier_records GROUP BY kind")?;
            let rows = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            let left = conn
                .query_row(
                    "SELECT name FROM sqlite_master WHERE name IN
                        ('bot_tasks', 'bot_runs', 'bot_delegated_answers', 'bot_delivery_proofs')",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            Ok((rows.collect::<Result<_, _>>()?, left))
        })
        .unwrap();
    assert_eq!(left, None);
    for (kind, table) in ["task", "run", "answer", "proof"]
        .iter()
        .zip(EARLIER_TABLES)
    {
        assert_eq!(records[*kind] as usize, before[table].len(), "{kind}");
    }
    let record = |kind: &'static str, id: &'static str| -> Value {
        let text: String = store
            .sqlite()
            .read(move |conn| {
                Ok(conn.query_row(
                    "SELECT record FROM bot_earlier_records WHERE kind = ?1 AND id = ?2",
                    [kind, id],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        serde_json::from_str(&text).unwrap()
    };
    assert_eq!(record("run", "run_done1")["branch"], "main");
    assert_eq!(
        record("run", "run_done1")["exit_summary"],
        "Task process exited with code 2"
    );
    assert_eq!(record("answer", "del_1")["policy_reason"], "Routine");
    assert_eq!(
        record("proof", "proof_review2")["media_json"],
        r#"[{"id":"m1","kind":"screenshot","label":"Dark"}]"#
    );
    // A list that could not be moved is here with everything in it.
    assert_eq!(
        record("proof", "proof_first")["files_json"],
        r#"[{"path":"a"},{"path":"a"}]"#
    );

    let patch: String = store
        .sqlite()
        .read(|conn| {
            Ok(conn.query_row(
                "SELECT patch FROM task_delivery_patches
                 WHERE attempt_id = 'run_done2' AND path = 'src/login.ts'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(patch, "@@ -1 +1 @@\n-a\n+b\n");
    store.close().await;
}

#[tokio::test]
async fn both_earlier_levels_let_the_bot_answer() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, _) = folder.open().await;
    let level = async |bot: &str| {
        store
            .get_bot(&bot.parse().unwrap())
            .await
            .unwrap()
            .unwrap()
            .autonomy_level
    };
    assert_eq!(level("bot_iris").await, "answer_for_me");
    assert_eq!(level("bot_nova").await, "answer_for_me");
    assert_eq!(level("bot_vega").await, "ask_everything");
    let stored: Vec<(String, String)> = store
        .sqlite()
        .read(|conn| {
            let mut rows =
                conn.prepare("SELECT autonomy_level, guardrails_json FROM bot_bots ORDER BY id")?;
            let rows = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
        .unwrap();
    assert_eq!(stored[0].0, "answer_for_me");
    let rules: Value = serde_json::from_str(&stored[0].1).unwrap();
    let ids: Vec<_> = rules
        .as_array()
        .unwrap()
        .iter()
        .map(|it| &it["id"])
        .collect();
    assert_eq!(ids, ["merge_main", "mine"]);
    assert_eq!(rules[1]["enabled"], false);
    // A text that is no list stays as it is.
    assert_eq!(stored[1].1, "not json");
    store.close().await;
}

#[tokio::test]
async fn opening_again_changes_nothing() {
    let folder = Folder::earlier(EARLIER_ROWS);
    folder.open().await.0.close().await;
    let once = folder.dump();
    folder.open().await.0.close().await;
    assert_eq!(folder.dump(), once);
}

#[tokio::test]
async fn a_failure_in_the_middle_changes_nothing() {
    // The ID is taken, so the Tasks cannot be written after half of the work is done.
    let taken = "INSERT INTO bot_bots SELECT 'bot_x', environment_id, name, preset, avatar_seed,
            avatar_tone, responsibility, runtime, agent_driver, status, created_at, updated_at,
            last_activity_at, last_message_preview, last_message_seq, read_seq, needs_you_count,
            in_progress_count, paused_at, soul_updated_at, soul_updated_by, memory_updated_at,
            memory_updated_by, memory_note_count, autonomy_level, guardrails_json, next_task_number
        FROM bot_bots WHERE id = 'bot_vega';";
    let folder = Folder::earlier(&format!("{EARLIER_ROWS}{taken}"));
    let tasks = SqliteStore::open(
        folder.database(),
        Some(&sigo_tasks::schema_plan()),
        StoreConfig::default(),
    )
    .unwrap();
    tasks
        .write(|conn| {
            conn.execute(
                "INSERT INTO task_tasks (id, requirements_version, outcome, created_at, updated_at)
                 VALUES ('task_review', 1, 'open', 1, 1)",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    tasks.close();
    let before = folder.dump();

    let refused = BotStore::open_path(folder.database());
    assert!(matches!(
        refused.await.err(),
        Some(StoreError::MigrationRehearsalFailed { .. })
    ));
    assert_eq!(folder.dump(), before);
    assert_eq!(before["bot_tasks"].len(), 13);
}

#[tokio::test]
async fn nothing_moves_while_the_tables_of_the_tasks_have_drifted() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let tasks = SqliteStore::open(
        folder.database(),
        Some(&sigo_tasks::schema_plan()),
        StoreConfig::default(),
    )
    .unwrap();
    tasks
        .write(|conn| {
            conn.execute(
                "UPDATE schema_migrations SET checksum = 'other' WHERE namespace = 'tasks'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    tasks.close();
    let before = folder.dump();
    let refused = BotStore::open_path(folder.database());
    assert!(matches!(
        refused.await.err(),
        Some(StoreError::MigrationDrift(_))
    ));
    assert_eq!(folder.dump(), before);

    // The updater tries the same on a copy: it must see the drift, and neither fail nor move them.
    let drift = crate::store::rehearse_bots(&folder.database())
        .unwrap()
        .unwrap();
    assert_eq!(drift.namespace, "tasks");
    assert_eq!(folder.dump(), before);
}

/// Drift of the Tasks matters only until migration 11 has moved them.
#[tokio::test]
async fn later_migrations_run_although_the_tables_of_the_tasks_have_drifted() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let moved = SchemaPlan {
        namespace: "bots",
        migrations: BOTS_MIGRATIONS.split_at(11).0,
    };
    for plan in [sigo_tasks::schema_plan(), moved] {
        SqliteStore::open(folder.database(), Some(&plan), StoreConfig::default())
            .unwrap()
            .close();
    }
    let conn = Connection::open(folder.database()).unwrap();
    let applied = || -> u32 {
        let sql = "SELECT COUNT(*) FROM schema_migrations WHERE namespace = 'bots'";
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    };
    conn.execute_batch("UPDATE schema_migrations SET checksum = 'other' WHERE namespace = 'tasks'")
        .unwrap();
    assert_eq!(applied(), 11);

    let drift = crate::store::rehearse_bots(&folder.database()).unwrap();
    assert_eq!(drift, None);
    assert_eq!(applied(), BOTS_MIGRATIONS.last().unwrap().version);
    BotStore::open_path(folder.database()).await.unwrap();
}

#[tokio::test]
async fn a_bot_takes_what_is_left_of_its_earlier_tasks_with_it() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let (store, _) = folder.open().await;
    store
        .delete_bot(&"bot_iris".parse().unwrap())
        .await
        .unwrap();
    let left: i64 = store
        .sqlite()
        .read(|conn| {
            Ok(conn.query_row(
                "SELECT (SELECT COUNT(*) FROM bot_earlier_records WHERE bot_id = 'bot_iris')
                    + (SELECT COUNT(*) FROM task_delivery_patches)
                    + (SELECT COUNT(*) FROM task_delivery_previews)",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(left, 0);
    store.close().await;
}

#[test]
fn the_time_limit_leaves_soul_md_only_where_the_text_is_still_that_of_sigo() {
    let written = "# Iris\n\n\n## Responsibility\n\nShip fixes\n\n\n## Default Guardrails\n\n\
        - Merging to main requires explicit human approval.\n\
        - Pause on login, 2FA, or credential prompts.\n\
        - Limit each single coding session to at most 2 hours.\n";
    let without = "# Iris\n\n\n## Responsibility\n\nShip fixes\n\n\n## Default Guardrails\n\n\
        - Merging to main requires explicit human approval.\n\
        - Pause on login, 2FA, or credential prompts.\n";
    assert_eq!(soul_without_time_limit(written).as_deref(), Some(without));
    let imported = "\n\n## Imported AGENTS.md\n\nUse pnpm\n";
    assert_eq!(
        soul_without_time_limit(&format!("{written}{imported}")),
        Some(format!("{without}{imported}"))
    );
    assert_eq!(soul_without_time_limit(without), None);
    for owner in [
        written.replace("at most 2 hours", "at most 3 hours"),
        written.replace("- Pause on login", "- Never pause on login"),
        format!("{written}- And write to me then.\n"),
        format!("I say: {}", &written[written.find("## Default").unwrap()..]),
        "- Limit each single coding session to at most 2 hours.\n".to_owned(),
    ] {
        assert_eq!(soul_without_time_limit(&owner), None, "{owner}");
    }
}

/// Carries out nothing: a unit test must not reach the core of whoever runs it.
struct NoTerminals;

impl AttemptExecutor for NoTerminals {
    fn carry_out<'a>(
        &'a self,
        _effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        Box::pin(std::future::ready(EffectOutcome::NotYet))
    }
}

struct NoActivity;

impl ActivityPort for NoActivity {
    fn acquire_lease(&self) -> ActivityLease {
        Box::new(())
    }
}

struct NoSavedCore;

impl SavedCoreSelectionPort for NoSavedCore {
    fn saved_core_socket(
        &self,
    ) -> BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>> {
        Box::pin(std::future::ready(Ok(None)))
    }
}

async fn serve(folder: &Folder) -> BotsServiceState {
    let config = Config::new(
        &folder.0,
        "env".parse().unwrap(),
        None,
        BotsStore::open_in_state_dir(&folder.0).await.unwrap(),
        Arc::new(NoActivity),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(NoSavedCore),
    )
    .with_attempt_executor(Arc::new(NoTerminals));
    BotsServiceState::open(config).await.unwrap()
}

#[tokio::test]
async fn an_earlier_preview_opens_from_the_result_it_came_with() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let bots = serve(&folder).await;
    let shown = tasks_of(bots.local_tasks().unwrap(), "bot_iris").await;
    let previews: Vec<_> = shown["task_review"]
        .attempts
        .iter()
        .map(|attempt| attempt.evidence.as_ref().and_then(|it| it.preview.clone()))
        .collect();
    let app = DeliveryPreview {
        title: "App".to_owned(),
        asleep: false,
    };
    assert_eq!(previews, [None, Some(app)]);

    let bot = "bot_iris".parse().unwrap();
    let open = async |attempt: &str| {
        let attempt = AttemptId::try_from(attempt).unwrap();
        bots.prepare_live_preview(&bot, &attempt, false)
            .await
            .unwrap()
    };
    let opened = open("run_review2").await;
    let LivePreview::Ready { target_url, .. } = opened else {
        panic!("{opened:?}");
    };
    assert_eq!(target_url, "http://127.0.0.1:3000/");
    // It never had an address to open.
    assert!(matches!(open("run_review1").await, LivePreview::NotFound));
    assert!(matches!(open("run_done1").await, LivePreview::NotFound));
    bots.close().await;
}

#[tokio::test]
async fn the_start_drops_the_time_limit_that_sigo_wrote_into_soul_md() {
    let folder = Folder::earlier(EARLIER_ROWS);
    let soul = |bot: &str| folder.0.join("bots").join(bot).join("SOUL.md");
    let written = "# Iris\n\n## Default Guardrails\n\n\
        - Merging to main requires explicit human approval.\n\
        - Pause on login, 2FA, or credential prompts.\n\
        - Limit each single coding session to at most 2 hours.\n";
    let own = "Limit each single coding session to at most 2 hours.\n";
    for (bot, text) in [("bot_iris", written), ("bot_nova", own)] {
        for private in [folder.0.join("bots"), folder.0.join("bots").join(bot)] {
            sigo_store::ensure_private_dir(&private).unwrap();
        }
        fs::write(soul(bot), text).unwrap();
    }

    serve(&folder).await.close().await;

    let kept = fs::read_to_string(soul("bot_iris")).unwrap();
    assert!(kept.ends_with("credential prompts.\n"), "{kept}");
    assert_eq!(fs::read_to_string(soul("bot_nova")).unwrap(), own);
}

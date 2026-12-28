//! The Bots store opens historical Local Tasks through the current Attempts API.

use sigo_bots::{AttemptEnd as End, AttemptStatus as Status, Attempts, EvidenceId};
use sigo_store::SqliteStore;
use sigo_tasks::{LocalAssignee, LocalTasks, NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::id::{BotId, TaskId};
use sigo_types::time::SystemClock;
use std::sync::Arc;
use uuid::Uuid;

fn task(id: &str) -> TaskId {
    id.parse().unwrap()
}
fn bot() -> BotId {
    "bot_a".parse().unwrap()
}

#[tokio::test]
async fn assigning_a_task_to_a_bot_from_elsewhere_rolls_back_creation() {
    let dir = std::env::temp_dir().join(format!("sigo-rollback-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let store = sigo_bots::BotStore::open_in_state_dir(&dir).await.unwrap();
    let tasks = LocalTasks::open(store.sqlite()).await.unwrap();
    let attempts = Attempts::new(
        store.sqlite().clone(),
        Arc::new(tasks),
        Arc::new(SystemClock),
    );
    let new = NewLocalTask {
        id: task("t3"),
        title: TaskTitle::try_from("Fix the login page").unwrap(),
        description: TaskDescription::try_from("").unwrap(),
        created_by: TaskAuthor::Person,
    };
    let missing = "bot_elsewhere".parse().unwrap();
    let result = attempts
        .register(&task("t3"), move |conn, now| {
            tasks.create(conn, &new, now)?;
            Ok(LocalTasks::assign_to_bot(conn, &new.id, &missing)?)
        })
        .await;
    assert!(result.is_err());
    let missing = store
        .sqlite()
        .read(move |conn| {
            Ok(matches!(
                tasks.read(conn, &task("t3")),
                Err(sigo_tasks::LocalTaskError::NotFound)
            ))
        })
        .unwrap();
    assert!(missing);
    store.close().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn upgrading_keeps_the_working_bot_and_assigns_tasks_without_work() {
    let dir = std::env::temp_dir().join(format!("sigo-upgrade-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&dir).unwrap();
    let path = dir.join("bots.sqlite");
    let old = SqliteStore::open(path.clone(), None, sigo_store::StoreConfig::default()).unwrap();
    let mut tasks = sigo_tasks::schema_plan();
    tasks.migrations = &tasks.migrations[..2];
    let mut bots = sigo_bots::schema_plan();
    bots.migrations = &bots.migrations[..22];
    old.write(move |conn| {
        sigo_store::rehearse_and_apply(&path, conn, &tasks)?;
        sigo_store::rehearse_and_apply(&path, conn, &bots)?;
        conn.execute_batch(r#"
            INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                updated_at, last_activity_at, soul_updated_at, soul_updated_by,
                memory_updated_at, memory_updated_by)
            VALUES ('bot_a', 'env', 'Ada', 'custom', 1, 1, '', 'local', 'pi', 'active',
                1, 1, 1, 1, 'user', 1, 'user'),
                ('bot_b', 'env', 'Bea', 'custom', 1, 1, '', 'local', 'pi', 'active',
                1, 1, 1, 1, 'user', 1, 'user');
            INSERT INTO task_tasks (id, created_by_bot, requirements_version, outcome, created_at, updated_at)
            VALUES ('active', 'bot_b', 1, 'open', 1, 1),
                   ('idle', 'bot_b', 1, 'open', 1, 1),
                   ('orphan', 'bot_gone', 1, 'open', 1, 1),
                   ('lent', 'bot_a', 1, 'open', 1, 1),
                   ('review', 'bot_a', 1, 'open', 1, 1);
            UPDATE task_tasks SET presented_revision = 1 WHERE id = 'review';
            INSERT INTO task_requirements (task_id, version, title, description, created_at)
            SELECT id, 1, 'Fix login', '', 1 FROM task_tasks;
            INSERT INTO bot_task_work (task_id, bot_id, created_at, updated_at)
            VALUES ('active', 'bot_a', 1, 1), ('lent', 'bot_a', 1, 1), ('review', 'bot_a', 1, 1);
            INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                requirements_version, status, created_at, started_at, placed)
            VALUES ('a1', 'active', 0, '{"bot":"a1"}', '"dispatched"', 1, 'running', 1, 2, 1);
            INSERT INTO bot_task_terminals (task_id, terminal, hold)
            VALUES ('active', '{"bot":"a1"}', 'held'),
                   ('lent', '{"lent":{"coreId":"core","terminalId":"term"}}', 'held'),
                   ('review', '{"bot":"a2"}', 'held');
            INSERT INTO bot_attempts (id, task_id, position, terminal, origin, requirements_version,
                status, created_at, started_at, placed, ended_at, ending)
            VALUES ('a2', 'review', 0, '{"bot":"a2"}', '"dispatched"', 1, 'ended', 1, 2, 1, 3,
                    '{"delivered":"evidence"}'),
                   ('a3', 'lent', 0, '{"lent":{"coreId":"core","terminalId":"term"}}', '"lent"',
                    1, 'running', 1, 2, 1, NULL, NULL);
            INSERT INTO bot_terminal_loans (task_id, terminal, title, directory, lent_on, lent_at,
                drafted, agent, given_version, given_at, conversation_id)
            VALUES ('lent', '{"lent":{"coreId":"core","terminalId":"term"}}', 'Agent', '/repo',
                    'phone', 1, 1, 'busy', 1, 2, 'conversation-1');
            INSERT INTO task_delivery_evidence (id, task_id, attempt_id, summary, captured_at, changes, commands, checks)
            VALUES ('evidence', 'review', 'a2', 'Fixed', 3, '{"not_captured":{"why":"No repository"}}',
                    '{"not_read":{"why":"No conversation"}}', '[]');
            INSERT INTO task_delivery_revisions (task_id, number, attempt_id, review, presented_at)
            VALUES ('review', 1, 'a2', '"open"', 3);
        "#)?;
        Ok(())
    }).unwrap();
    old.close();

    let store = sigo_bots::BotStore::open_in_state_dir(&dir).await.unwrap();
    let tasks = LocalTasks::open(store.sqlite()).await.unwrap();
    let attempts = Attempts::new(
        store.sqlite().clone(),
        Arc::new(tasks),
        Arc::new(SystemClock),
    );
    let review = attempts.read(&task("review")).await.unwrap().0;
    assert_eq!(
        review.attempts[0].status,
        Status::Ended(End::Delivered(EvidenceId::from_static("evidence")))
    );
    assert_eq!(review.revisions[0].review, sigo_bots::ReviewStatus::Open);
    let lent = attempts.read(&task("lent")).await.unwrap().0;
    assert_eq!(lent.attempts[0].status, Status::Running);
    let running = attempts
        .running()
        .await
        .unwrap()
        .into_iter()
        .find(|it| it.task == task("lent"))
        .unwrap();
    assert_eq!(running.conversation.unwrap().as_str(), "conversation-1");
    let loan = attempts
        .snapshot(|_, conn| Attempts::loan_for(conn, &task("lent")))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(loan.title, "Agent");
    assert_eq!(loan.directory, std::path::Path::new("/repo"));
    assert_eq!(loan.given, Some((sigo_tasks::RequirementsVersion(1), 2)));
    assert!(loan.drafted);
    assert_eq!(loan.lent_on, "phone");
    assert!(matches!(
        lent.attempts[0].terminal,
        sigo_bots::AttemptTerminal::Lent(_)
    ));
    for (id, assignee) in [
        ("active", LocalAssignee::Bot(bot())),
        ("idle", LocalAssignee::Bot("bot_b".parse().unwrap())),
        ("orphan", LocalAssignee::Person),
    ] {
        let actual = store
            .sqlite()
            .read(move |conn| Ok(tasks.read(conn, &task(id)).unwrap()))
            .unwrap();
        assert_eq!(actual.assignee, assignee);
    }
    assert_eq!(
        attempts.read(&task("active")).await.unwrap().0.attempts[0].status,
        Status::Running
    );
    attempts
        .apply(
            &task("active"),
            sigo_bots::EventId::new("report"),
            sigo_bots::AttemptInput::System(sigo_bots::SystemEvent::ReportedDone {
                attempt: "a1".parse().unwrap(),
                evidence: EvidenceId::from_static("evidence"),
            }),
        )
        .await
        .unwrap();
    let executor = Executor::default();
    attempts
        .carry_out(&task("active"), &executor)
        .await
        .unwrap();
    {
        let effects = executor.seen.lock().unwrap();
        assert!(
            effects
                .iter()
                .any(|effect| matches!(effect.effect, sigo_bots::AttemptEffect::WakeSupervisor(_)))
        );
        assert!(
            effects
                .iter()
                .all(|effect| effect.assignee == LocalAssignee::Bot(bot()))
        );
    }
    store.delete_bot(&"bot_b".parse().unwrap()).await.unwrap();
    assert_eq!(
        attempts
            .read(&task("active"))
            .await
            .unwrap()
            .0
            .attempts
            .len(),
        1
    );
    assert!(
        store
            .sqlite()
            .read(move |conn| Ok(matches!(
                tasks.read(conn, &task("idle")),
                Err(sigo_tasks::LocalTaskError::NotFound)
            )))
            .unwrap()
    );
    store.close().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[derive(Default)]
struct Executor {
    seen: std::sync::Mutex<Vec<sigo_bots::PendingEffect>>,
}

impl sigo_bots::AttemptExecutor for Executor {
    fn carry_out<'a>(
        &'a self,
        effect: &'a sigo_bots::PendingEffect,
    ) -> sigo_types::BoxFuture<'a, sigo_bots::EffectOutcome> {
        self.seen.lock().unwrap().push(effect.clone());
        Box::pin(async { sigo_bots::EffectOutcome::Done })
    }
}

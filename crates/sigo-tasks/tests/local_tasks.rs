//! The Local Tasks kept in `bots.sqlite`, through the public interface.

use std::path::PathBuf;

use rusqlite::Transaction;
use sigo_store::{SqliteStore, StoreConfig, StoreError, ensure_private_dir};
use sigo_tasks::{
    Kept, LocalAssignee, LocalTaskError, LocalTasks, NewLocalTask, RequirementsVersion,
    ReviewStatus, Reviewer, RevisionNumber, TaskAuthor, TaskDescription, TaskOutcome,
    TaskTextError, TaskTitle,
};
use sigo_types::id::TaskId;
use uuid::Uuid;

struct Bench {
    dir: PathBuf,
    store: SqliteStore,
    tasks: LocalTasks,
}

impl Bench {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-tasks-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let store =
            SqliteStore::open(dir.join("bots.sqlite"), None, StoreConfig::default()).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let tasks = runtime.block_on(LocalTasks::open(&store)).unwrap();
        Self { dir, store, tasks }
    }

    fn run<T: Send + 'static>(
        &self,
        act: impl FnOnce(&LocalTasks, &Transaction<'_>) -> Result<T, LocalTaskError> + Send + 'static,
    ) -> Result<T, LocalTaskError> {
        let tasks = self.tasks;
        self.store
            .write(move |conn| {
                let tx = conn.transaction()?;
                let result = act(&tasks, &tx);
                if result.is_ok() {
                    tx.commit()?;
                }
                Ok(result)
            })
            .unwrap()
    }

    fn with_task(title: &str, description: &str) -> (Self, TaskId) {
        let bench = Self::new();
        let id = id("task_1");
        let new = NewLocalTask {
            id: id.clone(),
            title: TaskTitle::try_from(title).unwrap(),
            description: TaskDescription::try_from(description).unwrap(),
            created_by: TaskAuthor::Bot("bot_ada".parse().unwrap()),
        };
        bench
            .run(move |tasks, conn| tasks.create(conn, &new, 10))
            .unwrap();
        (bench, id)
    }

    fn outcome(&self, id: &TaskId) -> TaskOutcome {
        let id = id.clone();
        self.run(move |tasks, conn| tasks.read(conn, &id))
            .unwrap()
            .outcome
    }
}

impl Drop for Bench {
    fn drop(&mut self) {
        self.store.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn id(raw: &str) -> TaskId {
    raw.parse().unwrap()
}

#[test]
fn a_created_task_reads_back_open_and_without_a_number() {
    let (bench, id) = Bench::with_task("Fix the login bug", "It fails.\n\n- [ ] Login works");

    let task = bench.run(move |tasks, conn| tasks.read(conn, &id)).unwrap();

    assert_eq!(task.kept, Kept::OnComputer);
    assert_eq!(task.outcome, TaskOutcome::Open);
    assert_eq!(
        task.assignee,
        LocalAssignee::Bot("bot_ada".parse().unwrap())
    );
    assert_eq!(task.created_by, TaskAuthor::Bot("bot_ada".parse().unwrap()));
    assert_eq!(task.requirements.version, RequirementsVersion(1));
    assert_eq!(task.requirements.title.as_str(), "Fix the login bug");
    assert_eq!(task.requirements.description.checklist(), ["Login works"]);
}

#[test]
fn an_edit_makes_a_new_version_and_keeps_the_one_an_attempt_was_given() {
    let (bench, id) = Bench::with_task("Fix", "- [ ] One");
    let edited = id.clone();
    let now = bench
        .run(move |tasks, conn| {
            tasks.edit(
                conn,
                &edited,
                RequirementsVersion(1),
                &TaskTitle::try_from("Fix it")?,
                &TaskDescription::try_from("- [ ] One\n- [ ] Two")?,
                20,
            )
        })
        .unwrap();
    assert_eq!(now.version, RequirementsVersion(2));

    let old = bench
        .run(move |tasks, conn| tasks.requirements(conn, &id, RequirementsVersion(1)))
        .unwrap();
    assert_eq!(old.title.as_str(), "Fix");
    assert_eq!(old.description.checklist(), ["One"]);
}

#[test]
fn an_edit_that_changes_nothing_makes_no_version() {
    let (bench, id) = Bench::with_task("Fix", "Text");
    let same = bench
        .run(move |tasks, conn| {
            let title = TaskTitle::try_from("Fix")?;
            let text = TaskDescription::try_from("Text")?;
            tasks.edit(conn, &id, RequirementsVersion(1), &title, &text, 20)
        })
        .unwrap();
    assert_eq!(same.version, RequirementsVersion(1));
}

#[test]
fn an_edit_of_an_older_version_is_refused() {
    let (bench, id) = Bench::with_task("Fix", "");
    let edit = |title: &'static str| {
        let id = id.clone();
        bench.run(move |tasks, conn| {
            let title = TaskTitle::try_from(title)?;
            let text = TaskDescription::default();
            tasks.edit(conn, &id, RequirementsVersion(1), &title, &text, 20)
        })
    };
    edit("First").unwrap();
    // The answer to the first try got lost, so the client sends it again.
    assert_eq!(edit("First").unwrap().version, RequirementsVersion(2));
    assert!(matches!(
        edit("Second"),
        Err(LocalTaskError::StaleRequirements {
            current: RequirementsVersion(2)
        })
    ));
}

#[test]
fn only_the_latest_presented_revision_can_be_accepted() {
    let (bench, id) = Bench::with_task("Fix", "");
    let settle = |revision: u32| {
        let id = id.clone();
        bench.run(move |tasks, conn| {
            tasks.settle(
                conn,
                &id,
                TaskOutcome::Accepted(RevisionNumber(revision)),
                30,
            )
        })
    };
    assert!(matches!(
        settle(1),
        Err(LocalTaskError::StaleRevision { .. })
    ));
    for (number, attempt) in [(1, "a1"), (2, "a2")] {
        let id = id.clone();
        let revision = bench
            .run(move |tasks, conn| tasks.present(conn, &id, &attempt.parse().unwrap(), 20))
            .unwrap();
        assert_eq!(revision.number, RevisionNumber(number));
        assert_eq!(revision.reviewer, Reviewer::ComputerOwner);
    }
    let task = id.clone();
    let revisions = bench
        .run(move |tasks, conn| tasks.revisions(conn, &task))
        .unwrap();
    assert_eq!(
        revisions[0].review,
        ReviewStatus::Superseded {
            by: RevisionNumber(2)
        }
    );
    assert_eq!(revisions[1].review, ReviewStatus::Open);
    assert!(matches!(
        settle(1),
        Err(LocalTaskError::StaleRevision { .. })
    ));
    assert_eq!(bench.outcome(&id), TaskOutcome::Open);

    settle(2).unwrap();
    let task = id.clone();
    assert!(matches!(
        bench.run(move |tasks, conn| tasks.present(conn, &task, &"a3".parse().unwrap(), 40)),
        Err(LocalTaskError::Closed)
    ));
    assert_eq!(bench.outcome(&id), TaskOutcome::Accepted(RevisionNumber(2)));
}

#[test]
fn only_the_open_review_can_receive_a_request_for_changes() {
    let (bench, id) = Bench::with_task("Fix", "");
    for attempt in ["a1", "a2"] {
        let id = id.clone();
        bench
            .run(move |tasks, conn| tasks.present(conn, &id, &attempt.parse().unwrap(), 20))
            .unwrap();
    }
    let request = |number| {
        let id = id.clone();
        bench.run(move |tasks, conn| tasks.request_changes(conn, &id, RevisionNumber(number), 30))
    };
    assert!(matches!(
        request(1),
        Err(LocalTaskError::StaleRevision { .. })
    ));
    request(2).unwrap();
    assert!(matches!(
        request(2),
        Err(LocalTaskError::StaleRevision { .. })
    ));
    assert_eq!(bench.outcome(&id), TaskOutcome::Open);
    let revisions = bench
        .run(move |tasks, conn| tasks.revisions(conn, &id))
        .unwrap();
    assert_eq!(revisions[1].review, ReviewStatus::ChangesRequested);
}

#[test]
fn a_closed_task_takes_no_edit_revision_or_second_outcome() {
    let (bench, id) = Bench::with_task("Fix", "");
    let (edit, present, accept) = (id.clone(), id.clone(), id.clone());
    let cancel = id.clone();
    bench
        .run(move |tasks, conn| tasks.settle(conn, &cancel, TaskOutcome::Canceled, 20))
        .unwrap();

    let refused = [
        bench.run(move |tasks, conn| {
            let title = TaskTitle::try_from("New")?;
            let text = TaskDescription::default();
            tasks
                .edit(conn, &edit, RequirementsVersion(1), &title, &text, 30)
                .map(|_| ())
        }),
        bench.run(move |tasks, conn| {
            tasks
                .present(conn, &present, &"a1".parse().unwrap(), 30)
                .map(drop)
        }),
        bench.run(move |tasks, conn| {
            tasks.settle(conn, &accept, TaskOutcome::Accepted(RevisionNumber(1)), 30)
        }),
    ];
    for result in refused {
        assert!(matches!(result, Err(LocalTaskError::Closed)));
    }
    assert_eq!(bench.outcome(&id), TaskOutcome::Canceled);
}

#[test]
fn an_unreadable_row_is_an_error_and_never_a_default() {
    let (bench, id) = Bench::with_task("Fix", "");
    bench
        .store
        .write(|conn| {
            conn.execute_batch(
                "PRAGMA ignore_check_constraints = ON;
                 UPDATE task_tasks SET outcome = 'finished';
                 PRAGMA ignore_check_constraints = OFF;",
            )
            .map_err(StoreError::from)
        })
        .unwrap();
    assert!(matches!(
        bench.run(move |tasks, conn| tasks.read(conn, &id)),
        Err(LocalTaskError::Unreadable { .. })
    ));
}

#[test]
fn a_missing_task_is_not_found() {
    let bench = Bench::new();
    assert!(matches!(
        bench.run(|tasks, conn| tasks.read(conn, &id("nope"))),
        Err(LocalTaskError::NotFound)
    ));
}

#[test]
fn a_checklist_is_the_unfenced_tick_boxes_of_the_description() {
    let text = "Intro\n- plain\n- [ ] One\n  * [x] Two\n```\n- [ ] sample\n```\n- [ ]\n+ [ ] Three";
    assert_eq!(
        TaskDescription::try_from(text).unwrap().checklist(),
        ["One", "Two", "Three"]
    );
    let made = TaskDescription::with_checklist("Why", &["A".to_owned(), "B".to_owned()]).unwrap();
    assert_eq!(made.as_str(), "Why\n\n- [ ] A\n- [ ] B");
    assert_eq!(made.checklist(), ["A", "B"]);
    assert_eq!(
        TaskDescription::with_checklist("", &["A\n- [ ] B".to_owned()]),
        Err(TaskTextError::BadChecklistItem)
    );
}

#[test]
fn titles_are_one_line_and_never_blank() {
    assert_eq!(TaskTitle::try_from("  "), Err(TaskTextError::BlankTitle));
    assert_eq!(TaskTitle::try_from("a\nb"), Err(TaskTextError::BadTitle));
    assert_eq!(
        TaskTitle::try_from("x".repeat(201).as_str()),
        Err(TaskTextError::BadTitle)
    );
    assert_eq!(TaskTitle::try_from(" ok ").unwrap().as_str(), "ok");
}

#[test]
fn a_task_created_by_the_computer_owner_is_assigned_to_them() {
    let bench = Bench::new();
    let new = NewLocalTask {
        id: id("task_1"),
        title: TaskTitle::try_from("Fix the login bug").unwrap(),
        description: TaskDescription::try_from("").unwrap(),
        created_by: TaskAuthor::Person,
    };
    let task = bench
        .run(move |tasks, conn| {
            tasks.create(conn, &new, 10)?;
            tasks.read(conn, &new.id)
        })
        .unwrap();
    assert_eq!(task.assignee, LocalAssignee::Person);
}

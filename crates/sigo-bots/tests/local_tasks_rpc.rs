//! What a person reads and decides about Local Tasks through `TasksService`.

mod common;

use std::sync::Arc;

use common::{FakeActivity, clock, open_state, start_rpc};
use sigo_bots::{
    AttemptId, AttemptInput as Input, BotsServiceState, EventId, EvidenceId, LentTerminal,
    OwnerCommand, SupervisorCommand as Bot, SystemEvent as System, WorkDirectory,
};
use sigo_protocol::bots::v1::{
    AcceptDeliveryRequest, AnswerTaskFailureRequest, BotAvatar, BotsServiceClient,
    CancelLocalTaskRequest, CorrectAgentAnswerRequest, CreateBotRequest, DeleteBotRequest,
    DeliveryReviewState as Review, DiscardKeptWorktreeRequest, EditLocalTaskRequest,
    ListLocalTasksRequest, LocalTask, LocalTaskInboxEntry, LocalTaskState as State, LocalTaskWait,
    RequestDeliveryChangesRequest, StreamBotsRequest, TaskAttemptState,
    open_task_decision::Decision,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
use sigo_types::id::{BotId, TaskId, TerminalRef};
use uuid::Uuid;

struct Bench {
    state: Arc<BotsServiceState>,
    client: BotsServiceClient,
    tasks: sigo_protocol::tasks::v1::TasksServiceClient,
    bot: BotId,
    database: std::path::PathBuf,
    _session: sigo_channel::session::MuxSession,
    _revocation: tokio::sync::watch::Sender<bool>,
}

fn task() -> TaskId {
    "t1".parse().unwrap()
}

impl Bench {
    /// A Bot with one Local Task whose first result `r1` waits for the owner.
    async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-local-tasks-{}", Uuid::new_v4()));
        let state = open_state(
            &dir,
            "env",
            None,
            &FakeActivity::new(),
            Some(clock()),
            common::SavedSocket(None),
        )
        .await;
        let (client, task_rpc, session, revocation, _dispatch) = start_rpc(&state);
        let bot = client
            .create_bot(
                &CreateBotRequest {
                    name: "Foreman".to_owned(),
                    preset: "blank".to_owned(),
                    avatar: Some(BotAvatar { seed: 5, tone: 2 }),
                    ..CreateBotRequest::default()
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap()
            .bot
            .unwrap();
        let bot: BotId = bot.id.parse().unwrap();
        let work = state.local_tasks().unwrap().clone();
        let new = NewLocalTask {
            id: task(),
            title: TaskTitle::try_from("Fix the login page").unwrap(),
            description: TaskDescription::try_from("- [ ] Safari works").unwrap(),
            created_by: TaskAuthor::Bot(bot.clone()),
        };
        let tasks = work.tasks;
        work.attempts
            .register(&task(), move |conn, now| Ok(tasks.create(conn, &new, now)?))
            .await
            .unwrap();
        let bench = Self {
            state,
            client,
            tasks: task_rpc,
            bot,
            database: dir.join("bots.sqlite"),
            _session: session,
            _revocation: revocation,
        };
        bench
            .apply(Input::Supervisor(Bot::Dispatch {
                attempt: AttemptId::from_static("a1"),
                directory: WorkDirectory::Named("/repo".into()),
            }))
            .await;
        bench
            .apply(Input::System(System::Started {
                attempt: AttemptId::from_static("a1"),
            }))
            .await;
        bench.deliver("a1").await;
        bench
    }

    async fn apply(&self, input: Input) {
        let event = EventId::new(Uuid::new_v4().to_string());
        let work = self.state.local_tasks().unwrap();
        work.attempts.apply(&task(), event, input).await.unwrap();
    }

    async fn deliver(&self, attempt: &str) {
        // The report writes it together with the event.
        rusqlite::Connection::open(&self.database)
            .unwrap()
            .execute(
                "INSERT INTO task_delivery_evidence (task_id, id, attempt_id, summary, captured_at)
                 VALUES (?2, ?1, ?1, 'Fixed it', 0)",
                [attempt, task().as_str()],
            )
            .unwrap();
        self.apply(Input::System(System::ReportedDone {
            attempt: AttemptId::try_from(attempt).unwrap(),
            evidence: EvidenceId::try_from(attempt).unwrap(),
        }))
        .await;
        self.apply(Input::Supervisor(Bot::Present {
            result: AttemptId::try_from(attempt).unwrap(),
        }))
        .await;
    }

    async fn show(&self) -> LocalTask {
        let request = ListLocalTasksRequest {
            bot_id: self.bot.to_string(),
        };
        let mut tasks = self
            .tasks
            .list_local_tasks(&request, RpcCallOptions::default())
            .await
            .unwrap()
            .tasks;
        assert_eq!(tasks.len(), 1);
        tasks.remove(0)
    }

    async fn accept(&self, revision: u32, operation: &str) -> Result<LocalTask, RpcError> {
        let request = AcceptDeliveryRequest {
            task_id: task().to_string(),
            revision,
            operation_id: operation.to_owned(),
        };
        self.tasks
            .accept_delivery(&request, RpcCallOptions::default())
            .await
            .map(|response| response.task.unwrap())
    }

    async fn request_changes(&self, operation: &str) -> Result<LocalTask, RpcError> {
        let request = RequestDeliveryChangesRequest {
            task_id: task().to_string(),
            revision: 1,
            feedback: "Add a test.".to_owned(),
            operation_id: operation.to_owned(),
        };
        self.tasks
            .request_delivery_changes(&request, RpcCallOptions::default())
            .await
            .map(|response| response.task.unwrap())
    }
}

fn code(error: RpcError) -> String {
    match error {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("expected a status, got {other:?}"),
    }
}

#[tokio::test]
async fn a_waiting_result_reads_as_needs_you_with_its_review() {
    let bench = Bench::new().await;
    let shown = bench.show().await;
    assert_eq!(shown.title, "Fix the login page");
    assert_eq!(shown.checklist, ["Safari works"]);
    assert_eq!(shown.bot_id, bench.bot.as_str());
    assert_eq!(shown.state(), State::NeedsYou);
    assert_eq!(shown.attempts[0].state(), TaskAttemptState::Delivered);
    assert_eq!(shown.attempts[0].requirements_version, 1);
    assert_eq!(shown.revisions[0].review(), Review::Open);
    assert_eq!(shown.revisions[0].summary, "Fixed it");
    assert!(shown.revisions[0].presented_at > 0);
    assert_eq!(shown.revisions[0].answer, None);
    assert_eq!(
        shown.open_decisions[0].decision,
        Some(Decision::ReviewRevision(1))
    );
}

#[tokio::test]
async fn a_person_accepts_once_and_the_task_is_done() {
    let bench = Bench::new().await;
    let done = bench.accept(1, "click").await.unwrap();
    assert_eq!(done.state(), State::Done);
    assert_eq!(done.accepted_revision, Some(1));
    assert_eq!(done.open_decisions, []);
    assert!(done.revisions[0].answer.unwrap().answered_at > 0);
    // The answer got lost and the client sent the same click again.
    assert_eq!(bench.accept(1, "click").await.unwrap(), done);
    assert_eq!(
        code(bench.accept(1, "another").await.unwrap_err()),
        "task_closed"
    );
    assert_eq!(bench.show().await, done);
}

#[tokio::test]
async fn changes_start_one_attempt_and_make_the_old_revision_stale() {
    let bench = Bench::new().await;
    let working = bench.request_changes("click").await.unwrap();
    assert_eq!(working.state(), State::Working);
    assert_eq!(working.revisions[0].review(), Review::ChangesRequested);
    let again = bench.request_changes("click").await.unwrap();
    let ids = |task: &LocalTask| -> Vec<String> {
        task.attempts.iter().map(|it| it.id.clone()).collect()
    };
    assert_eq!(
        ids(&again),
        ids(&working),
        "a repeated click started another Attempt"
    );

    // It gets its place at once, because nothing else runs.
    while bench.show().await.attempts[1].state() != TaskAttemptState::Running {
        tokio::task::yield_now().await;
    }
    bench.deliver(&working.attempts[1].id).await;
    assert_eq!(
        code(bench.accept(1, "stale").await.unwrap_err()),
        "version_conflict"
    );
    assert_eq!(bench.show().await.state(), State::NeedsYou);
    let done = bench.accept(2, "fresh").await.unwrap();
    assert_eq!(done.accepted_revision, Some(2));
}

#[tokio::test]
async fn a_canceled_task_has_no_open_decision() {
    let bench = Bench::new().await;
    let request = CancelLocalTaskRequest {
        task_id: task().to_string(),
        operation_id: "click".to_owned(),
    };
    let canceled = bench
        .tasks
        .cancel_local_task(&request, RpcCallOptions::default())
        .await
        .unwrap()
        .task
        .unwrap();
    assert_eq!(canceled.state(), State::Canceled);
    assert_eq!(canceled.accepted_revision, None);
    assert_eq!(canceled.open_decisions, []);
}

#[tokio::test]
async fn deleting_a_bot_hands_its_local_tasks_and_reviews_to_the_owner() {
    let bench = Bench::new().await;
    let request = DeleteBotRequest {
        bot_id: bench.bot.to_string(),
    };
    bench
        .client
        .delete_bot(&request, RpcCallOptions::default())
        .await
        .unwrap();
    let tasks = bench
        .client
        .list_local_tasks(&ListLocalTasksRequest::default(), RpcCallOptions::default())
        .await
        .unwrap()
        .tasks;
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].id, task().as_str());
    assert!(tasks[0].bot_id.is_empty());
    assert_eq!(tasks[0].attempts[0].id, "a1");
    assert_eq!(tasks[0].revisions[0].review(), Review::Open);
    assert_eq!(bench.accept(1, "click").await.unwrap().state(), State::Done);
}

#[tokio::test]
async fn a_damaged_task_that_is_closed_hides_no_open_one() {
    let bench = Bench::new().await;
    bench.accept(1, "click").await.unwrap();
    rusqlite::Connection::open(&bench.database)
        .unwrap()
        .execute("UPDATE attempt_history SET origin = '\"unknown\"'", [])
        .unwrap();
    assert_eq!(bench.state.open_local_tasks().await.unwrap(), []);
}

#[tokio::test]
async fn an_edit_names_the_version_it_was_made_on() {
    let bench = Bench::new().await;
    let edit = async |version, title: &str| {
        let request = EditLocalTaskRequest {
            task_id: task().to_string(),
            requirements_version: version,
            title: title.to_owned(),
            description: "- [ ] Safari works\n- [ ] Chrome works".to_owned(),
        };
        bench
            .tasks
            .edit_local_task(&request, RpcCallOptions::default())
            .await
            .map(|response| response.task.unwrap())
    };
    let edited = edit(1, "Fix every login page").await.unwrap();
    assert_eq!(edited.requirements_version, 2);
    assert_eq!(edited.checklist.len(), 2);
    assert_eq!(edited.attempts[0].requirements_version, 1);
    assert_eq!(
        code(edit(1, "Something else").await.unwrap_err()),
        "version_conflict"
    );
    assert_eq!(code(edit(2, " ").await.unwrap_err()), "invalid_request");
    assert_eq!(bench.show().await, edited);
}

#[tokio::test]
async fn unusable_requests_are_refused() {
    let bench = Bench::new().await;
    assert_eq!(
        code(bench.accept(1, " ").await.unwrap_err()),
        "invalid_request"
    );
    let missing = AcceptDeliveryRequest {
        task_id: "t9".to_owned(),
        revision: 1,
        operation_id: "click".to_owned(),
    };
    let error = bench
        .tasks
        .accept_delivery(&missing, RpcCallOptions::default())
        .await
        .unwrap_err();
    assert_eq!(code(error), "task_not_found");
    let nameless = AnswerTaskFailureRequest {
        task_id: task().into_inner(),
        operation_id: "click".to_owned(),
        restart: true,
        ..AnswerTaskFailureRequest::default()
    };
    let error = bench
        .tasks
        .answer_task_failure(&nameless, RpcCallOptions::default())
        .await
        .unwrap_err();
    assert_eq!(code(error), "invalid_request");
    let nameless = CorrectAgentAnswerRequest {
        task_id: task().into_inner(),
        request_id: "q\n1".to_owned(),
        text: "Use main.".to_owned(),
        operation_id: "click".to_owned(),
    };
    let error = bench
        .tasks
        .correct_agent_answer(&nameless, RpcCallOptions::default())
        .await
        .unwrap_err();
    assert_eq!(code(error), "invalid_request");
}

#[tokio::test]
async fn only_a_worktree_that_sigo_made_can_be_discarded() {
    let bench = Bench::new().await;
    let discard = async |task: &TaskId, attempt: &str| {
        let request = DiscardKeptWorktreeRequest {
            task_id: task.to_string(),
            attempt_id: attempt.to_owned(),
            discard_token: "any".to_owned(),
        };
        bench
            .tasks
            .discard_kept_worktree(&request, RpcCallOptions::default())
            .await
            .map(drop)
            .unwrap_err()
    };
    // A directory the owner named.
    bench.accept(1, "click").await.unwrap();
    assert_eq!(code(discard(&task(), "a1").await), "invalid_request");
    assert_eq!(code(discard(&task(), "a9").await), "invalid_request");

    // The Worktree of a Lent terminal, which can even be one that Sigo made.
    let lent: TaskId = "t2".parse().unwrap();
    let work = bench.state.local_tasks().unwrap();
    let new = NewLocalTask {
        id: lent.clone(),
        title: TaskTitle::try_from("Go on here").unwrap(),
        description: TaskDescription::try_from("").unwrap(),
        created_by: TaskAuthor::Person,
    };
    let tasks = work.tasks;
    let bot = bench.bot.clone();
    work.attempts
        .register(&lent, move |conn, now| {
            tasks.create(conn, &new, now)?;
            Ok(sigo_tasks::LocalTasks::assign_to_bot(conn, &new.id, &bot)?)
        })
        .await
        .unwrap();
    let terminal = TerminalRef {
        core_id: "core".parse().unwrap(),
        terminal_id: "term".parse().unwrap(),
    };
    let lend = Input::Owner(OwnerCommand::Lend {
        attempt: AttemptId::from_static("b1"),
        terminal: LentTerminal(terminal),
        lendable: Ok(()),
        needs_draft: false,
    });
    work.attempts
        .apply(&lent, EventId::new("lend"), lend)
        .await
        .unwrap();
    assert_eq!(code(discard(&lent, "b1").await), "invalid_request");
}

#[tokio::test]
async fn the_inbox_follows_what_waits_for_the_owner() {
    let bench = Bench::new().await;
    let mut stream = bench
        .client
        .stream_bots(
            &StreamBotsRequest {
                include_inbox: true,
                protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
                ..StreamBotsRequest::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let mut next = async || {
        loop {
            let frame = tokio::time::timeout(std::time::Duration::from_secs(5), stream.recv())
                .await
                .expect("the Inbox changed")
                .unwrap()
                .unwrap();
            if let Some(inbox) = frame.inbox.and_then(|inbox| inbox.local_tasks) {
                return inbox.entries;
            }
        }
    };
    let known = next().await;
    assert_eq!(
        known,
        [LocalTaskInboxEntry {
            task_id: task().to_string(),
            bot_id: bench.bot.to_string(),
            title: "Fix the login page".to_owned(),
            waits_for: LocalTaskWait::Review.into(),
            since: known[0].since,
        }]
    );
    assert!(known[0].since > 0);

    bench.accept(1, "click").await.unwrap();
    assert_eq!(next().await, []);
}

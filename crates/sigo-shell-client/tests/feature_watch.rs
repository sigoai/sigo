//! Feature isolation of one online Computer (SIGO-1161, ADR-0095): each watcher owns its problem
//! and its pause between tries.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use sigo_environment_client::{
    BotCardAskInfo, BotInboxInfo, BotTasksInfo, BotsStreamEvent, BotsStreamPort, CallError,
    ChannelError, EnvironmentClientError, InboxStreamEvent, InboxStreamPort,
    LocalTaskDecisionsInfo, LocalTaskInboxEntryInfo, LocalTaskWaitKind, TaskDecisionInfo,
};
use sigo_shell_client::{
    ComputerMetadataInput, FeatureProblem, ShellFeaturesPort, WorkbenchProjection,
};
use sigo_types::BoxFuture;
use sigo_types::error::{ErrorKind, codes};
use sigo_types::id::BotId;
use tokio::sync::Notify;
use tokio::time::Instant;

fn zoe() -> sigo_service_client::AccountIdentity {
    sigo_service_client::AccountIdentity {
        service_origin: "https://api.sigo.sh".into(),
        account_id: "zoe".parse().unwrap(),
    }
}

fn env() -> sigo_types::id::EnvironmentId {
    sigo_types::id::EnvironmentId::from_static("env-self")
}

type Failure = fn() -> EnvironmentClientError;

fn broken() -> EnvironmentClientError {
    CallError::new(ErrorKind::Internal, "no such column: stale_reason").into()
}

/// A Computer whose streams stay open, unless a feature is told to fail.
#[derive(Default)]
struct FakeComputer {
    bots_fail: Mutex<Option<Failure>>,
    inbox_fails: Mutex<Option<Failure>>,
    /// Events of the Bots stream, before it stays open.
    bots_events: Mutex<VecDeque<BotsStreamEvent>>,
    bot_tries: Mutex<Vec<Instant>>,
    bot_inbox_reads: AtomicU32,
    /// What each Bot asks in its Tasks, and how often that was read.
    decisions: Mutex<BTreeMap<BotId, Vec<LocalTaskDecisionsInfo>>>,
    decisions_fail: Mutex<Option<Failure>>,
    decision_reads: AtomicU32,
    cards: Mutex<Vec<BotCardAskInfo>>,
    card_reads: AtomicU32,
}

struct FakeBotsStream(VecDeque<BotsStreamEvent>);

impl BotsStreamPort for FakeBotsStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<BotsStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            match self.0.pop_front() {
                Some(event) => Ok(Some(event)),
                None => std::future::pending().await,
            }
        })
    }

    fn cancel(&self) {}
}

/// Fails at its first event, or gives one and stays open.
struct FakeInboxStream {
    failure: Option<Failure>,
    given: bool,
}

impl InboxStreamPort for FakeInboxStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            if let Some(failure) = self.failure {
                return Err(failure());
            }
            if std::mem::replace(&mut self.given, true) {
                return std::future::pending().await;
            }
            Ok(Some(InboxStreamEvent::Snapshot {
                cursor: None,
                snapshot: Box::default(),
            }))
        })
    }

    fn close(&mut self) {}
}

impl ShellFeaturesPort for FakeComputer {
    fn stream_bots(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn BotsStreamPort>, EnvironmentClientError>> {
        self.bot_tries.lock().unwrap().push(Instant::now());
        let failure = *self.bots_fail.lock().unwrap();
        let events = self.bots_events.lock().unwrap().clone();
        Box::pin(async move {
            if let Some(failure) = failure {
                return Err(failure());
            }
            let stream: Box<dyn BotsStreamPort> = Box::new(FakeBotsStream(events));
            Ok(stream)
        })
    }

    fn bot_inbox(&self) -> BoxFuture<'_, Result<BotInboxInfo, EnvironmentClientError>> {
        self.bot_inbox_reads.fetch_add(1, Ordering::Relaxed);
        Box::pin(async {
            Ok(BotInboxInfo {
                local_tasks: vec![entry("read", 1)],
                environment_id: env(),
                revision: 0,
            })
        })
    }

    fn bot_tasks<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<BotTasksInfo, EnvironmentClientError>> {
        self.decision_reads.fetch_add(1, Ordering::Relaxed);
        let failure = *self.decisions_fail.lock().unwrap();
        let decisions = self.decisions.lock().unwrap().get(bot_id).cloned();
        Box::pin(async move {
            match failure {
                Some(failure) => Err(failure()),
                None => Ok(BotTasksInfo {
                    asking: decisions.unwrap_or_default(),
                    work: None,
                }),
            }
        })
    }

    fn bot_card_asks<'a>(
        &'a self,
        _: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<BotCardAskInfo>, EnvironmentClientError>> {
        self.card_reads.fetch_add(1, Ordering::Relaxed);
        let cards = self.cards.lock().unwrap().clone();
        Box::pin(async move { Ok(cards) })
    }

    fn stream_inbox(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>> {
        let stream: Box<dyn InboxStreamPort> = Box::new(FakeInboxStream {
            failure: *self.inbox_fails.lock().unwrap(),
            given: false,
        });
        Box::pin(async move { Ok(stream) })
    }
}

fn entry(task_id: &str, since: i64) -> LocalTaskInboxEntryInfo {
    LocalTaskInboxEntryInfo {
        bot_id: Some("bot-1".parse().unwrap()),
        task_id: task_id.parse().unwrap(),
        title: task_id.into(),
        waits_for: LocalTaskWaitKind::Review,
        since,
    }
}

fn snapshot(inbox: Option<Vec<LocalTaskInboxEntryInfo>>) -> BotsStreamEvent {
    BotsStreamEvent {
        kind: "snapshot".into(),
        bots: Some(vec![
            serde_json::from_value(serde_json::json!({"id":"bot-1", "name":"Iris"})).unwrap(),
        ]),
        first_bot: None,
        inbox,
    }
}

fn projection() -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.set_account(Some(zoe()));
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: env(),
        name: "Mac".into(),
        is_self: true,
        status: "online".into(),
        online: true,
        service_online: true,
        last_seen_at_ms: None,
        latency_ms: None,
        status_message: "Online".into(),
        can_create: true,
        can_remove: false,
    });
    projection
}

/// Runs both watchers for `time` of the paused clock.
async fn watch(
    projection: &WorkbenchProjection,
    computer: &FakeComputer,
    retry: &Notify,
    time: Duration,
) {
    let inbox_retry = Notify::new();
    let environment_id = env();
    tokio::select! {
        lost = projection.watch_bots(&environment_id, computer, retry) => panic!("Bots stopped: {lost}"),
        lost = projection.watch_inbox(&environment_id, computer, &inbox_retry) => panic!("Inbox stopped: {lost}"),
        () = tokio::time::sleep(time) => {}
    }
}

fn titles(projection: &WorkbenchProjection) -> Vec<String> {
    let mut titles: Vec<String> = projection
        .sidebar_inbox()
        .entries
        .into_iter()
        .map(|entry| entry.title)
        .collect();
    titles.sort();
    titles
}

#[tokio::test(start_paused = true)]
async fn failing_bots_back_off_alone() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_fail.lock().unwrap() = Some(broken);

    watch(
        &projection,
        &computer,
        &Notify::new(),
        Duration::from_secs(120),
    )
    .await;

    let tries = computer.bot_tries.lock().unwrap().clone();
    let pauses: Vec<f64> = tries
        .windows(2)
        .map(|pair| (pair[1] - pair[0]).as_secs_f64())
        .collect();
    assert_eq!(pauses.len(), 7, "{pauses:?}");
    // The jitter adds up to a fifth.
    for (pause, shortest) in pauses.iter().zip([1.0, 2.0, 4.0, 8.0, 16.0, 30.0, 30.0]) {
        assert!(
            (shortest..=shortest * 1.2 + 0.01).contains(pause),
            "{pauses:?}"
        );
    }
    assert_eq!(
        projection.sidebar_bots().problem,
        Some(FeatureProblem::Failing)
    );
    // The Inbox, the Computer and so its terminals go on.
    assert_eq!(projection.sidebar_inbox().problem, None);
    assert!(projection.sidebar_inbox().connected);
    assert_eq!(projection.sidebar_spaces().computers[0].status, "online");
}

#[tokio::test(start_paused = true)]
async fn one_failure_is_not_shown_and_try_again_ends_the_pause() {
    let (projection, computer) = (projection(), FakeComputer::default());
    let retry = Notify::new();
    *computer.bots_fail.lock().unwrap() = Some(broken);

    let watching = watch(&projection, &computer, &retry, Duration::from_secs(20));
    let person = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(projection.sidebar_bots().problem, None);
        tokio::time::sleep(Duration::from_secs(8)).await;
        assert_eq!(
            projection.sidebar_bots().problem,
            Some(FeatureProblem::Failing)
        );
        *computer.bots_fail.lock().unwrap() = None;
        *computer.bots_events.lock().unwrap() = [snapshot(None)].into();
        retry.notify_one();
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert_eq!(projection.sidebar_bots().problem, None);
        assert_eq!(projection.sidebar_bots().bots.len(), 1);
    };
    tokio::join!(watching, person);
}

#[tokio::test(start_paused = true)]
async fn a_failure_with_a_known_way_out_is_shown_at_once() {
    let drift: Failure = || {
        CallError::domain(
            ErrorKind::FailedPrecondition,
            codes::STORE_MIGRATION_DRIFT,
            "drift",
        )
        .into()
    };
    let old: Failure = || CallError::new(ErrorKind::Unimplemented, "unknown method").into();
    for (failure, problem) in [
        (drift, FeatureProblem::NeedsFix),
        (old, FeatureProblem::NeedsUpdate),
    ] {
        let (projection, computer) = (projection(), FakeComputer::default());
        *computer.bots_fail.lock().unwrap() = Some(failure);
        watch(
            &projection,
            &computer,
            &Notify::new(),
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(projection.sidebar_bots().problem, Some(problem));
    }
}

#[tokio::test(start_paused = true)]
async fn a_failing_inbox_leaves_the_computer_online() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.inbox_fails.lock().unwrap() = Some(broken);
    watch(
        &projection,
        &computer,
        &Notify::new(),
        Duration::from_secs(5),
    )
    .await;
    assert_eq!(
        projection.sidebar_inbox().problem,
        Some(FeatureProblem::Failing)
    );
    assert_eq!(projection.sidebar_bots().problem, None);
    assert_eq!(projection.sidebar_spaces().computers[0].status, "online");
}

#[tokio::test(start_paused = true)]
async fn a_lost_channel_ends_the_watcher_without_a_problem_of_the_feature() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_fail.lock().unwrap() = Some(|| ChannelError::Lost(String::from("gone")).into());
    let lost = projection
        .watch_bots(&env(), &computer, &Notify::new())
        .await;
    assert!(matches!(lost, EnvironmentClientError::Channel(_)));
    assert_eq!(projection.sidebar_bots().problem, None);
}

#[tokio::test(start_paused = true)]
async fn the_stream_alone_keeps_the_bot_inbox_current() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_events.lock().unwrap() = [
        snapshot(Some(vec![entry("one", 2), entry("two", 1)])),
        BotsStreamEvent {
            kind: "bots_updated".into(),
            bots: None,
            first_bot: None,
            inbox: Some(vec![entry("three", 3), entry("two", 1)]),
        },
        BotsStreamEvent {
            kind: "turn_finished".into(),
            ..Default::default()
        },
    ]
    .into();
    watch(
        &projection,
        &computer,
        &Notify::new(),
        Duration::from_secs(1),
    )
    .await;
    assert_eq!(titles(&projection), ["three", "two"]);
    assert_eq!(computer.bot_inbox_reads.load(Ordering::Relaxed), 0);
}

#[tokio::test(start_paused = true)]
async fn the_bot_inbox_of_an_older_host_daemon_is_read_after_events_that_can_change_it() {
    let (projection, computer) = (projection(), FakeComputer::default());
    let event = |kind: &str| BotsStreamEvent {
        kind: kind.into(),
        ..Default::default()
    };
    *computer.bots_events.lock().unwrap() = [
        snapshot(None),
        event("heartbeat"),
        event("part_delta"),
        event("decision_card_updated"),
    ]
    .into();
    watch(
        &projection,
        &computer,
        &Notify::new(),
        Duration::from_secs(1),
    )
    .await;
    assert_eq!(titles(&projection), ["read"]);
    assert_eq!(computer.bot_inbox_reads.load(Ordering::Relaxed), 2);
}

/// Two decisions of one Task, of which the stream names the first alone.
fn two_reviews(task_id: &str) -> LocalTaskDecisionsInfo {
    let decision = |id: &str, since| TaskDecisionInfo {
        kind: LocalTaskWaitKind::Review,
        id: id.into(),
        since,
        lent: false,
        text: String::new(),
    };
    LocalTaskDecisionsInfo {
        task_id: task_id.parse().unwrap(),
        open: 2,
        decisions: vec![decision("r1", 1), decision("r2", 2)],
    }
}

fn asking(needs_you: u32, inbox: Vec<LocalTaskInboxEntryInfo>) -> BotsStreamEvent {
    let mut event = snapshot(Some(inbox));
    event.bots.as_mut().unwrap()[0].needs_you_count = needs_you;
    event
}

#[tokio::test(start_paused = true)]
async fn what_a_bot_asks_is_read_when_the_stream_says_that_it_asks() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_events.lock().unwrap() = [asking(3, vec![entry("one", 1)])].into();
    computer
        .decisions
        .lock()
        .unwrap()
        .insert("bot-1".parse().unwrap(), vec![two_reviews("one")]);
    *computer.cards.lock().unwrap() = vec![BotCardAskInfo {
        id: "c1".into(),
        since: 3,
        text: "Which branch?".into(),
    }];
    let time = Duration::from_secs(60);
    watch(&projection, &computer, &Notify::new(), time).await;
    let keys: Vec<String> = projection
        .waiting()
        .things
        .into_iter()
        .map(|thing| thing.key)
        .collect();
    assert_eq!(
        keys,
        [
            "bot_review/env-self/bot-1/one/r1",
            "bot_review/env-self/bot-1/one/r2",
            "bot_question/env-self/bot-1/c1",
        ]
    );
    // Without a change nothing is read again.
    assert_eq!(computer.decision_reads.load(Ordering::Relaxed), 1);
    assert_eq!(computer.card_reads.load(Ordering::Relaxed), 1);
}

#[tokio::test(start_paused = true)]
async fn a_conversation_is_read_only_when_its_tasks_do_not_explain_the_count() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_events.lock().unwrap() = [asking(2, vec![entry("one", 1)])].into();
    computer
        .decisions
        .lock()
        .unwrap()
        .insert("bot-1".parse().unwrap(), vec![two_reviews("one")]);
    let time = Duration::from_secs(1);
    watch(&projection, &computer, &Notify::new(), time).await;
    assert_eq!(projection.waiting().counts.bots, 2);
    assert_eq!(computer.card_reads.load(Ordering::Relaxed), 0);
}

#[tokio::test(start_paused = true)]
async fn a_failed_read_counts_the_task_once_and_is_tried_again() {
    let (projection, computer) = (projection(), FakeComputer::default());
    *computer.bots_events.lock().unwrap() = [asking(2, vec![entry("one", 1)])].into();
    computer
        .decisions
        .lock()
        .unwrap()
        .insert("bot-1".parse().unwrap(), vec![two_reviews("one")]);
    *computer.decisions_fail.lock().unwrap() = Some(broken);
    let retry = Notify::new();
    let watching = watch(&projection, &computer, &retry, Duration::from_secs(10));
    let recovery = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(projection.waiting().counts.bots, 1);
        *computer.decisions_fail.lock().unwrap() = None;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(projection.waiting().counts.bots, 2);
    };
    tokio::join!(watching, recovery);
    assert_eq!(projection.sidebar_bots().problem, None);
}

//! Feature isolation of one online Computer (SIGO-1161, ADR-0095): each watcher owns its problem
//! and its pause between tries.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use sigo_environment_client::{
    BotInboxChangeInfo, BotInboxEntryInfo, BotInboxInfo, BotsStreamEvent, BotsStreamPort,
    CallError, ChannelError, EnvironmentClientError, InboxStreamEvent, InboxStreamPort,
};
use sigo_shell_client::{
    ComputerMetadataInput, FeatureProblem, ShellFeaturesPort, WorkbenchProjection,
};
use sigo_types::BoxFuture;
use sigo_types::error::{ErrorKind, codes};
use tokio::sync::Notify;
use tokio::time::Instant;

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
                entries: vec![entry("read", "attention")],
                environment_id: env(),
                revision: 0,
            })
        })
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

fn entry(task_id: &str, group: &str) -> BotInboxEntryInfo {
    serde_json::from_value(serde_json::json!({
        "kind": "bot_task",
        "botId": "bot-1",
        "botName": "Iris",
        "taskId": task_id,
        "title": task_id,
        "status": "needs_you",
        "inboxGroup": group,
    }))
    .unwrap()
}

fn snapshot(inbox: Option<BotInboxChangeInfo>) -> BotsStreamEvent {
    BotsStreamEvent {
        kind: "snapshot".into(),
        bots: Some(vec![
            serde_json::from_value(serde_json::json!({"id":"bot-1", "name":"Iris"})).unwrap(),
        ]),
        inbox,
    }
}

fn projection() -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.set_shell_flags("connected", true, false);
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
        assert_eq!(projection.sidebar_bots().active_bots.len(), 1);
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
        snapshot(Some(BotInboxChangeInfo {
            reset: true,
            entries: vec![entry("one", "attention"), entry("two", "active")],
            removed_task_ids: Vec::new(),
        })),
        BotsStreamEvent {
            kind: "task_updated".into(),
            bots: None,
            inbox: Some(BotInboxChangeInfo {
                reset: false,
                entries: vec![entry("three", "attention")],
                removed_task_ids: vec!["one".parse().unwrap()],
            }),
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
        event("task_updated"),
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

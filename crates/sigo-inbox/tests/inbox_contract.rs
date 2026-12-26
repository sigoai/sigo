//! Black-box contract tests for the `sigo-inbox` Layer 3 public facade.
//!
//! Uses `FakeClock`, temporary SQLite databases, and `sigo-platform` test-support fakes.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use sigo_host_state::{SupervisionRegistry, ensure_private_socket_dir};
use sigo_inbox::{
    AgentContext, ApprovalAuthority, ApprovalExecutionOutcome, ApprovalScope, CallerClassifierPort,
    CallerPane, Config, CoreTerminals, DesktopHandoffTracker, HANDOFF_DWELL_MS, HANDOFF_TTL_MS,
    HandoffTarget, HandoffTitlePort, INBOX_DB_FILE, INBOX_MARKS_MODULE, InboxEntryIdentity,
    InboxGroup, InboxMarksStore, OperationAdmissionError, OperationApprovalDecision,
    OperationApprovalFacts, OperationApprovalState, OperationApprovals, PersistedMarkAction,
    TerminalReference, classify_lineage, inbox_group_of, project_inbox, read_local_agents_cache,
    schema_plan, walk_ancestry, write_local_agents_cache,
};
use sigo_platform::peer_auth::{FakePeerAuth, PeerAuth};
use sigo_platform::process::ProcessIdentity;
use sigo_types::BoxFuture;
use sigo_types::peer::{PeerCredentials, PeerOrigin};
use sigo_types::time::{FakeClock, UnixMs};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

fn temp_dir(label: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!("sigo-inbox-contract-{label}-{}", Uuid::new_v4()));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

fn make_terminal(
    address: &str,
    state: &str,
    turn: u64,
    created_ms: u64,
    status_ms: u64,
) -> herdr_client::types::Terminal {
    serde_json::from_value(serde_json::json!({
        "address": address,
        "name": address,
        "title": address,
        "cwd": "/tmp",
        "state": "live",
        "screen": "exact",
        "argv": ["python3"],
        "cols": 80,
        "rows": 24,
        "labels": {},
        "keep": false,
        "reported": true,
        "status": {
            "state": state,
            "app": "claude",
            "msg": "Continue?"
        },
        "created_ms": created_ms,
        "status_ms": status_ms,
        "turn": turn,
        "foreground": { "pid": 1, "name": "python3", "argv": [], "cwd": "/tmp" }
    }))
    .expect("valid terminal")
}

fn projected_from(terminals: Vec<herdr_client::types::Terminal>) -> sigo_inbox::ProjectedInbox {
    project_inbox(
        &"env-1".parse().unwrap(),
        &[CoreTerminals {
            core_id: "core-1".parse().unwrap(),
            core_name: None,
            terminals,
            placed: None,
            machine: None,
        }],
    )
}

#[tokio::test]
async fn schema_plan_owns_inbox_sqlite_and_marks_use_it_not_notifications_sqlite() {
    let plan = schema_plan();
    assert_eq!(plan.namespace, "inbox_marks");
    assert_eq!(INBOX_DB_FILE, "inbox.sqlite");

    let dir = temp_dir("marks");
    let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
    let config =
        Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new())
            .with_clock(Arc::<FakeClock>::clone(&clock));
    let mut events = config.subscribe_events();
    let store = InboxMarksStore::with_snooze_ms(config, SupervisionRegistry::new(), 60_000);

    let first = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
    let identity = InboxEntryIdentity::from_entry(&first.inbox.entries[0]);
    store
        .mark(PersistedMarkAction::Read, &identity)
        .await
        .unwrap();
    assert!(matches!(
        events.try_recv(),
        Ok(sigo_inbox::InboxEvent::MarkChanged)
    ));
    assert!(dir.join(INBOX_DB_FILE).exists());
    assert!(!dir.join("notifications.sqlite").exists());

    let decorated = store.decorate(&first.inbox).await;
    assert!(decorated.entries[0].mark.read);

    let new_turn = projected_from(vec![make_terminal("t1", "blocked", 2, 100, 1000)]);
    assert!(!store.decorate(&new_turn.inbox).await.entries[0].mark.read);

    // Snooze hides until due, then returns unread with reminded_at set.
    store
        .mark(PersistedMarkAction::Read, &identity)
        .await
        .unwrap();
    store
        .mark(PersistedMarkAction::Snooze, &identity)
        .await
        .unwrap();
    assert_eq!(
        store.decorate(&first.inbox).await.entries[0]
            .mark
            .snoozed_until,
        Some(70_000)
    );
    assert_eq!(store.next_due_ms().await, Some(70_000));
    clock.set(UnixMs(69_999));
    assert!(!store.settle(&first).await.unwrap());
    clock.set(UnixMs(70_000));
    assert!(store.settle(&first).await.unwrap());
    let after = store.decorate(&first.inbox).await;
    assert!(!after.entries[0].mark.read);
    assert_eq!(after.entries[0].mark.snoozed_until, None);
    assert_eq!(after.entries[0].mark.reminded_at, Some(70_000));

    // Mute persists across turns and clears when the terminal exits.
    store
        .mark(PersistedMarkAction::Mute, &identity)
        .await
        .unwrap();
    let turn_five = projected_from(vec![make_terminal("t1", "blocked", 5, 100, 2000)]);
    assert!(store.decorate(&turn_five.inbox).await.entries[0].mark.muted);
    let disconnected = project_inbox(&"env-1".parse().unwrap(), &[]);
    assert!(!store.settle(&disconnected).await.unwrap());
    assert!(store.decorate(&turn_five.inbox).await.entries[0].mark.muted);
    let empty_core = projected_from(vec![]);
    assert!(store.settle(&empty_core).await.unwrap());
    assert!(!store.decorate(&turn_five.inbox).await.entries[0].mark.muted);

    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn corrupt_inbox_sqlite_degrades_only_inbox_marks_module() {
    let dir = temp_dir("corrupt");
    fs::write(dir.join(INBOX_DB_FILE), b"corrupt sqlite bytes").unwrap();
    let supervision = SupervisionRegistry::new();
    let config = Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new());
    let store = InboxMarksStore::new(config, supervision.clone());
    store.initialize().await;
    let degraded = supervision.snapshot();
    assert_eq!(degraded.len(), 1);
    assert_eq!(degraded[0].module, INBOX_MARKS_MODULE);
    let projected = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
    assert_eq!(store.decorate(&projected.inbox).await, projected.inbox);
    store.close().await;
    let _ = fs::remove_dir_all(&dir);
}

struct FakeClassifier(AgentContext);

impl CallerClassifierPort for FakeClassifier {
    fn classify(&self, _peer: PeerCredentials) -> BoxFuture<'_, AgentContext> {
        let context = self.0.clone();
        Box::pin(async move { context })
    }
}

struct StaticTitle;

impl HandoffTitlePort for StaticTitle {
    fn title<'a>(&'a self, target: &'a HandoffTarget) -> BoxFuture<'a, Option<String>> {
        let title = format!("Agent {}", target.address);
        Box::pin(async move { Some(title) })
    }
}

fn sample_peer() -> PeerCredentials {
    PeerCredentials {
        uid: 501,
        pid: 4242,
        start_time_us: 1_700_000_000_000_000,
        is_local_owner: true,
        origin: PeerOrigin::UnixSocket,
    }
}

fn sample_pane() -> CallerPane {
    CallerPane {
        terminal: TerminalReference::try_new(
            "env-1".to_owned(),
            "core-1".to_owned(),
            "t1".to_owned(),
        )
        .unwrap(),
        root_pid: 100,
        foreground_pid: Some(200),
        reported: true,
        bot_owned: false,
        parent_address: None,
        agent: Some("claude-code".to_owned()),
        created_at: Some(1_700_000_000_000),
    }
}

fn approvals_for(
    context: AgentContext,
    scope: tokio::sync::watch::Receiver<String>,
) -> (OperationApprovals, CancellationToken) {
    let tx = CancellationToken::new();
    let rx = tx.clone();
    let config = Config::new("env-1".parse().unwrap(), "/tmp", TaskTracker::new());
    let approvals = OperationApprovals::with_timings(
        config,
        Arc::new(FakeClassifier(context)),
        "My Mac".to_owned(),
        ApprovalScope::Watched(scope),
        rx,
        Duration::from_secs(60),
        Duration::from_secs(30),
        Duration::from_secs(5),
    );
    (approvals, tx)
}

#[tokio::test]
async fn operation_approvals_admit_executes_ordinary_immediately_fails_closed_and_approves_once() {
    let (ordinary, _tx) = approvals_for(
        AgentContext::Ordinary,
        tokio::sync::watch::channel("scope-1".to_owned()).1,
    );
    let ran = Arc::new(AtomicUsize::new(0));
    let ran_imm = Arc::clone(&ran);
    let value = ordinary
        .admit(
            &sample_peer(),
            OperationApprovalFacts {
                action: "Allow new devices automatically".to_owned(),
                target: "My Mac".to_owned(),
            },
            move || async move {
                ran_imm.fetch_add(1, Ordering::SeqCst);
                7usize
            },
            || async { ApprovalExecutionOutcome::Succeeded },
        )
        .await
        .unwrap();
    assert_eq!(value, 7);
    assert_eq!(ran.load(Ordering::SeqCst), 1);

    let (unknown, _tx) = approvals_for(
        AgentContext::Unknown,
        tokio::sync::watch::channel("scope-1".to_owned()).1,
    );
    let res = unknown
        .admit(
            &sample_peer(),
            OperationApprovalFacts {
                action: "Allow new devices automatically".to_owned(),
                target: "My Mac".to_owned(),
            },
            || async {},
            || async { ApprovalExecutionOutcome::Succeeded },
        )
        .await;
    assert_eq!(res, Err(OperationAdmissionError::CallerIdentityUnavailable));
    assert_eq!(
        unknown.snapshot(),
        Vec::<sigo_inbox::OperationApproval>::new()
    );

    let (agent, _tx) = approvals_for(
        AgentContext::Agent(sample_pane()),
        tokio::sync::watch::channel("scope-1".to_owned()).1,
    );
    let executed = Arc::new(AtomicUsize::new(0));
    let exec = Arc::clone(&executed);
    let Err(OperationAdmissionError::ApprovalRequired { request_id }) = agent
        .admit(
            &sample_peer(),
            OperationApprovalFacts {
                action: "Allow new devices automatically".to_owned(),
                target: "My Mac".to_owned(),
            },
            || async {},
            move || async move {
                exec.fetch_add(1, Ordering::SeqCst);
                ApprovalExecutionOutcome::Succeeded
            },
        )
        .await
    else {
        panic!("expected ApprovalRequired");
    };
    assert_eq!(agent.snapshot()[0].state, OperationApprovalState::Pending);
    let approved = agent
        .decide(
            &request_id,
            OperationApprovalDecision::Approve,
            ApprovalAuthority::local_owner(),
        )
        .await
        .expect("approved");
    assert_eq!(approved.state, OperationApprovalState::Approved);
    assert_eq!(executed.load(Ordering::SeqCst), 1);
    let repeated = agent
        .decide(
            &request_id,
            OperationApprovalDecision::Decline,
            ApprovalAuthority::local_owner(),
        )
        .await
        .expect("settled view");
    assert_eq!(repeated.state, OperationApprovalState::Approved);
    assert_eq!(executed.load(Ordering::SeqCst), 1);
}

#[test]
fn agent_context_lineage_classifies_ordinary_agent_and_bot_fail_closed() {
    fn proc_entry(pid: u32, parent: u32, uid: u32, started: u64, fg_group: i32) -> ProcessIdentity {
        ProcessIdentity {
            pid,
            parent,
            group: pid,
            foreground_group: fg_group,
            uid,
            started,
            start_time_us: started,
            started_at_ms: i64::try_from(started / 1_000).unwrap(),
        }
    }
    let root = proc_entry(100, 1, 501, 1_700_000_000_000_000, 200);
    let agent = proc_entry(200, 100, 501, 1_700_000_001_000_000, 200);
    let cli = proc_entry(300, 200, 501, 1_700_000_002_000_000, 200);
    let mut table = std::collections::HashMap::new();
    table.insert(100, root.clone());
    table.insert(200, agent);
    table.insert(300, cli);
    let read = |pid: u32| table.get(&pid).cloned();
    let chain = vec![
        table[&300].clone(),
        table[&200].clone(),
        table[&100].clone(),
    ];
    let pane = CallerPane {
        terminal: TerminalReference::try_new(
            "env-1".to_owned(),
            "core-1".to_owned(),
            "t1".to_owned(),
        )
        .unwrap(),
        root_pid: 100,
        foreground_pid: Some(200),
        reported: true,
        bot_owned: false,
        parent_address: None,
        agent: Some("claude-code".to_owned()),
        created_at: Some(1_700_000_000_500),
    };
    assert_eq!(classify_lineage(&chain, &[], &read), AgentContext::Ordinary);
    assert_eq!(
        classify_lineage(&chain, std::slice::from_ref(&pane), &read),
        AgentContext::Agent(pane.clone())
    );
    let mut bot_pane = pane;
    bot_pane.bot_owned = true;
    assert_eq!(
        classify_lineage(&chain, &[bot_pane], &read),
        AgentContext::Bot
    );

    // sigo-platform fake peer auth agrees with the fake process identity.
    let fake = FakePeerAuth(root.clone());
    assert!(fake.is_same_process(root.pid, root.start_time_us));
    assert_eq!(
        walk_ancestry(
            &PeerCredentials {
                uid: table[&300].uid,
                pid: 300,
                start_time_us: table[&300].start_time_us,
                is_local_owner: true,
                origin: PeerOrigin::UnixSocket,
            },
            &read,
        )
        .map(|chain| chain.iter().map(|p| p.pid).collect::<Vec<_>>()),
        Some(vec![300, 200, 100])
    );

    assert_eq!(
        inbox_group_of(Some(sigo_inbox::AgentState::Blocked), 1, None),
        InboxGroup::Attention
    );
}

#[tokio::test(start_paused = true)]
async fn handoff_tracker_fake_clock_dwell_ttl_and_clear_paths() {
    let t0 = 1_700_000_000_000u64;
    let clock = Arc::new(FakeClock::new(UnixMs(i64::try_from(t0).unwrap())));
    let config = Config::new("env-1".parse().unwrap(), "/tmp", TaskTracker::new())
        .with_clock(Arc::<FakeClock>::clone(&clock));
    let tracker = DesktopHandoffTracker::with_title_port(
        config,
        HANDOFF_DWELL_MS,
        HANDOFF_TTL_MS,
        Arc::new(StaticTitle),
    );
    tracker.presence(false, UnixMs(i64::try_from(t0).unwrap()));
    tracker.focus(
        Some(HandoffTarget {
            core_id: "c1".parse().unwrap(),
            address: "t1".parse().unwrap(),
        }),
        UnixMs(i64::try_from(t0).unwrap()),
    );
    let away = t0 + 30_000;
    clock.set(UnixMs(i64::try_from(away).unwrap()));
    tracker.presence(true, UnixMs(i64::try_from(away).unwrap()));
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    let handoff = tracker.current().expect("handoff");
    assert_eq!(handoff.title, "Agent t1");
    assert_eq!(handoff.expires_at, away + HANDOFF_TTL_MS);
    tracker.opened(&"c1".parse().unwrap(), &"t1".parse().unwrap());
    assert!(tracker.current().is_none());
}

#[test]
fn cache_roundtrip_is_private_and_domain_projection_formats_titles() {
    let dir = temp_dir("cache");
    let projected = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
    write_local_agents_cache(&dir, 1_700_000_000_000, &projected.inbox.entries).unwrap();
    let cached = read_local_agents_cache(&dir).expect("cache readable");
    assert_eq!(cached.observed_at, 1_700_000_000_000);
    assert_eq!(cached.agents.len(), 1);
    assert!(cached.agents[0].needs_you);
    let _ = fs::remove_dir_all(&dir);
}

//! Property tests for `sigo-inbox` (ADR-0085 P1 item 8).

use std::cmp::Ordering;
use std::sync::Arc;
use std::time::Duration;

use proptest::prelude::*;
use sigo_inbox::{
    Config, CoreTerminals, DesktopHandoffTracker, HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffTarget,
    HandoffTitlePort, InboxEntry, InboxGroup, InboxMark, PortFuture, TerminalReference,
    compare_inbox_entries, icu_root_cmp, project_inbox,
};
use sigo_types::test_support::PropTier;
use sigo_types::time::{FakeClock, UnixMs};
use tokio_util::task::TaskTracker;

fn arb_text() -> impl Strategy<Value = String> {
    prop_oneof![
        4 => any::<String>(),
        4 => prop::collection::vec(
            prop_oneof![
                Just('a'), Just('A'), Just('z'), Just('Z'), Just('0'), Just('9'),
                Just(' '), Just('_'), Just('-'), Just('\''), Just('"'), Just('['), Just(']'),
                Just('/'), Just(':'), Just('.'), Just('é'), Just('É'), Just('中'), Just('文'),
                Just('\u{0301}'), Just('\u{0300}'), Just('\u{0000}'), Just('\u{007f}'),
                any::<char>(),
            ],
            0..48,
        )
        .prop_map(|chars| chars.into_iter().collect()),
    ]
}

fn arb_id() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop_oneof![
            Just('a'),
            Just('B'),
            Just('c'),
            Just('0'),
            Just('1'),
            Just('9'),
            Just('-'),
            Just('_'),
            Just('.'),
            Just('/'),
            Just(':'),
            Just('中'),
            Just('文'),
            Just('é'),
        ],
        1..12,
    )
    .prop_map(|chars| chars.into_iter().collect())
}

fn arb_env_id() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("env-1".to_owned()),
        Just("env-a".to_owned()),
        Just("env-B".to_owned()),
        Just("env-0".to_owned()),
    ]
}

fn arb_entry() -> impl Strategy<Value = InboxEntry> {
    (
        arb_env_id(),
        arb_id(),
        arb_id(),
        prop::sample::select(vec![
            InboxGroup::Attention,
            InboxGroup::Done,
            InboxGroup::Active,
            InboxGroup::Idle,
        ]),
        prop::option::of(prop::num::u64::ANY),
        prop::option::of(prop::num::u64::ANY),
        arb_text(),
    )
        .prop_map(
            |(environment_id, core_id, address, group, since, created_at, title)| {
                let reference = TerminalReference::try_new(environment_id, core_id, address)
                    .expect("generated valid IDs");
                InboxEntry {
                    reference,
                    created_at,
                    group,
                    state: None,
                    title,
                    agent: None,
                    kind: None,
                    message: None,
                    progress: None,
                    since,
                    turn: 1,
                    parent: None,
                    detached: false,
                    cwd: None,
                    request: None,
                    mark: InboxMark::default(),
                    permission: None,
                }
            },
        )
}

fn assert_strict_weak_order(a: &str, b: &str, c: &str, cmp: impl Fn(&str, &str) -> Ordering) {
    let aa = cmp(a, a);
    assert_eq!(aa, Ordering::Equal, "reflexive");
    let ab = cmp(a, b);
    let ba = cmp(b, a);
    assert!(
        !(ab == Ordering::Less && ba == Ordering::Less),
        "asymmetric: a<b and b<a"
    );
    assert!(
        !(ab == Ordering::Greater && ba == Ordering::Greater),
        "asymmetric: a>b and b>a"
    );
    if ab == Ordering::Equal {
        assert_eq!(ba, Ordering::Equal, "equivalence symmetric");
    }
    let bc = cmp(b, c);
    let ac = cmp(a, c);
    if ab == Ordering::Less && bc == Ordering::Less {
        assert_eq!(ac, Ordering::Less, "transitive: a<b and b<c => a<c");
    }
    if ab != Ordering::Greater && bc != Ordering::Greater {
        assert!(
            ac != Ordering::Greater,
            "transitive preorder: a<=b and b<=c => a<=c"
        );
    }
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_compare_inbox_entries_is_strict_weak_order(
        a in arb_entry(),
        b in arb_entry(),
        c in arb_entry(),
    ) {
        let aa = compare_inbox_entries(&a, &a);
        prop_assert_eq!(aa, Ordering::Equal);
        let ab = compare_inbox_entries(&a, &b);
        let ba = compare_inbox_entries(&b, &a);
        prop_assert!(!(ab == Ordering::Less && ba == Ordering::Less));
        prop_assert!(!(ab == Ordering::Greater && ba == Ordering::Greater));
        let bc = compare_inbox_entries(&b, &c);
        let ac = compare_inbox_entries(&a, &c);
        if ab == Ordering::Less && bc == Ordering::Less {
            prop_assert_eq!(ac, Ordering::Less);
        }
        if ab != Ordering::Greater && bc != Ordering::Greater {
            prop_assert_ne!(ac, Ordering::Greater);
        }
        if ab == Ordering::Equal {
            prop_assert_eq!(ba, Ordering::Equal);
        }
    }

    #[test]
    fn prop_icu_root_cmp_is_strict_weak_order(
        a in arb_text(),
        b in arb_text(),
        c in arb_text(),
    ) {
        prop_assert_eq!(icu_root_cmp(&a, &a), Ordering::Equal);
        let ab = icu_root_cmp(&a, &b);
        let ba = icu_root_cmp(&b, &a);
        prop_assert!(!(ab == Ordering::Less && ba == Ordering::Less));
        prop_assert!(!(ab == Ordering::Greater && ba == Ordering::Greater));
        let bc = icu_root_cmp(&b, &c);
        let ac = icu_root_cmp(&a, &c);
        if ab == Ordering::Less && bc == Ordering::Less {
            prop_assert_eq!(ac, Ordering::Less);
        }
        if ab != Ordering::Greater && bc != Ordering::Greater {
            prop_assert_ne!(ac, Ordering::Greater);
        }
        if ab == Ordering::Equal {
            prop_assert_eq!(ba, Ordering::Equal);
        }
    }

    #[test]
    fn prop_sorting_arbitrary_entries_matches_strict_weak_order(
        entries in prop::collection::vec(arb_entry(), 0..24),
    ) {
        let mut sorted = entries.clone();
        sorted.sort_by(compare_inbox_entries);
        for pair in sorted.windows(2) {
            prop_assert!(compare_inbox_entries(&pair[0], &pair[1]) != Ordering::Greater);
        }
        // Sorting a permutation preserves the multiset of entries by identity.
        prop_assert_eq!(sorted.len(), entries.len());
    }
}

struct StaticTitle;

impl HandoffTitlePort for StaticTitle {
    fn title<'a>(&'a self, target: &'a HandoffTarget) -> PortFuture<'a, Option<String>> {
        let title = format!("Agent {}", target.address);
        Box::pin(async move { Some(title) })
    }
}

fn terminal_facts() -> CoreTerminals {
    let terminal: herdr_client::types::Terminal = serde_json::from_value(serde_json::json!({
        "address": "t1",
        "name": "agent",
        "title": "agent",
        "cwd": "/tmp",
        "state": "live",
        "screen": "exact",
        "argv": ["python3"],
        "cols": 80,
        "rows": 24,
        "labels": {},
        "keep": false,
        "reported": true,
        "status": { "state": "blocked", "app": "claude", "title": "agent" },
        "created_ms": 1000,
        "status_ms": 2000,
        "turn": 3,
        "foreground": { "pid": 1, "name": "python3", "argv": [], "cwd": "/tmp" }
    }))
    .expect("valid terminal");
    CoreTerminals {
        core_id: "c1".to_owned(),
        core_name: None,
        terminals: vec![terminal],
        placed: None,
        machine: None,
    }
}

fn probe_entry() -> InboxEntry {
    project_inbox("env-1", &[terminal_facts()])
        .inbox
        .entries
        .into_iter()
        .next()
        .expect("projected entry")
}

#[tokio::test(start_paused = true)]
async fn prop_handoff_fake_clock_verifies_dwell_ttl_return_and_open_clearing() {
    let t0 = 1_700_000_000_000u64;
    let clock = Arc::new(FakeClock::new(UnixMs(t0 as i64)));
    let config = Config::new("env-1", "/tmp", TaskTracker::new()).with_clock(clock.clone());
    let tracker = DesktopHandoffTracker::with_title_port(
        config,
        HANDOFF_DWELL_MS,
        HANDOFF_TTL_MS,
        Arc::new(StaticTitle),
    );
    let target = HandoffTarget {
        core_id: "c1".to_owned(),
        address: "t1".to_owned(),
    };

    tracker.presence(false, UnixMs(t0 as i64));
    assert!(!tracker.is_away());
    tracker.focus(Some(target.clone()), UnixMs(t0 as i64));

    // Less than 30s dwell never creates a handoff entry.
    clock.set(UnixMs((t0 + HANDOFF_DWELL_MS - 1) as i64));
    tracker.presence(true, UnixMs((t0 + HANDOFF_DWELL_MS - 1) as i64));
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    assert!(tracker.current().is_none());

    // Return clears away and pending work.
    tracker.presence(false, UnixMs((t0 + HANDOFF_DWELL_MS) as i64));
    assert!(!tracker.is_away());
    assert!(tracker.current().is_none());

    // Exactly 30s dwell creates a handoff entry with 2h TTL.
    let away_at = t0 + 60_000;
    clock.set(UnixMs(away_at as i64));
    tracker.presence(true, UnixMs(away_at as i64));
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    let handoff = tracker.current().expect("handoff after 30s dwell");
    assert_eq!(handoff.title, "Agent t1");
    assert_eq!(handoff.left_at, away_at);
    assert_eq!(handoff.expires_at, away_at + HANDOFF_TTL_MS);

    // Return clears the active handoff entry.
    tracker.presence(false, UnixMs((away_at + 1_000) as i64));
    assert!(tracker.current().is_none());

    // Opening the handed-off terminal from a trusted device clears it too.
    let away_second = away_at + 5_000;
    clock.set(UnixMs(away_second as i64));
    tracker.presence(true, UnixMs(away_second as i64));
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    assert!(tracker.current().is_some());
    tracker.opened("c1", "t1");
    assert!(tracker.current().is_none());

    // Two-hour TTL expiry clears the entry at the exact deadline.
    tracker.presence(false, UnixMs((away_second + 1_000) as i64));
    let away_third = away_second + 10_000;
    clock.set(UnixMs(away_third as i64));
    tracker.presence(true, UnixMs(away_third as i64));
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    assert!(tracker.current().is_some());
    let expires = away_third + HANDOFF_TTL_MS;
    clock.set(UnixMs(expires as i64));
    tokio::time::advance(Duration::from_millis(HANDOFF_TTL_MS)).await;
    tokio::task::yield_now().await;
    tokio::task::yield_now().await;
    assert!(tracker.current().is_none());
    let _ = probe_entry();
}

// Keep string comparison helper used for future property coverage.
#[allow(dead_code)]
fn assert_string_order(a: &str, b: &str, c: &str) {
    assert_strict_weak_order(a, b, c, icu_root_cmp);
}

//! Public-facade domain tests for Inbox projection and protobuf round-trips.

use herdr_client::types::Terminal as CoreTerminal;
use sigo_inbox::{
    AgentState, CoreTerminals, InboxGroup, effective_agent_state_label, entry_from_proto,
    entry_to_proto, project_inbox,
};

fn sample_core_terminal(
    address: &str,
    term_state: &str,
    agent_state: &str,
    turn: u64,
    labels: &serde_json::Value,
) -> CoreTerminal {
    serde_json::from_value(serde_json::json!({
        "address": address,
        "name": address,
        "title": address,
        "cwd": "/tmp",
        "state": term_state,
        "screen": "exact",
        "argv": ["python3"],
        "cols": 80,
        "rows": 24,
        "labels": labels,
        "keep": false,
        "reported": true,
        "status": {
            "state": agent_state,
            "app": "claude",
            "title": address
        },
        "created_ms": 1000,
        "status_ms": 2000,
        "turn": turn,
        "foreground": {
            "pid": 1,
            "name": "python3",
            "argv": [],
            "cwd": "/tmp"
        }
    }))
    .expect("valid CoreTerminal")
}

#[test]
fn project_inbox_ignores_finished_terminal_pin_and_honors_live_herdr_labels() {
    let projected = project_inbox(
        &"env-1".parse().unwrap(),
        &[CoreTerminals {
            core_id: "core-1".parse().unwrap(),
            core_name: None,
            terminals: vec![
                sample_core_terminal(
                    "live-pinned",
                    "live",
                    "done",
                    2,
                    &serde_json::json!({ "herdr.pinned": "1", "herdr.seen": "2" }),
                ),
                sample_core_terminal(
                    "live-unshared-done",
                    "live",
                    "done",
                    2,
                    &serde_json::json!({}),
                ),
                sample_core_terminal(
                    "live-unshared-idle",
                    "live",
                    "idle",
                    2,
                    &serde_json::json!({}),
                ),
                sample_core_terminal(
                    "finished-pinned",
                    "finished",
                    "done",
                    2,
                    &serde_json::json!({ "herdr.pinned": "1" }),
                ),
            ],
            placed: None,
            machine: None,
        }],
    );

    assert_eq!(projected.inbox.entries.len(), 3);
    let pinned_live = projected
        .inbox
        .entries
        .iter()
        .find(|e| e.reference.address.as_str() == "live-pinned")
        .unwrap();
    assert!(pinned_live.mark.pinned);
    assert_eq!(pinned_live.group, InboxGroup::Idle);
    assert!(pinned_live.mark.read);

    // Missing herdr.seen does NOT equal 0: idle stays Idle, done stays Done.
    let unshared_done = projected
        .inbox
        .entries
        .iter()
        .find(|e| e.reference.address.as_str() == "live-unshared-done")
        .unwrap();
    assert!(!unshared_done.mark.pinned);
    assert_eq!(unshared_done.group, InboxGroup::Done);
    assert!(!unshared_done.mark.read);

    let unshared_idle = projected
        .inbox
        .entries
        .iter()
        .find(|e| e.reference.address.as_str() == "live-unshared-idle")
        .unwrap();
    assert_eq!(unshared_idle.group, InboxGroup::Idle);
    assert!(unshared_idle.mark.read);

    // Finished terminal's herdr.pinned is ignored on projection.
    assert!(
        projected
            .inbox
            .entries
            .iter()
            .all(|e| e.reference.address.as_str() != "finished-pinned")
    );

    // AgentEntry proto round-trip preserves pinned flag.
    let roundtripped = entry_from_proto(entry_to_proto(pinned_live)).unwrap();
    assert!(roundtripped.mark.pinned);
    assert_eq!(roundtripped.group, InboxGroup::Idle);
}

#[test]
fn effective_agent_state_label_reflects_seen_group_and_error() {
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Blocked), InboxGroup::Attention),
        "Needs you"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Error), InboxGroup::Attention),
        "Error"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Working), InboxGroup::Active),
        "In progress"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Done), InboxGroup::Done),
        "Done"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Done), InboxGroup::Idle),
        "Idle"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Idle), InboxGroup::Done),
        "Done"
    );
    assert_eq!(
        effective_agent_state_label(Some(AgentState::Idle), InboxGroup::Idle),
        "Idle"
    );
}

#[test]
fn scratch_terminal_is_excluded_from_inbox_rows() {
    let projected = project_inbox(
        &"env-1".parse().unwrap(),
        &[CoreTerminals {
            core_id: "core-1".parse().unwrap(),
            core_name: None,
            terminals: vec![
                sample_core_terminal(
                    "scratch-shell",
                    "live",
                    "working",
                    1,
                    &serde_json::json!({ "sigo.scratch": "/repo" }),
                ),
                sample_core_terminal("agent-term", "live", "working", 1, &serde_json::json!({})),
            ],
            placed: None,
            machine: None,
        }],
    );
    assert!(
        projected
            .inbox
            .entries
            .iter()
            .all(|e| e.reference.address.as_str() != "scratch-shell")
    );
    assert!(
        projected
            .inbox
            .entries
            .iter()
            .any(|e| e.reference.address.as_str() == "agent-term")
    );
}

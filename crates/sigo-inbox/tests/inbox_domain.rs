//! Public-facade domain tests for Inbox projection and protobuf round-trips.

use herdr_client::types::Terminal as CoreTerminal;
use sigo_inbox::{
    AgentState, CoreTerminals, HeldTerminal, InboxEntry, InboxGroup, InboxLoan,
    effective_agent_state_label, entry_from_proto, entry_to_proto, project_inbox,
    project_lent_inbox,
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

/// The entry of an agent in `state` whose terminal is lent.
fn lent_entry(state: &str, bot_answers: bool, asks_person: bool) -> InboxEntry {
    let core = CoreTerminals {
        core_id: "core-1".parse().unwrap(),
        core_name: None,
        terminals: vec![sample_core_terminal(
            "agent-term",
            "live",
            state,
            1,
            &serde_json::json!({}),
        )],
        placed: None,
        machine: None,
    };
    let held = HeldTerminal {
        core_id: "core-1".parse().unwrap(),
        address: "agent-term".parse().unwrap(),
        loan: InboxLoan {
            bot_id: "bot-1".parse().unwrap(),
            bot_name: "Iris".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            task_id: "t1".parse().unwrap(),
            since: 1,
            answering: false,
        },
        bot_answers,
        asks_person,
    };
    let mut entries = project_lent_inbox(&"env-1".parse().unwrap(), &[core], &[held])
        .inbox
        .entries;
    assert_eq!(entries.len(), 1);
    entries.remove(0)
}

#[test]
fn a_request_in_a_lent_terminal_needs_the_person_only_when_the_bot_passes_it_on() {
    let judged = lent_entry("blocked", true, false);
    assert_eq!(judged.state, Some(AgentState::Working));
    assert_eq!(judged.group, InboxGroup::Active);
    assert_eq!(judged.request, None, "nobody can answer it from the row");
    assert!(judged.loan.unwrap().answering);

    // Passed on, or no Bot is there to answer.
    for (bot_answers, asks_person) in [(true, true), (false, false)] {
        let passed_on = lent_entry("blocked", bot_answers, asks_person);
        assert_eq!(passed_on.state, Some(AgentState::Blocked));
        assert_eq!(passed_on.group, InboxGroup::Attention);
        let loan = passed_on.loan.unwrap();
        assert_eq!((loan.bot_name.as_str(), loan.answering), ("Iris", false));
    }
}

#[test]
fn a_finished_turn_in_a_lent_terminal_is_the_bots_to_read() {
    for state in ["done", "idle"] {
        let ended = lent_entry(state, true, false);
        assert_eq!(ended.state, Some(AgentState::Idle));
        assert_eq!(ended.group, InboxGroup::Idle);
        assert!(ended.mark.read && ended.loan.is_some());
    }
    let working = lent_entry("working", true, false);
    assert_eq!(working.state, Some(AgentState::Working));
    assert!(!working.loan.unwrap().answering);
}

#[test]
fn inbox_strips_antigravity_title_prefixes_and_falls_back_from_unnamed_status_title() {
    let agy = |address: &str, title: &str, status_title: Option<&str>, prompt: Option<&str>| {
        let mut status = serde_json::json!({
            "state": "idle",
            "app": "antigravity"
        });
        if let Some(st) = status_title {
            status["title"] = serde_json::json!(st);
        }
        let labels = match prompt {
            Some(p) => serde_json::json!({ "sigo.prompt": p }),
            None => serde_json::json!({}),
        };
        serde_json::from_value::<CoreTerminal>(serde_json::json!({
            "address": address,
            "name": null,
            "title": title,
            "cwd": "/tmp",
            "state": "live",
            "screen": "exact",
            "argv": ["agy"],
            "cols": 80,
            "rows": 24,
            "labels": labels,
            "keep": false,
            "reported": true,
            "status": status,
            "created_ms": 1000,
            "status_ms": 2000,
            "turn": 1,
            "foreground": {
                "pid": 1,
                "name": "agy",
                "argv": ["agy"],
                "cwd": "/tmp"
            }
        }))
        .expect("valid CoreTerminal")
    };

    let projected = project_inbox(
        &"env-1".parse().unwrap(),
        &[CoreTerminals {
            core_id: "core-1".parse().unwrap(),
            core_name: None,
            terminals: vec![
                agy(
                    "t1",
                    "Antigravity CLI · Test question tool multiple choice",
                    None,
                    Some("First prompt"),
                ),
                agy(
                    "t2",
                    "⚑ 1 needs you · Antigravity CLI · Fix mobile title",
                    None,
                    Some("First prompt"),
                ),
                agy(
                    "t3",
                    "Antigravity",
                    Some("Antigravity CLI · Status summary"),
                    Some("First prompt"),
                ),
                agy(
                    "t4",
                    "⚑ 1 needs you · Antigravity CLI",
                    Some("Antigravity"),
                    Some("First prompt"),
                ),
            ],
            placed: None,
            machine: None,
        }],
    );

    let title_of = |addr: &str| {
        projected
            .inbox
            .entries
            .iter()
            .find(|e| e.reference.address.as_str() == addr)
            .map(|e| e.title.as_str())
    };
    assert_eq!(title_of("t1"), Some("Test question tool multiple choice"));
    assert_eq!(title_of("t2"), Some("Fix mobile title"));
    assert_eq!(title_of("t3"), Some("Status summary"));
    assert_eq!(title_of("t4"), Some("First prompt"));
}

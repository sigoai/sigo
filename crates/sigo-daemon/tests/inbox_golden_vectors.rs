//! Replays 100% of `packages/golden-vectors/vectors/inbox/inbox.json` against the Rust Inbox
//! grouping, sorting, arrangement, next-attention, and snooze partitioning logic.

use std::path::PathBuf;

use serde::Deserialize;
use sigo_daemon::agents::inbox::{
    AgentState, InboxEntry, InboxGroup, TerminalReference, arrange_inbox, compare_inbox_entries,
    inbox_group_of, next_attention, partition_snoozed,
};

#[derive(Deserialize)]
struct InboxVectors {
    groups: Vec<GroupCase>,
    sort: SortCase,
    #[serde(rename = "localeTieBreak")]
    locale_tie_break: SortCase,
    arrangements: Vec<ArrangementCase>,
    #[serde(rename = "nextAttention")]
    next_attention: NextAttentionCase,
    snoozed: SnoozedCase,
}

#[derive(Deserialize)]
struct GroupCase {
    state: Option<AgentState>,
    turn: u64,
    seen: Option<u64>,
    group: InboxGroup,
}

#[derive(Deserialize)]
struct SortCase {
    entries: Vec<InboxEntry>,
    order: Vec<String>,
}

#[derive(Deserialize)]
struct ArrangementCase {
    name: String,
    entries: Vec<InboxEntry>,
    sections: Vec<ExpectedSection>,
}

#[derive(Deserialize)]
struct ExpectedSection {
    group: InboxGroup,
    rows: Vec<ExpectedRow>,
}

#[derive(Deserialize)]
struct ExpectedRow {
    entry: String,
    helpers: Vec<ExpectedHelper>,
}

#[derive(Deserialize)]
struct ExpectedHelper {
    entry: String,
    group: InboxGroup,
    depth: usize,
}

#[derive(Deserialize)]
struct NextAttentionCase {
    arrangement: String,
    steps: Vec<NextAttentionStep>,
}

#[derive(Deserialize)]
struct NextAttentionStep {
    current: Option<String>,
    next: Option<String>,
}

#[derive(Deserialize)]
struct SnoozedCase {
    entries: Vec<InboxEntry>,
    remaining: Vec<String>,
    snoozed: Vec<String>,
}

fn entry_id(reference: &TerminalReference) -> String {
    format!("{}:{}", reference.core_id, reference.address)
}

fn normalize_legacy_json(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(terminal_id) = map.remove("terminalId") {
                map.insert("address".to_owned(), terminal_id);
            }
            if let Some(serde_json::Value::String(state)) = map.get_mut("state") {
                if state == "needs_you" {
                    *state = "blocked".to_owned();
                } else if state == "in_progress" {
                    *state = "working".to_owned();
                }
            }
            for child in map.values_mut() {
                normalize_legacy_json(child);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                normalize_legacy_json(item);
            }
        }
        _ => {}
    }
}

fn load_vectors() -> InboxVectors {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/golden-vectors/vectors/inbox/inbox.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
    let mut json: serde_json::Value =
        serde_json::from_str(&raw).expect("parse inbox golden vectors json");
    normalize_legacy_json(&mut json);
    serde_json::from_value(json).expect("parse inbox golden vectors")
}

#[test]
fn replays_all_inbox_golden_vectors() {
    let vectors = load_vectors();

    // 1. State-to-group mapping
    for (idx, case) in vectors.groups.iter().enumerate() {
        assert_eq!(
            inbox_group_of(case.state, case.turn, case.seen),
            case.group,
            "groups[{idx}] mismatch for state={:?} turn={} seen={:?}",
            case.state,
            case.turn,
            case.seen
        );
    }

    // 2. Primary sort order
    let mut sorted = vectors.sort.entries.clone();
    sorted.sort_by(compare_inbox_entries);
    let actual_sort: Vec<String> = sorted.iter().map(|e| entry_id(&e.reference)).collect();
    assert_eq!(actual_sort, vectors.sort.order, "sort order mismatch");

    // 3. ICU root collation tie-breaking
    let mut tied = vectors.locale_tie_break.entries.clone();
    tied.sort_by(compare_inbox_entries);
    let actual_tied: Vec<String> = tied.iter().map(|e| entry_id(&e.reference)).collect();
    assert_eq!(
        actual_tied, vectors.locale_tie_break.order,
        "localeTieBreak order mismatch"
    );

    // 4. Section arrangements (helpers escalation, orphans, cross-core parents)
    for case in &vectors.arrangements {
        let sections = arrange_inbox(&case.entries);
        assert_eq!(
            sections.len(),
            case.sections.len(),
            "arrangement {} section count",
            case.name
        );
        for (actual_sec, expected_sec) in sections.iter().zip(&case.sections) {
            assert_eq!(
                actual_sec.group, expected_sec.group,
                "arrangement {} group",
                case.name
            );
            assert_eq!(
                actual_sec.rows.len(),
                expected_sec.rows.len(),
                "arrangement {} group {:?} row count",
                case.name,
                actual_sec.group
            );
            for (actual_row, expected_row) in actual_sec.rows.iter().zip(&expected_sec.rows) {
                assert_eq!(
                    entry_id(&actual_row.entry.reference),
                    expected_row.entry,
                    "arrangement {} row entry",
                    case.name
                );
                assert_eq!(
                    actual_row.helpers.len(),
                    expected_row.helpers.len(),
                    "arrangement {} helpers count for {}",
                    case.name,
                    expected_row.entry
                );
                for (actual_h, expected_h) in actual_row.helpers.iter().zip(&expected_row.helpers) {
                    assert_eq!(entry_id(&actual_h.entry.reference), expected_h.entry);
                    assert_eq!(actual_h.entry.group, expected_h.group);
                    assert_eq!(actual_h.depth, expected_h.depth);
                }
            }
        }
    }

    // 5. Next attention cycling
    let target_case = vectors
        .arrangements
        .iter()
        .find(|a| a.name == vectors.next_attention.arrangement)
        .expect("find nextAttention arrangement");
    let arranged = arrange_inbox(&target_case.entries);
    for step in &vectors.next_attention.steps {
        let current = step.current.as_deref().map(|id| {
            let (core_id, address) = id.split_once(':').unwrap();
            TerminalReference {
                environment_id: "env-1".to_owned(),
                core_id: core_id.to_owned(),
                address: address.to_owned(),
            }
        });
        let actual = next_attention(&arranged, current.as_ref()).map(|e| entry_id(&e.reference));
        assert_eq!(
            actual, step.next,
            "nextAttention step for current={:?}",
            step.current
        );
    }

    // 6. Snooze partitioning
    let (remaining, snoozed) = partition_snoozed(&vectors.snoozed.entries);
    let actual_remaining: Vec<String> = remaining.iter().map(|e| entry_id(&e.reference)).collect();
    let actual_snoozed: Vec<String> = snoozed.iter().map(|e| entry_id(&e.reference)).collect();
    assert_eq!(actual_remaining, vectors.snoozed.remaining);
    assert_eq!(actual_snoozed, vectors.snoozed.snoozed);
}

//! The checklist as the Web reads it too: the agent answers the items that Rust read, and the page
//! compares them with the ones that TypeScript reads.

use std::path::PathBuf;

use serde::Deserialize;
use sigo_tasks::TaskDescription;

#[derive(Deserialize)]
struct Case {
    name: String,
    description: String,
    items: Vec<String>,
}

#[test]
fn a_checklist_is_read_as_in_the_shared_cases() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/checklists.json");
    let cases: Vec<Case> =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).expect("shared fixture");
    assert!(cases.len() >= 5);
    for case in cases {
        let description = TaskDescription::try_from(case.description.as_str()).unwrap();
        assert_eq!(description.items(), case.items, "{}", case.name);
    }
}

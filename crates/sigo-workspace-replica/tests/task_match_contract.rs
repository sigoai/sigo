//! The rule for finding a Task by text against the cases that it shares with TypeScript.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::json;
use sigo_workspace_replica::*;

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    query: String,
    task: CaseTask,
    circle: Option<String>,
}

#[derive(Deserialize)]
struct CaseTask {
    title: String,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    description: String,
    /// Absent on a Task that has no number yet.
    identifier: Option<String>,
}

fn row(identifier: Option<&str>, title: &str, description: &str, labels: &[TaskLabel]) -> TaskRow {
    let label_ids: Vec<&str> = labels.iter().map(|label| label.id.as_str()).collect();
    serde_json::from_value(json!({
        "id": "task", "number": null, "identifier": identifier, "title": title,
        "statusId": "status_planned", "priority": "none", "assignee": null, "dueDate": null,
        "descriptionMarkdown": description, "descriptionSource": "client", "projectId": null,
        "outcomeId": null, "parentTaskId": null, "subTaskOrderKey": null, "manualOrderKey": "aV",
        "labelIds": label_ids, "createdBy": "acct-1", "createdAt": 1, "updatedAt": 1,
        "deletedAt": null, "deletedBy": null
    }))
    .unwrap()
}

fn label(id: &str, name: &str, merged: Option<&str>, deleted: Option<i64>) -> TaskLabel {
    TaskLabel {
        id: id.parse().unwrap(),
        name: name.to_owned(),
        archived_at: None,
        deleted_at: deleted,
        merged_into_id: merged.map(|id| id.parse().unwrap()),
    }
}

#[test]
fn the_rule_passes_the_shared_cases() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/match-tasks.json");
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).expect("shared fixture");
    assert!(fixture.cases.len() >= 24);
    for Case {
        name,
        query,
        task,
        circle,
    } in fixture.cases
    {
        let labels: Vec<TaskLabel> = (0..)
            .zip(&task.labels)
            .map(|(id, name)| label(&format!("label-{id}"), name, None, None))
            .collect();
        let task = row(
            task.identifier.as_deref(),
            &task.title,
            &task.description,
            &labels,
        );
        let query = TaskQuery::parse(&query).expect("a query with words");
        let found = query.find(&task, &labels).map(|circle| match circle {
            TaskMatchCircle::Primary => "primary",
            TaskMatchCircle::Description => "description",
        });
        assert_eq!(found, circle.as_deref(), "{name}");
    }
}

#[test]
fn a_query_without_a_word_asks_for_nothing() {
    assert_eq!(TaskQuery::parse(" \u{3000}\t"), None);
}

#[test]
fn a_merged_label_is_found_by_the_one_it_went_into() {
    let labels = [
        label("old", "Defect", Some("bug"), None),
        label("bug", "Bug", None, None),
        label("gone", "Webhook", None, Some(1)),
    ];
    let task = row(None, "Slow", "", &[labels[0].clone(), labels[2].clone()]);
    let find = |text| TaskQuery::parse(text).unwrap().find(&task, &labels);
    assert_eq!(find("slow bug"), Some(TaskMatchCircle::Primary));
    assert_eq!(find("defect"), None);
    assert_eq!(find("webhook"), None);
}

#[test]
fn the_list_finds_labels_and_descriptions() {
    let labels = vec![label("bug", "Bug", None, None)];
    let mut listed = row(None, "Slow", "", &labels);
    listed.id = "listed".parse().unwrap();
    let mut described = row(None, "Slow", "A bug.", &[]);
    described.id = "described".parse().unwrap();
    let mut other = row(None, "Slow", "", &[]);
    other.id = "other".parse().unwrap();
    let mut table = TaskTable {
        tasks: vec![listed, described, other],
        statuses: Vec::new(),
        labels,
        relations: Vec::new(),
    };
    let filters = TaskFilters {
        search: Some("bug slow".to_owned()),
        ..TaskFilters::default()
    };
    let (found, _) = table.list(&filters, &"acct-1".parse().unwrap());
    let mut ids: Vec<&str> = found.iter().map(|task| task.id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["described", "listed"]);
}

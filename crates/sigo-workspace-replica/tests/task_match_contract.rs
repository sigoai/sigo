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

/// The IDs that the list shows, and how many Tasks it finds only in a description.
fn listed(table: &mut TaskTable, filters: &TaskFilters) -> (Vec<String>, Option<u32>) {
    let listing = table.list(filters, &"acct-1".parse().unwrap());
    let mut ids: Vec<String> = listing
        .tasks
        .iter()
        .map(|task| task.id.to_string())
        .collect();
    ids.sort_unstable();
    (ids, listing.description_count)
}

fn search(text: &str, descriptions: bool) -> TaskFilters {
    TaskFilters {
        search: Some(TaskSearch {
            text: text.to_owned(),
            descriptions,
        }),
        ..TaskFilters::default()
    }
}

/// `listed` has the word in a label, `described` only in its description, and `other` nowhere.
fn table() -> TaskTable {
    let labels = vec![label("bug", "Bug", None, None)];
    let named = |id: &str, description, labels: &[TaskLabel]| {
        let mut task = row(None, "Slow", description, labels);
        task.id = id.parse().unwrap();
        task
    };
    TaskTable {
        tasks: vec![
            named("listed", "", &labels),
            named("described", "A bug.", &[]),
            named("other", "", &[]),
        ],
        statuses: Vec::new(),
        labels,
        relations: Vec::new(),
    }
}

#[test]
fn a_search_counts_descriptions_and_lists_them_when_asked() {
    let mut table = table();
    let narrow = listed(&mut table, &search("bug slow", false));
    assert_eq!(narrow, (vec!["listed".to_owned()], Some(1)));
    let wide = listed(&mut table, &search("bug slow", true));
    let both = vec!["described".to_owned(), "listed".to_owned()];
    assert_eq!(wide, (both, Some(1)));
    assert_eq!(
        listed(&mut table, &search("absent", false)),
        (vec![], Some(0))
    );
    let (all, count) = listed(&mut table, &TaskFilters::default());
    assert_eq!((all.len(), count), (3, None));
}

#[test]
fn the_other_filters_hold_for_the_count_too() {
    let mut table = table();
    // A second Task of each kind, which the filters in the loop leave out.
    let twins: Vec<TaskRow> = table.tasks[..2]
        .iter()
        .map(|task| TaskRow {
            id: format!("{}-twin", task.id).parse().unwrap(),
            ..task.clone()
        })
        .collect();
    let extra = label("extra", "Extra", None, None);
    for task in &mut table.tasks {
        task.label_ids.push(extra.id.clone());
        task.parent_task_id = Some("parent".parse().unwrap());
        task.status_id = "status_backlog".parse().unwrap();
        task.priority = TaskPriority::High;
    }
    table.labels.push(extra);
    table.tasks.extend(twins);

    assert_eq!(listed(&mut table, &search("bug", false)).1, Some(2));
    let only = |change: fn(&mut TaskFilters)| {
        let mut filters = search("bug", false);
        change(&mut filters);
        filters
    };
    for (name, filters) in [
        ("label", only(|it| it.label = Some("extra".to_owned()))),
        ("parent", only(|it| it.parent = "parent".parse().ok())),
        ("status", only(|it| it.status = Some("Backlog".to_owned()))),
        (
            "priority",
            only(|it| it.priority = Some(TaskPriority::High)),
        ),
    ] {
        let found = listed(&mut table, &filters);
        assert_eq!(found, (vec!["listed".to_owned()], Some(1)), "{name}");
    }
    // New work is what is not in the backlog, so this one leaves the twins.
    let ready = listed(&mut table, &only(|it| it.ready = true));
    assert_eq!(ready, (vec!["listed-twin".to_owned()], Some(1)));
}

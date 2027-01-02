use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use sigo_workspace_replica::{
    TaskFilters, TaskRow, TaskStatusCategory, TaskStatusRole, TaskStatusRow, default_task_statuses,
    find_task_status_by_name, resolve_task_status, select_task_rows, status_from_proto,
    status_to_proto, suggest_task_statuses, task_status_for_role, task_status_name_key,
    task_status_names_similar,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolutionFixture {
    statuses: Vec<TaskStatusRow>,
    cases: Vec<ResolutionCase>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolutionCase {
    status_id: String,
    resolved_id: Option<String>,
}

#[test]
fn resolves_shared_status_fixture_cases() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/resolve-task-statuses.json");
    let raw = fs::read_to_string(&path).expect("read shared status fixture");
    let fixture: ResolutionFixture =
        serde_json::from_str(&raw).expect("parse shared status fixture");

    for case in &fixture.cases {
        let resolved = resolve_task_status(&case.status_id.parse().unwrap(), &fixture.statuses);
        assert_eq!(
            resolved.map(|status| status.id.as_str()),
            case.resolved_id.as_deref(),
            "status {} resolved unexpectedly",
            case.status_id
        );
    }

    let planned = fixture
        .statuses
        .iter()
        .find(|status| status.id == "status_planned".parse().unwrap())
        .expect("planned fixture status");
    assert_eq!(planned.name_key, "todo");
    assert_eq!(planned.color, "label-gray");
    assert_eq!(planned.roles, vec![TaskStatusRole::NewTask]);

    let staging = fixture
        .statuses
        .iter()
        .find(|status| status.id == "status_staging".parse().unwrap())
        .expect("staging fixture status");
    assert_eq!(staging.description, "Ready for QA");
    assert_eq!(staging.color, "label-teal");
    assert_eq!(staging.roles, Vec::<TaskStatusRole>::new());
    assert_eq!(staging.category, TaskStatusCategory::Started);
}

#[test]
fn status_name_key_normalizes_like_shared_contract() {
    assert_eq!(task_status_name_key("  Ｉｎ　 Progress  "), "in progress");
    assert_eq!(task_status_name_key("  Done  "), "done");
    assert_eq!(task_status_name_key("Straße"), "strasse");
}

#[test]
fn merged_and_deleted_status_names_resolve_to_live_receivers() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/resolve-task-statuses.json");
    let raw = fs::read_to_string(&path).expect("read shared status fixture");
    let fixture: ResolutionFixture =
        serde_json::from_str(&raw).expect("parse shared status fixture");

    for (query, expected_id) in [
        ("Staging", "status_staging"),
        ("  ＳＴＡＧＩＮＧ  ", "status_staging"),
        ("Staging alias", "status_staging"),
        ("Old staging alias", "status_staging"),
        ("Deleted planned", "status_planned"),
        ("status_old_alias", "status_staging"),
        ("status_deleted", "status_planned"),
    ] {
        let resolved = find_task_status_by_name(query, &fixture.statuses)
            .unwrap_or_else(|| panic!("status {query} should resolve"));
        assert_eq!(
            resolved.id,
            expected_id.parse().unwrap(),
            "status {query} resolved unexpectedly"
        );
    }
    assert!(find_task_status_by_name("Stagingg", &fixture.statuses).is_none());
    assert!(find_task_status_by_name("Deleted orphan", &fixture.statuses).is_none());
}

#[test]
fn misspelled_status_names_suggest_closest_live_statuses_with_descriptions() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/resolve-task-statuses.json");
    let raw = fs::read_to_string(&path).expect("read shared status fixture");
    let fixture: ResolutionFixture =
        serde_json::from_str(&raw).expect("parse shared status fixture");

    let suggestions = suggest_task_statuses("Stagin", &fixture.statuses, 3);
    assert_eq!(suggestions[0].id, "status_staging".parse().unwrap());
    assert_eq!(suggestions[0].name, "Staging");
    assert_eq!(suggestions[0].description, "Ready for QA");

    let suggestions = suggest_task_statuses("In reveiw", &fixture.statuses, 3);
    assert_eq!(suggestions[0].id, "status_in_review".parse().unwrap());
    assert!(
        suggestions
            .iter()
            .all(|status| status.deleted_at.is_none() && status.merged_into_id.is_none()),
        "suggestions must be live statuses only"
    );
}

#[test]
fn accepted_role_resolves_to_renamed_live_status() {
    let mut statuses = default_task_statuses();
    let accepted = statuses
        .iter_mut()
        .find(|status| status.id == "status_accepted".parse().unwrap())
        .expect("accepted status");
    accepted.name = "Shipped".to_owned();
    accepted.name_key = "shipped".to_owned();
    accepted.description = "Work is finished".to_owned();
    accepted.position = 1;
    let mut closed = accepted.clone();
    closed.id = "status_closed".parse().unwrap();
    closed.name = "Closed".to_owned();
    closed.name_key = "closed".to_owned();
    closed.roles.clear();
    closed.color = "label-teal".to_owned();
    closed.position = 0;
    statuses.push(closed);

    let target =
        task_status_for_role(&statuses, TaskStatusRole::Accepted).expect("accepted role holder");
    assert_eq!(target.id, "status_accepted".parse().unwrap());
    assert_eq!(target.name, "Shipped");
}

#[test]
fn task_list_filter_and_grouping_resolve_merged_status_names() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/resolve-task-statuses.json");
    let raw = fs::read_to_string(&path).expect("read shared status fixture");
    let fixture: ResolutionFixture =
        serde_json::from_str(&raw).expect("parse shared status fixture");
    let make_task = |id: &str, status_id: &str| -> TaskRow {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "number": 1,
            "identifier": "PAY-1",
            "title": id,
            "statusId": status_id,
            "priority": "none",
            "assignee": null,
            "dueDate": null,
            "descriptionMarkdown": "",
            "descriptionSource": "client",
            "projectId": null,
            "outcomeId": null,
            "parentTaskId": null,
            "subTaskOrderKey": null,
            "manualOrderKey": "aV",
            "createdBy": "acct-1",
            "createdAt": 1,
            "updatedAt": 1,
            "deletedAt": null,
            "deletedBy": null
        }))
        .expect("task row")
    };
    let tasks = vec![
        make_task("merged", "status_old_alias"),
        make_task("direct", "status_staging"),
        make_task("planned", "status_planned"),
    ];

    let staging = select_task_rows(
        tasks.clone(),
        &fixture.statuses,
        &[],
        &TaskFilters {
            status: Some("Old staging alias".to_owned()),
            ..TaskFilters::default()
        },
        &"acct-1".parse().unwrap(),
    )
    .tasks;
    let mut ids: Vec<&str> = staging.iter().map(|task| task.id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec!["direct", "merged"]);

    let planned = select_task_rows(
        tasks,
        &fixture.statuses,
        &[],
        &TaskFilters {
            status: Some("Deleted planned".to_owned()),
            ..TaskFilters::default()
        },
        &"acct-1".parse().unwrap(),
    )
    .tasks;
    assert_eq!(planned.len(), 1);
    assert_eq!(planned[0].id, "planned".parse().unwrap());
}

#[test]
fn status_names_similarity_matches_shared_label_fixture() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/similar-task-label-names.json");
    let raw = fs::read_to_string(&path).expect("read shared label similarity fixture");
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(&raw).expect("parse shared label similarity fixture");
    for case in cases {
        let left = case["left"].as_str().expect("left");
        let right = case["right"].as_str().expect("right");
        let expected = case["similar"].as_bool().expect("similar");
        assert_eq!(
            task_status_names_similar(left, right),
            expected,
            "{left} vs {right}"
        );
    }
}

#[test]
fn default_statuses_carry_roles_colors_and_proto_roundtrip() {
    let statuses = default_task_statuses();
    assert_eq!(statuses.len(), 8);
    let in_progress = statuses
        .iter()
        .find(|status| status.id == "status_in_progress".parse().unwrap())
        .expect("in progress status");
    assert_eq!(in_progress.roles, vec![TaskStatusRole::WorkStarted]);
    assert_eq!(in_progress.color, "label-yellow");
    assert_eq!(
        in_progress.roles[0].allowed_categories(),
        &[TaskStatusCategory::Started]
    );

    for status in &statuses {
        let entry = status_to_proto(status);
        assert_eq!(entry.name_key, status.name_key);
        assert_eq!(entry.description, status.description);
        assert_eq!(entry.color, status.color);
        assert_eq!(entry.roles.len(), status.roles.len());
        assert_eq!(entry.has_merged_into_id, status.merged_into_id.is_some());
        assert_eq!(entry.has_deleted_at, status.deleted_at.is_some());
        assert_eq!(entry.created_by, status.created_by);
        assert_eq!(entry.updated_by, status.updated_by);
        assert_eq!(entry.created_at, status.created_at);
        assert_eq!(entry.updated_at, status.updated_at);
        assert_eq!(&status_from_proto(entry).unwrap(), status);
    }
}

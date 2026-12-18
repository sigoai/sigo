use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use sigo_workspace_replica::{
    TaskStatusCategory, TaskStatusRole, TaskStatusRow, default_task_statuses, resolve_task_status,
    status_from_proto, status_to_proto,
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
        let resolved = resolve_task_status(&case.status_id, &fixture.statuses);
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
        .find(|status| status.id == "status_planned")
        .expect("planned fixture status");
    assert_eq!(planned.name_key, "planned");
    assert_eq!(planned.color, "label-gray");
    assert_eq!(planned.roles, vec![TaskStatusRole::NewTask]);
    assert!(planned.is_default);

    let staging = fixture
        .statuses
        .iter()
        .find(|status| status.id == "status_staging")
        .expect("staging fixture status");
    assert_eq!(staging.description, "Ready for QA");
    assert_eq!(staging.color, "label-teal");
    assert!(staging.roles.is_empty());
    assert_eq!(staging.category, TaskStatusCategory::Started);
}

#[test]
fn default_statuses_carry_roles_colors_legacy_fields_and_proto_roundtrip() {
    let statuses = default_task_statuses();
    assert_eq!(statuses.len(), 8);
    let in_progress = statuses
        .iter()
        .find(|status| status.id == "status_in_progress")
        .expect("in progress status");
    assert_eq!(in_progress.roles, vec![TaskStatusRole::WorkStarted]);
    assert_eq!(in_progress.anchor.as_deref(), Some("in_progress"));
    assert!(!in_progress.is_default);
    assert_eq!(in_progress.color, "label-yellow");
    assert_eq!(
        in_progress.roles[0].allowed_categories(),
        &[TaskStatusCategory::Started]
    );

    for status in &statuses {
        assert_eq!(
            status.is_default,
            status.roles.contains(&TaskStatusRole::NewTask)
        );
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
        assert_eq!(&status_from_proto(entry), status);
    }
}

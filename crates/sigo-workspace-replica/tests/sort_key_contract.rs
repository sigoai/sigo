//! Black-box contract tests for sort keys, Document UUIDv7 links, Task moves, and outbox upgrade.

use serde_json::json;
use sigo_workspace_replica::*;
use uuid::Uuid;

fn sample_task(
    id: &str,
    parent: Option<&str>,
    sub_task_order_key: Option<&str>,
    project: Option<&str>,
) -> TaskRow {
    TaskRow {
        id: id.to_owned(),
        number: Some(1),
        identifier: Some("PAY-1".to_owned()),
        title: id.to_owned(),
        status_id: "status_planned".to_owned(),
        priority: TaskPriority::None,
        owner_id: None,
        due_date: None,
        description_markdown: String::new(),
        description_source: "client".to_owned(),
        project_id: project.map(ToOwned::to_owned),
        parent_task_id: parent.map(ToOwned::to_owned),
        sub_task_order_key: sub_task_order_key.map(ToOwned::to_owned),
        manual_order_key: "aV".to_owned(),
        label_ids: vec![],
        created_by: "acct-1".to_owned(),
        created_at: 100,
        updated_at: 100,
        deleted_at: None,
        deleted_by: None,
    }
}

#[test]
fn sort_keys_maintain_strict_lexicographical_order() {
    let first = generate_trailing_sort_key(None);
    let second = generate_trailing_sort_key(Some(&first));
    assert!(first < second, "{first} < {second}");

    let middle = generate_sort_key_between(Some(&first), Some(&second)).expect("midpoint");
    assert!(
        first < middle && middle < second,
        "{first} < {middle} < {second}"
    );

    let leading = generate_sort_key_between(None, Some(&first)).expect("leading");
    assert!(leading < first, "{leading} < {first}");
}

#[test]
fn sub_task_order_key_roundtrips_through_task_json_and_proto() {
    for task in [
        sample_task("parent", None, None, None),
        sample_task("child", Some("parent"), Some("aV"), None),
    ] {
        let value = serde_json::to_value(&task).expect("Task JSON");
        assert_eq!(value["subTaskOrderKey"], json!(task.sub_task_order_key));
        assert_eq!(value["manualOrderKey"], json!(task.manual_order_key));
        assert!(value.get("sortKey").is_none());
        let list_value =
            serde_json::to_value(TaskListRow::from(task.clone())).expect("Task list JSON");
        assert_eq!(list_value["subTaskOrderKey"], value["subTaskOrderKey"]);
        assert_eq!(list_value["manualOrderKey"], value["manualOrderKey"]);
        assert!(list_value.get("sortKey").is_none());
        let entry = task_to_proto(&task);
        assert_eq!(
            entry.has_sub_task_order_key,
            task.sub_task_order_key.is_some()
        );
        assert_eq!(task_from_proto(entry), task);
    }
}

#[test]
fn pending_manual_order_keys_are_stable_and_prepend() {
    let first = leading_manual_order_key(None);
    assert_eq!(first, "aV");
    let mut prior = first;
    for _ in 0..100 {
        let next = leading_manual_order_key(Some(&prior));
        assert!(next < prior);
        assert_eq!(next, leading_manual_order_key(Some(&prior)));
        prior = next;
    }
}

#[test]
fn uuidv7_and_document_links_match_contract() {
    let id = create_document_id_at(1_765_700_000_000);
    let parsed = Uuid::parse_str(&id).expect("valid uuid");
    assert_eq!(parsed.get_version_num(), 7);
    let short = document_short_id_from_id(&id).expect("short id");
    assert_eq!(short.len(), 12);
    assert!(id.ends_with(&short));

    assert_eq!(
        document_link_reference("Field guide", &short),
        format!("field-guide-{short}")
    );
    assert_eq!(
        document_link_reference("中文文档", &short),
        format!("document-{short}")
    );
    assert_eq!(
        document_link_reference("12345678-1234-4234-8234", "000000000001"),
        "document-12345678-1234-4234-8234-000000000001"
    );
    assert_eq!(
        parse_document_link_reference(&format!("field-guide-{short}")),
        Some(DocumentLinkLookup::ShortId(short))
    );
}

#[test]
fn preview_task_move_reorders_and_propagates_project_to_descendants() {
    let tasks = vec![
        sample_task("p1", None, None, Some("proj_1")),
        sample_task("p2", None, None, Some("proj_2")),
        sample_task("c1", Some("p1"), Some("aV"), Some("proj_1")),
        sample_task("c2", Some("p1"), Some("bV"), Some("proj_1")),
        sample_task("gc1", Some("c1"), Some("aV"), Some("proj_1")),
    ];
    let patches = preview_task_move(
        &tasks,
        &MoveTaskPositionInput {
            ids: vec!["c1".to_owned()],
            parent_task_id: Some("p2".to_owned()),
            before_task_id: None,
            keep_position_in_parent: None,
        },
        500,
    );
    let c1 = patches.get("c1").expect("c1 patch");
    assert_eq!(c1.parent_task_id, Some(Some("p2".to_owned())));
    assert_eq!(c1.project_id, Some(Some("proj_2".to_owned())));
    assert!(matches!(c1.sub_task_order_key, Some(Some(_))));
    assert_eq!(c1.updated_at, Some(500));

    let gc1 = patches.get("gc1").expect("descendant patch");
    assert_eq!(gc1.project_id, Some(Some("proj_2".to_owned())));
    assert_eq!(gc1.parent_task_id, None);
}

#[test]
fn upgrade_workspace_outbox_mutation_converts_pure_parent_edit_and_archives_multi_field() {
    let pure = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
        payload: json!({ "id": "third", "parentTaskId": null }),
    };
    assert_eq!(
        upgrade_workspace_outbox_mutation(&pure),
        UpgradedOutboxMutation::Replace(ReplicaMutation {
            mutation_id: pure.mutation_id.clone(),
            mutation_type: MOVE_TASK_MUTATION.to_owned(),
            payload: json!({
                "ids": ["third"],
                "parentTaskId": null,
                "keepPositionInParent": true,
            }),
        })
    );

    let multi = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
        payload: json!({ "id": "first", "parentTaskId": null, "title": "Keep this title" }),
    };
    assert_eq!(
        upgrade_workspace_outbox_mutation(&multi),
        UpgradedOutboxMutation::Archive
    );

    let normal = ReplicaMutation {
        mutation_id: Uuid::new_v4().to_string(),
        mutation_type: UPDATE_TASK_MUTATION.to_owned(),
        payload: json!({ "id": "first", "title": "Just title" }),
    };
    assert_eq!(
        upgrade_workspace_outbox_mutation(&normal),
        UpgradedOutboxMutation::Keep
    );
}

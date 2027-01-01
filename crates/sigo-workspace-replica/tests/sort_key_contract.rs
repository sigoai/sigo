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
        id: id.parse().unwrap(),
        number: Some(1),
        identifier: Some("PAY-1".to_owned()),
        title: id.to_owned(),
        status_id: "status_planned".parse().unwrap(),
        priority: TaskPriority::None,
        assignee: None,
        work: None,
        delivery: None,
        due_date: None,
        description_markdown: String::new(),
        description_source: "client".to_owned(),
        project_id: project.map(|id| id.parse().unwrap()),
        outcome_id: None,
        parent_task_id: parent.map(|id| id.parse().unwrap()),
        sub_task_order_key: sub_task_order_key.map(|id| id.parse().unwrap()),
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
    let mut child = sample_task("child", Some("parent"), Some("aV"), None);
    child.assignee = Some(TaskAssignee::Member {
        account_id: "acct-2".parse().unwrap(),
    });
    for task in [sample_task("parent", None, None, None), child] {
        let value = serde_json::to_value(&task).expect("Task JSON");
        assert_eq!(value["subTaskOrderKey"], json!(task.sub_task_order_key));
        assert_eq!(value["outcomeId"], json!(null));
        assert_eq!(value["manualOrderKey"], json!(task.manual_order_key));
        assert!(value.get("sortKey").is_none());
        let list_value =
            serde_json::to_value(TaskListRow::from(task.clone())).expect("Task list JSON");
        assert_eq!(list_value["subTaskOrderKey"], value["subTaskOrderKey"]);
        assert_eq!(list_value["manualOrderKey"], value["manualOrderKey"]);
        assert_eq!(list_value["assignee"], value["assignee"]);
        assert!(list_value.get("sortKey").is_none());
        let entry = task_to_proto(&task);
        assert_eq!(entry.outcome_id, None);
        assert_eq!(
            entry.has_sub_task_order_key,
            task.sub_task_order_key.is_some()
        );
        assert_eq!(task_from_proto(entry).unwrap(), task);
    }
}

#[test]
fn task_outcome_keeps_its_uuid_on_the_wire_and_rejects_invalid_ids() {
    let id = "12345678-1234-4abc-8def-123456789abc";
    let mut value = serde_json::to_value(sample_task("task", None, None, Some("project"))).unwrap();
    value["outcomeId"] = json!(id);
    let task: TaskRow = serde_json::from_value(value.clone()).unwrap();
    let entry = task_to_proto(&task);
    assert_eq!(entry.outcome_id.as_deref(), Some(id));
    let received = task_from_proto(entry.clone()).unwrap();
    assert_eq!(serde_json::to_value(&received).unwrap(), value);
    assert_eq!(
        serde_json::to_value(TaskListRow::from(received)).unwrap()["outcomeId"],
        id
    );

    value["outcomeId"] = json!("invalid");
    assert!(serde_json::from_value::<TaskRow>(value).is_err());
    let mut invalid = entry;
    invalid.outcome_id = Some("invalid".to_owned());
    assert!(task_from_proto(invalid).is_err());
}

#[test]
fn active_work_survives_replica_and_cli_transport() {
    let mut value = serde_json::to_value(sample_task("child", None, None, None)).unwrap();
    value["work"] = json!({
        "id": "start-1", "environmentId": "env-1", "environmentName": "Leen's MacBook",
        "agentName": "Claude Code", "startedAt": 123_456
    });
    let task: TaskRow = serde_json::from_value(value.clone()).unwrap();
    let received = task_from_proto(task_to_proto(&task)).unwrap();
    assert_eq!(
        serde_json::to_value(&received).unwrap()["work"],
        value["work"]
    );
    assert_eq!(
        serde_json::to_value(TaskListRow::from(received)).unwrap()["work"],
        value["work"]
    );
}

#[test]
fn work_mutations_keep_only_the_public_contract_and_confirmed_task() {
    let id = Uuid::new_v4().to_string();
    let mut mutation = ReplicaMutation {
        mutation_id: id.parse().unwrap(),
        mutation_type: "tasks.startWork".into(),
        payload: json!({"taskId": "t1", "environmentId": "env", "agentName": "Codex", "startedAt": 100}),
    };
    validate_replica_mutation(&mutation).unwrap();
    let mut confirmed = sample_task("t1", None, None, None);
    confirmed.work = Some(
        serde_json::from_value(json!({
            "id": id, "environmentId": "env", "environmentName": "Mac",
            "agentName": "Codex", "startedAt": 100
        }))
        .unwrap(),
    );
    let entry = OutboxEntry {
        recovery_generation: 1,
        workspace_id: "pay".parse().unwrap(),
        mutation: mutation.clone(),
        queued_at: 100,
        first_attempt_at: Some(101),
        ack_seq: Some(1),
        result: Some(json!({"task": confirmed})),
        error_code: None,
        finished_at: Some(102),
    };
    let rows = optimistic_task_rows(
        vec![sample_task("t1", None, None, None)],
        &[],
        &[entry],
        &"me".parse().unwrap(),
    );
    assert_eq!(rows, vec![confirmed]);
    mutation.payload["conversationId"] = json!("private");
    assert!(validate_replica_mutation(&mutation).is_err());
    mutation.mutation_type = "tasks.endWork".into();
    mutation.payload =
        json!({"taskId": "t1", "environmentId": "env", "workId": id, "outcome": "completed"});
    validate_replica_mutation(&mutation).unwrap();
    mutation.payload["summary"] = json!("private");
    assert!(validate_replica_mutation(&mutation).is_err());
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
    let short = document_short_id_from_id(&id.parse().unwrap()).expect("short id");
    assert_eq!(short.as_str().len(), 12);
    assert!(id.ends_with(short.as_str()));

    assert_eq!(
        document_link_reference("Field guide", &short),
        format!("field-guide-{short}")
    );
    assert_eq!(
        document_link_reference("中文文档", &short),
        format!("document-{short}")
    );
    assert_eq!(
        document_link_reference("12345678-1234-4234-8234", &"000000000001".to_owned().into()),
        "document-12345678-1234-4234-8234-000000000001"
    );
    assert_eq!(
        parse_document_link_reference(&format!("field-guide-{short}")),
        Some(DocumentLinkLookup::ShortId(short))
    );
}

#[test]
fn preview_task_move_reorders_and_propagates_project_to_descendants() {
    let mut destination = sample_task("p2", None, None, Some("proj_2"));
    destination.outcome_id = Some("12345678-1234-4abc-8def-123456789abc".parse().unwrap());
    let tasks = vec![
        sample_task("p1", None, None, Some("proj_1")),
        destination.clone(),
        sample_task("c1", Some("p1"), Some("aV"), Some("proj_1")),
        sample_task("c2", Some("p1"), Some("bV"), Some("proj_1")),
        sample_task("gc1", Some("c1"), Some("aV"), Some("proj_1")),
    ];
    let patches = preview_task_move(
        &tasks,
        &MoveTaskPositionInput {
            ids: vec!["c1".parse().unwrap()],
            parent_task_id: Some("p2".parse().unwrap()),
            before_task_id: None,
            keep_position_in_parent: None,
        },
        500,
    );
    let c1 = patches.get("c1").expect("c1 patch");
    assert_eq!(c1.parent_task_id, Some(Some("p2".parse().unwrap())));
    assert_eq!(c1.project_id, Some(Some("proj_2".parse().unwrap())));
    assert_eq!(c1.outcome_id, Some(destination.outcome_id.clone()));
    assert!(matches!(c1.sub_task_order_key, Some(Some(_))));
    assert_eq!(c1.updated_at, Some(500));

    let gc1 = patches.get("gc1").expect("descendant patch");
    assert_eq!(gc1.project_id, Some(Some("proj_2".parse().unwrap())));
    assert_eq!(gc1.outcome_id, Some(destination.outcome_id));
    assert_eq!(gc1.parent_task_id, None);
}

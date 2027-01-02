//! The rule about blockers against the cases that it shares with TypeScript, and what the replica makes
//! of relations that the Service has not confirmed yet.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_types::id::WorkspaceId;
use sigo_types::time::{FakeClock, UnixMs};
use sigo_workspace_replica::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    status_sets: BTreeMap<String, Vec<TaskStatusRow>>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    statuses: String,
    tasks: Vec<Value>,
    relations: Vec<TaskRelation>,
    waiting: BTreeMap<String, Vec<String>>,
}

/// A whole row with the fields of `part`.
fn task(part: &Value) -> Value {
    let mut row = json!({
        "id": "", "number": null, "title": "Task", "statusId": "status_planned", "priority": "none",
        "assignee": null, "dueDate": null, "descriptionMarkdown": "", "descriptionSource": "client",
        "projectId": null, "outcomeId": null, "parentTaskId": null, "subTaskOrderKey": null, "manualOrderKey": "aV",
        "labelIds": [], "createdBy": "acct-1", "createdAt": 1, "updatedAt": 1, "deletedAt": null,
        "deletedBy": null
    });
    for (key, value) in part.as_object().unwrap() {
        row[key] = value.clone();
    }
    row
}

fn row(relation: TaskRelation, created_at: i64) -> TaskRelationRow {
    TaskRelationRow {
        id: format!("relation-{created_at}"),
        relation,
        created_by: "acct-1".to_owned(),
        created_at,
    }
}

#[test]
fn the_rule_about_blockers_passes_the_shared_cases() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/tasks/fixtures/open-blockers.json");
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).expect("shared fixture");
    assert!(fixture.cases.len() >= 14);
    for case in fixture.cases {
        let tasks: Vec<TaskRow> = case
            .tasks
            .iter()
            .map(|part| serde_json::from_value(task(part)).unwrap())
            .collect();
        let relations: Vec<_> = (0..)
            .zip(case.relations)
            .map(|(at, it)| row(it, at))
            .collect();
        let graph = TaskGraph::new(&tasks, &fixture.status_sets[&case.statuses], &relations);
        let waiting: BTreeMap<String, Vec<String>> = tasks
            .iter()
            .map(|task| {
                let blockers = graph.open_blockers(&task.id);
                let blockers = blockers.into_iter().map(|it| it.id.to_string()).collect();
                (task.id.to_string(), blockers)
            })
            .filter(|(_, blockers): &(String, Vec<String>)| !blockers.is_empty())
            .collect();
        assert_eq!(waiting, case.waiting, "{}", case.name);
    }
}

fn mutation(kind: &str, payload: Value) -> ReplicaMutation {
    ReplicaMutation {
        mutation_id: uuid::Uuid::new_v4().to_string().parse().unwrap(),
        mutation_type: kind.to_owned(),
        payload,
    }
}

fn blocked_by(task: &str, blocker: &str) -> Value {
    json!({ "kind": "blocked_by", "taskId": task, "relatedTaskId": blocker })
}

struct Replica {
    store: WorkspaceReplicaStore,
    scope: WorkspaceReplicaScope,
    workspace: WorkspaceId,
}

impl Replica {
    /// `t1` waits on `t2`; `t3` is on its own.
    async fn new() -> Self {
        let clock = std::sync::Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let store = WorkspaceReplicaStore::open_in_memory(clock).unwrap();
        let scope = WorkspaceReplicaScope {
            service: "http://127.0.0.1:4000".to_owned(),
            account_id: "acct-1".parse().unwrap(),
            receipt_id: None,
        };
        let workspace = Workspace {
            id: "ws".parse().unwrap(),
            address: None,
            name: "Payments".to_owned(),
            key: "PAY".to_owned(),
            color: "tile-1".to_owned(),
            version: 1,
            role: WorkspaceRole::Owner,
            member_count: 1,
            members_can_invite: true,
            can_invite: true,
            created_at: 1,
            updated_at: 1,
        };
        store.save_catalog(&scope, vec![workspace]).await.unwrap();
        let entity =
            |collection: &str, value| parse_replica_entity(collection, value).unwrap().unwrap();
        let mut rows: Vec<_> = default_task_statuses()
            .into_iter()
            .map(|status| {
                entity(
                    TASK_STATUSES_COLLECTION,
                    serde_json::to_value(status).unwrap(),
                )
            })
            .collect();
        for number in 1..=3 {
            let part = json!({ "id": format!("t{number}"), "number": number, "identifier": null });
            rows.push(entity(TASKS_COLLECTION, task(&part)));
        }
        rows.push(entity(
            TASK_RELATIONS_COLLECTION,
            json!({
                "id": "blocked_by:t1:t2", "kind": "blocked_by", "taskId": "t1",
                "relatedTaskId": "t2", "createdBy": "acct-1", "createdAt": 1
            }),
        ));
        let workspace: WorkspaceId = "ws".parse().unwrap();
        let metadata = WorkspaceSyncMetadata {
            key: "PAY".to_owned(),
            role: WorkspaceRole::Owner,
        };
        store
            .apply_snapshot(&scope, &workspace, 1, rows, metadata)
            .await
            .unwrap();
        Self {
            store,
            scope,
            workspace,
        }
    }

    async fn write(&self, kind: &str, payload: Value) -> ReplicaMutation {
        let mutation = mutation(kind, payload);
        validate_replica_mutation(&mutation).unwrap();
        let queued = self
            .store
            .enqueue(&self.scope, &self.workspace, mutation.clone())
            .await
            .unwrap();
        assert_eq!(queued, EnqueueResult::Ok);
        mutation
    }

    /// Each listed Task with the numbers of the Tasks that hold it, and those of its other relations.
    async fn listed(&self, filters: TaskFilters) -> Vec<String> {
        let list = self
            .store
            .read_task_list(&self.scope, &self.workspace, &filters)
            .await
            .unwrap()
            .unwrap();
        let mut shown = Vec::new();
        for task in &list.tasks {
            let relations = list.relations.get(&task.id).cloned().unwrap_or_default();
            // The page of a Task says the same as the list.
            let view = self
                .store
                .read_task_view(&self.scope, &self.workspace, None, Some(&task.id))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(view.relations, relations, "{}", task.id);
            let relations: Vec<_> = relations
                .iter()
                .map(|it| {
                    let holds = if it.holds { "!" } else { "" };
                    format!("{}{holds} {}", it.side.as_str(), it.task_id)
                })
                .collect();
            shown.push(format!("{} [{}]", task.id, relations.join(", ")));
        }
        shown.sort();
        shown
    }
}

#[tokio::test]
async fn relations_made_offline_count_at_once() {
    let replica = Replica::new().await;
    let all = TaskFilters::default;
    let ready = || TaskFilters {
        ready: true,
        ..TaskFilters::default()
    };
    assert_eq!(
        replica.listed(all()).await,
        ["t1 [blocked_by! t2]", "t2 [blocking t1]", "t3 []"]
    );
    assert_eq!(replica.listed(ready()).await, ["t2 [blocking t1]", "t3 []"]);

    replica
        .write(
            CHANGE_TASK_RELATIONS_MUTATION,
            json!({
                "add": [blocked_by("t2", "t3"), { "kind": "related_to", "taskId": "t3", "relatedTaskId": "t1" }],
                "remove": [blocked_by("t1", "t2")],
                "via": "Codex", "reason": "t3 changes the schema"
            }),
        )
        .await;
    assert_eq!(
        replica.listed(all()).await,
        [
            "t1 [related_to t3]",
            "t2 [blocked_by! t3]",
            "t3 [blocking t2, related_to t1]"
        ]
    );
    assert_eq!(
        replica.listed(ready()).await,
        ["t1 [related_to t3]", "t3 [blocking t2, related_to t1]"]
    );

    // A duplicate is closed, so it holds nothing, and another original replaces the first.
    for original in ["t1", "t2"] {
        let add = json!([{ "kind": "duplicate_of", "taskId": "t3", "relatedTaskId": original }]);
        replica
            .write(CHANGE_TASK_RELATIONS_MUTATION, json!({ "add": add }))
            .await;
    }
    assert_eq!(
        replica.listed(all()).await,
        [
            "t1 [related_to t3]",
            "t2 [blocked_by t3, duplicates t3]",
            "t3 [blocking t2, related_to t1, duplicate_of t2]"
        ]
    );
}

#[tokio::test]
async fn a_batch_made_offline_has_its_tree_and_its_order() {
    let replica = Replica::new().await;
    let batch = replica
        .write(
            CREATE_MANY_TASKS_MUTATION,
            json!({
                "tasks": [
                    { "id": "parent", "title": "Refunds", "priority": "high" },
                    { "id": "first", "title": "Schema", "parentTaskId": "parent" },
                    { "id": "second", "title": "Page", "parentTaskId": "parent" }
                ],
                "relations": [blocked_by("second", "first")]
            }),
        )
        .await;
    let of_parent = |ready| TaskFilters {
        parent: Some("parent".parse().unwrap()),
        ready,
        ..TaskFilters::default()
    };
    let both = ["first [blocking second]", "second [blocked_by! first]"];
    assert_eq!(replica.listed(of_parent(false)).await, both);
    assert_eq!(replica.listed(of_parent(true)).await, both[..1]);

    // The answer of the Service takes the place of the preview until its rows arrive.
    let created = |id: &str, number: i64, parent: Option<&str>| json!({ "task": task(&json!({ "id": id, "number": number, "parentTaskId": parent })) });
    let result = json!({
        "operationId": batch.mutation_id,
        "tasks": [created("parent", 4, None), created("first", 5, Some("parent")),
            created("second", 6, Some("parent"))],
        "relations": [{ "id": "blocked_by:second:first", "kind": "blocked_by", "taskId": "second",
            "relatedTaskId": "first", "createdBy": "acct-1", "createdAt": 5 }]
    });
    let entry = replica
        .store
        .next_mutation(&replica.scope)
        .await
        .unwrap()
        .unwrap();
    replica
        .store
        .finish_mutation(
            &replica.scope,
            &entry,
            MutationOutcome::Confirmed { seq: 9, result },
        )
        .await
        .unwrap();
    assert_eq!(replica.listed(of_parent(false)).await, both);
    let view = replica
        .store
        .read_task_view(&replica.scope, &replica.workspace, Some(6), None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(view.task.id.as_str(), "second");
    assert_eq!(view.relations[0].title, "Task");
}

#[test]
fn writes_that_the_service_would_refuse_are_refused_before_they_wait() {
    let many = |count: usize| {
        let tasks: Vec<_> = (0..count)
            .map(|n| json!({ "id": format!("t{n}"), "title": "Task" }))
            .collect();
        json!({ "tasks": tasks })
    };
    let refused = [
        (CHANGE_TASK_RELATIONS_MUTATION, json!({})),
        (
            CHANGE_TASK_RELATIONS_MUTATION,
            json!({ "add": [blocked_by("a", "a")] }),
        ),
        (
            CHANGE_TASK_RELATIONS_MUTATION,
            json!({ "add": [{ "kind": "waits", "taskId": "a", "relatedTaskId": "b" }] }),
        ),
        (
            CHANGE_TASK_RELATIONS_MUTATION,
            json!({ "undoOperationId": "x" }),
        ),
        (
            CHANGE_TASK_RELATIONS_MUTATION,
            json!({ "add": vec![blocked_by("a", "b"); 201] }),
        ),
        (CREATE_MANY_TASKS_MUTATION, many(0)),
        (CREATE_MANY_TASKS_MUTATION, many(101)),
        (
            CREATE_MANY_TASKS_MUTATION,
            json!({ "tasks": [{ "id": "a", "title": " " }] }),
        ),
        (
            CREATE_MANY_TASKS_MUTATION,
            json!({ "tasks": [{ "id": "a", "title": "A" }, { "id": "a", "title": "B" }] }),
        ),
        (UPDATE_TASK_MUTATION, json!({ "id": "a", "via": "Codex" })),
        (
            UPDATE_TASK_MUTATION,
            json!({ "id": "a", "title": "A", "reason": "No agent" }),
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({ "id": "a", "title": "A", "via": "Codex", "reason": "two\nlines" }),
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({ "id": "a", "title": "A", "via": "Codex", "reason": "x".repeat(201) }),
        ),
        (
            UPDATE_TASK_MUTATION,
            json!({ "id": "a", "title": "A", "via": "x".repeat(101) }),
        ),
    ];
    for (kind, payload) in refused {
        let shown = payload.to_string().chars().take(120).collect::<String>();
        assert!(
            validate_replica_mutation(&mutation(kind, payload)).is_err(),
            "{kind} {shown}"
        );
    }
    validate_replica_mutation(&mutation(CREATE_MANY_TASKS_MUTATION, many(100))).unwrap();
    let named = json!({ "id": "a", "title": "A", "via": "Codex", "reason": "It moved" });
    validate_replica_mutation(&mutation(UPDATE_TASK_MUTATION, named)).unwrap();
}

#[test]
fn the_name_of_a_merged_label_leads_to_the_one_it_went_into() {
    let label = |id: &str, name: &str, merged: Option<&str>, deleted: Option<i64>| TaskLabel {
        id: id.parse().unwrap(),
        name: name.to_owned(),
        archived_at: None,
        deleted_at: deleted,
        merged_into_id: merged.map(|id| id.parse().unwrap()),
    };
    let labels = [
        label("old", "Defect", Some("bug"), None),
        label("bug", "Bug", None, None),
        label("gone", "Gone", None, Some(1)),
        label("a", "A", Some("b"), None),
        label("b", "B", Some("a"), None),
        label("reused", "defect", None, None),
    ];
    for (raw, found) in [
        ("BUG", Some("bug")),
        ("old", Some("bug")),
        ("Defect", Some("reused")),
        ("Gone", None),
        ("A", None),
        ("missing", None),
    ] {
        let label = find_task_label(raw, &labels).map(|label| label.id.as_str());
        assert_eq!(label, found, "{raw}");
    }
}

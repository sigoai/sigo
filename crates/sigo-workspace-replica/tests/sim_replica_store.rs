//! Deterministic model simulation: real `:memory:` SQLite replica versus an in-memory oracle.
//!
//! Covers arbitrary delta application, snapshot staging/commit, outbox enqueue/ack/reject flows,
//! receipt revocation, Guest rejection, and optimistic read overlays with soft-delete tombstones
//! (ADR-0085 section 2, P0 item 4).

use sigo_types::id::{DocumentId, ProjectId, TaskCommentId, TaskId};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use proptest::prelude::*;
use serde_json::{Value, json};
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_types::id::AccountId;
use sigo_types::test_support::PropTier;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use sigo_workspace_replica::*;

const OWNER_SERVICE: &str = "https://sim.example";
const OWNER_ACCOUNT: &str = "acct-owner";
const REVOKED_ACCOUNT: &str = "acct-revoked";
const OWNER_WS: &str = "ws-owner";
const GUEST_WS: &str = "ws-guest";
const REVOKED_WS: &str = "ws-revoked";
const PROJECT_ACTIVE: &str = "11111111-1111-4111-8111-111111111111";
const PROJECT_TOMBSTONE: &str = "22222222-2222-4222-8222-222222222222";
const DOC_ACTIVE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOC_TOMBSTONE: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_OFFLINE: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TASK_IDS: [&str; 4] = ["task-a", "task-b", "task-c", "task-d"];
const DOC_IDS: [&str; 3] = [DOC_ACTIVE, DOC_TOMBSTONE, DOC_OFFLINE];
const FIXED_NOW: i64 = 1_700_000_000_000;

fn scope(service: &str, account: &str, receipt: &str) -> WorkspaceReplicaScope {
    WorkspaceReplicaScope {
        service: service.to_owned(),
        account_id: AccountId::try_from(account.to_owned()).unwrap(),
        receipt_id: Some(receipt.parse().unwrap()),
    }
}

fn owner_scope() -> WorkspaceReplicaScope {
    scope(OWNER_SERVICE, OWNER_ACCOUNT, "rcpt-owner")
}

fn revoked_scope() -> WorkspaceReplicaScope {
    scope(OWNER_SERVICE, REVOKED_ACCOUNT, "rcpt-revoked")
}

fn mutation_id(index: u8) -> String {
    format!("00000000-0000-4000-8000-{:012x}", u32::from(index) + 1)
}

fn task_value(
    id: &str,
    number: i64,
    title: &str,
    priority: &str,
    project: Option<&str>,
    deleted: bool,
) -> Value {
    json!({
        "id": id,
        "number": number,
        "identifier": format!("OWN-{number}"),
        "title": title,
        "statusId": "status_planned",
        "priority": priority,
        "assignee": null,
        "dueDate": null,
        "descriptionMarkdown": format!("Details for {title}"),
        "descriptionSource": "client",
        "projectId": project,
        "outcomeId": null,
        "parentTaskId": null,
        "subTaskOrderKey": format!("a{number:020}"),
        "manualOrderKey": "aV",
        "createdBy": "acct-owner",
        "createdAt": FIXED_NOW + number,
        "updatedAt": FIXED_NOW + number,
        "deletedAt": if deleted { Some(FIXED_NOW + 500) } else { None },
        "deletedBy": if deleted { Some("acct-owner") } else { None },
    })
}

fn document_value(id: &str, title: &str, deleted: bool) -> Value {
    json!({
        "id": id,
        "shortId": document_short_id_from_id(&id.parse().unwrap()),
        "title": title,
        "parentId": null,
        "projectId": null,
        "sortKey": "aV",
        "icon": null,
        "createdBy": "acct-owner",
        "lastEditedBy": "acct-owner",
        "lastEditedAt": FIXED_NOW,
        "deletedAt": if deleted { Some(FIXED_NOW + 400) } else { None },
        "deletedBy": if deleted { Some("acct-owner") } else { None },
        "deletedByName": null,
        "deleteRootId": null,
        "createdAt": FIXED_NOW,
        "updatedAt": FIXED_NOW,
    })
}

fn project_value(id: &str, name: &str, deleted: bool) -> Value {
    json!({
        "id": id,
        "name": name,
        "summary": "Simulation project",
        "icon": null,
        "color": "tile-2",
        "briefMarkdown": "# Brief",
        "status": "planned",
        "leadAccountId": "acct-owner",
        "targetDate": null,
        "repositories": ["github.com/acme/sim"],
        "createdBy": "acct-owner",
        "createdAt": FIXED_NOW,
        "updatedAt": FIXED_NOW,
        "startedAt": null,
        "closedAt": null,
        "deletedAt": if deleted { Some(FIXED_NOW + 300) } else { None },
        "deletedBy": if deleted { Some("acct-owner") } else { None },
        "deletedByName": null,
    })
}

fn snapshot_entries(variant: u8) -> Vec<ReplicaEntity> {
    let mut entries: Vec<ReplicaEntity> = default_task_statuses()
        .into_iter()
        .map(|status| {
            parse_replica_entity(
                TASK_STATUSES_COLLECTION,
                serde_json::to_value(status).unwrap(),
            )
            .unwrap()
            .unwrap()
        })
        .collect();
    match variant % 3 {
        0 => {
            entries.push(
                parse_replica_entity(
                    TASKS_COLLECTION,
                    task_value("task-a", 1, "Alpha", "high", Some(PROJECT_ACTIVE), false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    TASKS_COLLECTION,
                    task_value(
                        "task-b",
                        2,
                        "Tombstone task",
                        "low",
                        Some(PROJECT_TOMBSTONE),
                        true,
                    ),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    DOCUMENTS_COLLECTION,
                    document_value(DOC_ACTIVE, "Active document", false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    DOCUMENTS_COLLECTION,
                    document_value(DOC_TOMBSTONE, "Deleted document", true),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    PROJECTS_COLLECTION,
                    project_value(PROJECT_ACTIVE, "Active project", false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    PROJECTS_COLLECTION,
                    project_value(PROJECT_TOMBSTONE, "Deleted project", true),
                )
                .unwrap()
                .unwrap(),
            );
        }
        1 => {
            entries.push(
                parse_replica_entity(
                    TASKS_COLLECTION,
                    task_value("task-c", 3, "Gamma snapshot", "medium", None, false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    DOCUMENTS_COLLECTION,
                    document_value(DOC_OFFLINE, "Offline-named document", false),
                )
                .unwrap()
                .unwrap(),
            );
        }
        _ => {
            entries.push(
                parse_replica_entity(
                    TASKS_COLLECTION,
                    task_value("task-a", 1, "Alpha resurrected", "urgent", None, false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    TASKS_COLLECTION,
                    task_value("task-b", 2, "Beta resurrected", "none", None, false),
                )
                .unwrap()
                .unwrap(),
            );
            entries.push(
                parse_replica_entity(
                    DOCUMENTS_COLLECTION,
                    document_value(DOC_TOMBSTONE, "Tombstone replaced", true),
                )
                .unwrap()
                .unwrap(),
            );
        }
    }
    entries
}

#[derive(Debug, Clone)]
struct WsModel {
    key: String,
    role: WorkspaceRole,
    tasks: HashMap<TaskId, TaskRow>,
    documents: HashMap<DocumentId, WorkspaceDocumentListItem>,
    projects: HashMap<ProjectId, WorkspaceProject>,
    statuses: Vec<TaskStatusRow>,
}

fn decode_ws(key: &str, role: WorkspaceRole, entries: &[ReplicaEntity]) -> WsModel {
    let mut tasks = HashMap::new();
    let mut documents = HashMap::new();
    let mut projects = HashMap::new();
    let mut statuses = Vec::new();
    for entity in entries {
        match entity.collection.as_str() {
            TASKS_COLLECTION => {
                let mut task: TaskRow = serde_json::from_str(&entity.data_json).unwrap();
                task.identifier = task
                    .number
                    .map(|number| format_task_identifier(key, number));
                tasks.insert(task.id.clone(), task);
            }
            DOCUMENTS_COLLECTION => {
                let doc: WorkspaceDocumentListItem =
                    serde_json::from_str(&entity.data_json).unwrap();
                documents.insert(doc.id.clone(), doc);
            }
            PROJECTS_COLLECTION => {
                let project: WorkspaceProject = serde_json::from_str(&entity.data_json).unwrap();
                projects.insert(project.id.clone(), project);
            }
            TASK_STATUSES_COLLECTION => {
                statuses.push(serde_json::from_str(&entity.data_json).unwrap());
            }
            _ => {}
        }
    }
    WsModel {
        key: key.to_owned(),
        role,
        tasks,
        documents,
        projects,
        statuses,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum ModelOutcome {
    Confirmed {
        seq: i64,
        result: Value,
    },
    Rejected {
        code: String,
        message: Option<String>,
    },
}

#[derive(Debug, Clone)]
struct ModelEntry {
    scope_key: WorkspaceScopeKey,
    workspace_id: String,
    mutation: ReplicaMutation,
    queued_at: i64,
    outcome: Option<ModelOutcome>,
}

#[derive(Debug, Clone)]
struct Target {
    workspace_id: &'static str,
}

fn targets() -> [Target; 3] {
    [
        Target {
            workspace_id: OWNER_WS,
        },
        Target {
            workspace_id: GUEST_WS,
        },
        Target {
            workspace_id: REVOKED_WS,
        },
    ]
}

fn target_index(target: usize) -> Target {
    targets().into_iter().nth(target % 3).unwrap()
}

struct Model {
    workspaces: HashMap<String, WsModel>,
    checkpoints: HashMap<String, i64>,
    outbox: Vec<ModelEntry>,
    staged: HashMap<String, Vec<ReplicaEntity>>,
    revoked: HashSet<WorkspaceScopeKey>,
    account_by_ws: HashMap<String, String>,
}

impl Model {
    fn scope_for(workspace_id: &str) -> WorkspaceReplicaScope {
        match workspace_id {
            REVOKED_WS => revoked_scope(),
            _ => owner_scope(),
        }
    }

    fn is_revoked(&self, workspace_id: &str) -> bool {
        self.revoked
            .contains(&Model::scope_for(workspace_id).scope_key())
    }

    fn account_for(&self, workspace_id: &str) -> &str {
        self.account_by_ws
            .get(workspace_id)
            .map_or(OWNER_ACCOUNT, String::as_str)
    }

    fn overlay_entries(&self, workspace_id: &str) -> Vec<&ModelEntry> {
        if self.is_revoked(workspace_id) {
            return Vec::new();
        }
        let ws = &self.workspaces[workspace_id];
        let scope_key = Model::scope_for(workspace_id).scope_key();
        let checkpoint = self.checkpoints.get(workspace_id).copied().unwrap_or(0);
        self.outbox
            .iter()
            .filter(|entry| entry.scope_key == scope_key && entry.workspace_id == workspace_id)
            .filter(|entry| ws.role.may_send(&entry.mutation.mutation_type))
            .filter(|entry| match &entry.outcome {
                None => true,
                Some(ModelOutcome::Confirmed { seq, .. }) => *seq > checkpoint,
                Some(ModelOutcome::Rejected { .. }) => false,
            })
            .collect()
    }

    fn statuses(&self, workspace_id: &str) -> Vec<TaskStatusRow> {
        let statuses = &self.workspaces[workspace_id].statuses;
        if statuses.is_empty() {
            default_task_statuses()
        } else {
            statuses.clone()
        }
    }

    fn overlay_tasks(&self, workspace_id: &str) -> HashMap<TaskId, TaskRow> {
        let ws = &self.workspaces[workspace_id];
        let mut rows: HashMap<TaskId, TaskRow> = ws.tasks.clone();
        let statuses = self.statuses(workspace_id);
        let default_status_id = statuses
            .iter()
            .find(|status| status.roles.contains(&TaskStatusRole::NewTask))
            .map(|status| status.id.clone())
            .unwrap();
        let account_id = self.account_for(workspace_id);
        for entry in self.overlay_entries(workspace_id) {
            let mutation = &entry.mutation;
            let Some(obj) = mutation.payload.as_object() else {
                continue;
            };
            let Some(id) = obj.get("id").and_then(Value::as_str) else {
                continue;
            };
            match mutation.mutation_type.as_str() {
                CREATE_TASK_MUTATION => {
                    if rows.contains_key(id) {
                        continue;
                    }
                    let first = rows
                        .values()
                        .filter(|task| task.deleted_at.is_none())
                        .map(|task| task.manual_order_key.as_str())
                        .min();
                    let manual_order_key = leading_manual_order_key(first);
                    rows.insert(
                        id.parse().unwrap(),
                        TaskRow {
                            id: id.parse().unwrap(),
                            number: None,
                            identifier: None,
                            title: obj
                                .get("title")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned(),
                            status_id: obj
                                .get("statusId")
                                .and_then(Value::as_str)
                                .unwrap_or(default_status_id.as_str())
                                .parse()
                                .unwrap(),
                            priority: obj
                                .get("priority")
                                .and_then(Value::as_str)
                                .and_then(TaskPriority::parse)
                                .unwrap_or(TaskPriority::None),
                            work: None,
                            delivery: None,
                            assignee: obj
                                .get("assignee")
                                .and_then(|value| serde_json::from_value(value.clone()).unwrap()),
                            due_date: obj
                                .get("dueDate")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            description_markdown: obj
                                .get("descriptionMarkdown")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned(),
                            description_source: obj
                                .get("descriptionSource")
                                .and_then(Value::as_str)
                                .unwrap_or("client")
                                .to_owned(),
                            project_id: obj
                                .get("projectId")
                                .and_then(Value::as_str)
                                .map(|id| id.parse().unwrap()),
                            outcome_id: None,
                            parent_task_id: obj
                                .get("parentTaskId")
                                .and_then(Value::as_str)
                                .map(|id| id.parse().unwrap()),
                            sub_task_order_key: None,
                            manual_order_key,
                            label_ids: vec![],
                            created_by: account_id.to_owned(),
                            created_at: entry.queued_at,
                            updated_at: entry.queued_at,
                            deleted_at: None,
                            deleted_by: None,
                        },
                    );
                }
                UPDATE_TASK_MUTATION => {
                    if let Some(current) = rows.get_mut(id)
                        && current.deleted_at.is_none()
                    {
                        if let Some(title) = obj.get("title").and_then(Value::as_str) {
                            title.clone_into(&mut current.title);
                        }
                        if let Some(status_id) = obj.get("statusId").and_then(Value::as_str) {
                            current.status_id = status_id.parse().unwrap();
                        }
                        if let Some(priority) = obj
                            .get("priority")
                            .and_then(Value::as_str)
                            .and_then(TaskPriority::parse)
                        {
                            current.priority = priority;
                        }
                        if let Some(assignee) = obj.get("assignee") {
                            current.assignee = serde_json::from_value(assignee.clone()).unwrap();
                        }
                        if let Some(due) = obj.get("dueDate") {
                            current.due_date = due.as_str().map(ToOwned::to_owned);
                        }
                        if let Some(project) = obj.get("projectId") {
                            current.project_id = project.as_str().map(|id| id.parse().unwrap());
                        }
                        current.updated_at = entry.queued_at;
                    }
                }
                _ => {}
            }
        }
        rows
    }

    fn expected_task_rows(&self, workspace_id: &str) -> Vec<TaskRow> {
        let mut bucket = self.overlay_tasks(workspace_id);
        let statuses = self.statuses(workspace_id);
        let categories: HashMap<&str, TaskStatusCategory> = statuses
            .iter()
            .map(|status| (status.id.as_str(), status.category))
            .collect();
        let mut buckets: BTreeMap<u8, Vec<TaskRow>> = BTreeMap::new();
        for task in bucket.values_mut() {
            if task.deleted_at.is_some() {
                continue;
            }
            let category = categories
                .get(task.status_id.as_str())
                .copied()
                .unwrap_or(TaskStatusCategory::Unstarted);
            let order = TaskStatusCategory::list_order()
                .iter()
                .position(|candidate| *candidate == category)
                .unwrap_or(usize::MAX - 1);
            buckets
                .entry(u8::try_from(order).unwrap())
                .or_default()
                .push(task.clone());
        }
        let mut ordered = Vec::new();
        for (_, mut rows) in buckets {
            rows.sort_by(|a, b| {
                a.priority
                    .weight()
                    .cmp(&b.priority.weight())
                    .then_with(|| b.updated_at.cmp(&a.updated_at))
                    .then_with(|| {
                        let na = a.number.unwrap_or(i64::MAX);
                        let nb = b.number.unwrap_or(i64::MAX);
                        nb.cmp(&na)
                    })
            });
            ordered.extend(rows);
        }
        ordered
    }

    fn expected_comment_threads(
        &self,
        workspace_id: &str,
        task_id: &str,
    ) -> Vec<TaskCommentThreadView> {
        let account_id = self.account_for(workspace_id);
        let mut threads: Vec<TaskCommentThreadView> = Vec::new();
        for entry in self.overlay_entries(workspace_id) {
            if entry.mutation.mutation_type != POST_COMMENT_MUTATION {
                continue;
            }
            let Some(obj) = entry.mutation.payload.as_object() else {
                continue;
            };
            if obj
                .get("subject")
                .and_then(|subject| subject.get("id"))
                .and_then(Value::as_str)
                != Some(task_id)
            {
                continue;
            }
            let Some(id) = obj.get("id").and_then(Value::as_str) else {
                continue;
            };
            if threads.iter().any(|view| view.thread.id.as_str() == id) {
                continue;
            }
            let id: TaskCommentId = id.parse().unwrap();
            threads.push(TaskCommentThreadView {
                thread: TaskCommentThread {
                    id: id.clone(),
                    task_id: task_id.parse().unwrap(),
                    resolution: None,
                },
                comments: vec![TaskComment {
                    id: id.clone(),
                    task_id: task_id.parse().unwrap(),
                    thread_id: id,
                    body: obj.get("body").and_then(Value::as_str).map(str::to_owned),
                    author_id: account_id.parse().unwrap(),
                    author_name: None,
                    via: None,
                    created_at: entry.queued_at,
                    edited_at: None,
                    deleted_at: None,
                }],
            });
        }
        threads.sort_by(|a, b| {
            (a.comments[0].created_at, a.thread.id.as_str())
                .cmp(&(b.comments[0].created_at, b.thread.id.as_str()))
        });
        threads
    }

    fn expected_document_overlay(
        &self,
        workspace_id: &str,
    ) -> HashMap<DocumentId, WorkspaceDocumentListItem> {
        let ws = &self.workspaces[workspace_id];
        let mut docs: HashMap<DocumentId, WorkspaceDocumentListItem> = HashMap::new();
        if ws.role != WorkspaceRole::Guest {
            for entry in self.overlay_entries(workspace_id) {
                if entry.mutation.mutation_type != CREATE_DOCUMENT_MUTATION {
                    continue;
                }
                let Some(obj) = entry.mutation.payload.as_object() else {
                    continue;
                };
                let Some(id) = obj.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let title = obj
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_owned();
                docs.insert(
                    id.parse().unwrap(),
                    WorkspaceDocumentListItem {
                        id: id.parse().unwrap(),
                        short_id: document_short_id_from_id(&id.parse().unwrap())
                            .unwrap_or_default(),
                        parent_id: obj
                            .get("parentId")
                            .and_then(Value::as_str)
                            .map(|id| id.parse().unwrap()),
                        sort_key: String::new(),
                        project_id: obj
                            .get("projectId")
                            .and_then(Value::as_str)
                            .map(|id| id.parse().unwrap()),
                        title,
                        icon: obj
                            .get("icon")
                            .and_then(Value::as_str)
                            .map(|icon| icon.trim().to_owned())
                            .filter(|icon| !icon.is_empty()),
                        created_by: None,
                        last_edited_by: None,
                        last_edited_at: Some(entry.queued_at),
                        deleted_at: None,
                        deleted_by: None,
                        deleted_by_name: None,
                        delete_root_id: None,
                        created_at: entry.queued_at,
                        updated_at: entry.queued_at,
                    },
                );
            }
        }
        for base in ws.documents.values() {
            if base.deleted_at.is_none() {
                docs.insert(base.id.clone(), base.clone());
            } else {
                docs.remove(&base.id);
            }
        }
        docs
    }
}

async fn assert_reads(store: &WorkspaceReplicaStore, model: &Model) {
    for target in targets() {
        let workspace_id = target.workspace_id;
        let scope = Model::scope_for(workspace_id);
        if model.is_revoked(workspace_id) {
            assert!(store.receipt_revoked(&scope).await.unwrap());
            assert_eq!(store.catalog(&scope).await.unwrap(), None);
            let result = store
                .read_task_list(
                    &scope,
                    &workspace_id.parse().unwrap(),
                    &TaskFilters::default(),
                )
                .await
                .unwrap();
            assert_eq!(result, Err(ReadContentError::WorkspaceUnavailable));
            continue;
        }
        if !model.workspaces.contains_key(workspace_id) {
            continue;
        }
        let task_list = store
            .read_task_list(
                &scope,
                &workspace_id.parse().unwrap(),
                &TaskFilters::default(),
            )
            .await
            .unwrap()
            .expect("synced workspace");
        assert_eq!(
            task_list.tasks,
            model.expected_task_rows(workspace_id),
            "task list parity for {workspace_id}"
        );
        let overlay_tasks = model.overlay_tasks(workspace_id);
        for task_id in overlay_tasks.keys() {
            let expected_task = overlay_tasks.get(task_id);
            let actual = store
                .read_task_view(&scope, &workspace_id.parse().unwrap(), None, Some(task_id))
                .await
                .unwrap();
            match expected_task {
                Some(task) if task.deleted_at.is_none() => {
                    let snapshot = actual.expect("active task view");
                    assert_eq!(
                        snapshot.task, *task,
                        "task view parity {workspace_id}/{task_id}"
                    );
                    assert_eq!(
                        snapshot.comment_threads,
                        model.expected_comment_threads(workspace_id, task_id.as_str())
                    );
                    let expected_project = task.project_id.as_ref().and_then(|project_id| {
                        model
                            .workspaces
                            .get(workspace_id)
                            .and_then(|ws| ws.projects.get(project_id))
                            .filter(|project| project.deleted_at.is_none())
                            .map(|project| TaskProjectContext {
                                id: project.id.clone(),
                                brief_markdown: project.brief_markdown.clone(),
                                default_repository: project.repositories.first().cloned(),
                            })
                    });
                    assert_eq!(snapshot.project, expected_project);
                }
                _ => assert_eq!(
                    actual,
                    Err(ReadContentError::TaskNotFound),
                    "deleted/missing task {workspace_id}/{task_id}"
                ),
            }
        }

        let expected_docs = model.expected_document_overlay(workspace_id);
        let actual_docs = store
            .read_document_list(&scope, &workspace_id.parse().unwrap())
            .await
            .unwrap()
            .expect("synced workspace");
        let mut actual_sorted = actual_docs.documents.clone();
        actual_sorted.sort_by(|a, b| a.id.cmp(&b.id));
        let mut expected_sorted: Vec<_> = expected_docs.values().cloned().collect();
        expected_sorted.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(
            actual_sorted.len(),
            expected_sorted.len(),
            "document count {workspace_id}"
        );
        for (actual, expected) in actual_sorted.iter().zip(expected_sorted.iter()) {
            assert_eq!(actual.id, expected.id);
            assert_eq!(actual.title, expected.title);
            assert_eq!(actual.short_id, expected.short_id);
            assert_eq!(actual.parent_id, expected.parent_id);
            assert_eq!(actual.project_id, expected.project_id);
            assert_eq!(actual.icon, expected.icon);
            assert_eq!(actual.deleted_at, expected.deleted_at);
            assert_eq!(actual.created_at, expected.created_at);
            assert_eq!(actual.updated_at, expected.updated_at);
            if expected.sort_key.is_empty() {
                assert_ne!(actual.sort_key, "");
            }
        }
        for doc_id in DOC_IDS {
            let base = model.workspaces[workspace_id].documents.get(doc_id);
            let overlay = expected_docs.get(doc_id);
            let expected = if let Some(base) = base {
                if base.deleted_at.is_none() {
                    Some((base.title.clone(), base.short_id.clone()))
                } else {
                    None
                }
            } else {
                overlay.map(|doc| (doc.title.clone(), doc.short_id.clone()))
            };
            let actual = store
                .read_document_view(
                    &scope,
                    &workspace_id.parse().unwrap(),
                    &doc_id.parse().unwrap(),
                )
                .await
                .unwrap();
            match expected {
                Some((title, short_id)) => {
                    let snapshot = actual.expect("active document");
                    assert_eq!(snapshot.document.id, doc_id.parse().unwrap());
                    assert_eq!(snapshot.document.title, title);
                    assert_eq!(snapshot.document.short_id, short_id);
                    assert_eq!(snapshot.document.markdown, "");
                }
                None => assert_eq!(actual, Err(ReadContentError::DocumentNotFound)),
            }
        }

        let mut expected_projects: Vec<WorkspaceProject> = model.workspaces[workspace_id]
            .projects
            .values()
            .filter(|project| project.deleted_at.is_none())
            .cloned()
            .collect();
        sort_workspace_projects(&mut expected_projects);
        let actual_projects = store
            .read_project_list(&scope, &workspace_id.parse().unwrap())
            .await
            .unwrap()
            .expect("synced workspace");
        assert_eq!(
            actual_projects.projects, expected_projects,
            "project list parity for {workspace_id}"
        );
        for base in model.workspaces[workspace_id].projects.values() {
            let view = store
                .read_project_view(&scope, &workspace_id.parse().unwrap(), base.id.as_str())
                .await
                .unwrap()
                .expect("project view");
            assert_eq!(view.project.name, base.name);
            assert_eq!(view.project.deleted_at, base.deleted_at);
        }
    }
}

async fn setup() -> (WorkspaceReplicaStore, Model, Arc<FakeClock>) {
    let clock = Arc::new(FakeClock::new(UnixMs(FIXED_NOW)));
    let store = WorkspaceReplicaStore::open_in_memory(Arc::<FakeClock>::clone(&clock)).unwrap();
    let owner = owner_scope();
    let revoked = revoked_scope();
    let workspace = |id: &str, key: &str, name: &str, role: WorkspaceRole| Workspace {
        id: id.parse().unwrap(),
        name: name.to_owned(),
        key: key.to_owned(),
        color: "tile-1".to_owned(),
        version: 1,
        role,
        member_count: 1,
        members_can_invite: true,
        can_invite: role == WorkspaceRole::Owner,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
    };
    assert!(
        store
            .save_catalog(
                &owner,
                vec![
                    workspace(OWNER_WS, "OWN", "Owner", WorkspaceRole::Owner),
                    workspace(GUEST_WS, "GST", "Guest", WorkspaceRole::Guest),
                ],
            )
            .await
            .unwrap()
    );
    assert!(
        store
            .save_catalog(
                &revoked,
                vec![workspace(
                    REVOKED_WS,
                    "REV",
                    "Revoked",
                    WorkspaceRole::Owner
                )],
            )
            .await
            .unwrap()
    );
    let mut model = Model {
        workspaces: HashMap::new(),
        checkpoints: HashMap::new(),
        outbox: Vec::new(),
        staged: HashMap::new(),
        revoked: HashSet::new(),
        account_by_ws: HashMap::from([
            (OWNER_WS.to_owned(), OWNER_ACCOUNT.to_owned()),
            (GUEST_WS.to_owned(), OWNER_ACCOUNT.to_owned()),
            (REVOKED_WS.to_owned(), REVOKED_ACCOUNT.to_owned()),
        ]),
    };
    let initial = [
        (
            OWNER_WS,
            workspace(OWNER_WS, "OWN", "Owner", WorkspaceRole::Owner),
            0u8,
        ),
        (
            GUEST_WS,
            workspace(GUEST_WS, "GST", "Guest", WorkspaceRole::Guest),
            1u8,
        ),
        (
            REVOKED_WS,
            workspace(REVOKED_WS, "REV", "Revoked", WorkspaceRole::Owner),
            0u8,
        ),
    ];
    for (id, ws, variant) in initial {
        let entries = snapshot_entries(variant);
        let scope = Model::scope_for(id);
        assert_eq!(
            store
                .apply_snapshot(
                    &scope,
                    &id.parse().unwrap(),
                    0,
                    entries.clone(),
                    WorkspaceSyncMetadata {
                        key: ws.key.clone(),
                        role: ws.role,
                    },
                )
                .await
                .unwrap(),
            SyncResult::Ok
        );
        model
            .workspaces
            .insert(id.to_owned(), decode_ws(&ws.key, ws.role, &entries));
        model.checkpoints.insert(id.to_owned(), 0);
    }
    (store, model, clock)
}

#[derive(Debug, Clone, Copy)]
enum Change {
    UpsertTask {
        id: usize,
        title: u8,
        priority: u8,
        deleted: bool,
    },
    DeleteTask {
        id: usize,
    },
    UpsertDocument {
        id: usize,
        title: u8,
        deleted: bool,
    },
    DeleteDocument {
        id: usize,
    },
    None,
}

fn change_strategy() -> impl Strategy<Value = Change> {
    prop_oneof![
        4 => (0usize..4, any::<u8>(), 0u8..4, any::<bool>())
            .prop_map(|(id, title, priority, deleted)| Change::UpsertTask { id, title, priority, deleted }),
        2 => (0usize..4).prop_map(|id| Change::DeleteTask { id }),
        3 => (0usize..3, any::<u8>(), any::<bool>())
            .prop_map(|(id, title, deleted)| Change::UpsertDocument { id, title, deleted }),
        1 => (0usize..3).prop_map(|id| Change::DeleteDocument { id }),
        1 => Just(Change::None),
    ]
}

#[derive(Debug, Clone)]
enum Op {
    Delta {
        target: usize,
        seq: i64,
        change: Change,
    },
    Stage {
        target: usize,
        variant: u8,
        action: u8,
    },
    Enqueue {
        target: usize,
        mid: u8,
        kind: u8,
        variant: u8,
    },
    Finish {
        target: usize,
        outcome: u8,
        seq: i64,
        variant: u8,
    },
    Forget,
    Read,
}

fn op_strategy() -> impl Strategy<Value = Op> {
    prop_oneof![
        6 => (0usize..3, 0i64..21, change_strategy())
            .prop_map(|(target, seq, change)| Op::Delta { target, seq, change }),
        3 => (0usize..3, any::<u8>(), 0u8..3)
            .prop_map(|(target, variant, action)| Op::Stage { target, variant, action }),
        6 => (0usize..3, 0u8..4, 0u8..4, any::<u8>())
            .prop_map(|(target, mid, kind, variant)| Op::Enqueue { target, mid, kind, variant }),
        4 => (0usize..3, 0u8..2, 0i64..6, any::<u8>())
            .prop_map(|(target, outcome, seq, variant)| Op::Finish { target, outcome, seq, variant }),
        1 => Just(Op::Forget),
        3 => Just(Op::Read),
    ]
}

fn build_change(change: Change) -> (Option<ReplicaChange>, ReplicaEntity, String) {
    match change {
        Change::UpsertTask {
            id,
            title,
            priority,
            deleted,
        } => {
            let task_id = TASK_IDS[id % TASK_IDS.len()].to_owned();
            let priority = ["urgent", "high", "medium", "low", "none"][priority as usize % 5];
            let entity = parse_replica_entity(
                TASKS_COLLECTION,
                task_value(
                    &task_id,
                    i64::try_from(id).unwrap() + 1,
                    &format!("Task update {title}"),
                    priority,
                    if id % 2 == 0 {
                        Some(PROJECT_ACTIVE)
                    } else {
                        None
                    },
                    deleted,
                ),
            )
            .unwrap()
            .unwrap();
            (
                Some(ReplicaChange::Upsert(entity.clone())),
                entity,
                TASKS_COLLECTION.to_owned(),
            )
        }
        Change::DeleteTask { id } => {
            let task_id = TASK_IDS[id % TASK_IDS.len()].to_owned();
            let placeholder = parse_replica_entity(
                TASKS_COLLECTION,
                task_value(&task_id, 1, "deleted", "none", None, true),
            )
            .unwrap()
            .unwrap();
            (
                Some(ReplicaChange::Delete {
                    collection: TASKS_COLLECTION.to_owned(),
                    id: task_id,
                }),
                placeholder,
                TASKS_COLLECTION.to_owned(),
            )
        }
        Change::UpsertDocument { id, title, deleted } => {
            let doc_id = DOC_IDS[id % DOC_IDS.len()].to_owned();
            let entity = parse_replica_entity(
                DOCUMENTS_COLLECTION,
                document_value(&doc_id, &format!("Document update {title}"), deleted),
            )
            .unwrap()
            .unwrap();
            (
                Some(ReplicaChange::Upsert(entity.clone())),
                entity,
                DOCUMENTS_COLLECTION.to_owned(),
            )
        }
        Change::DeleteDocument { id } => {
            let doc_id = DOC_IDS[id % DOC_IDS.len()].to_owned();
            let placeholder = parse_replica_entity(
                DOCUMENTS_COLLECTION,
                document_value(&doc_id, "deleted", true),
            )
            .unwrap()
            .unwrap();
            (
                Some(ReplicaChange::Delete {
                    collection: DOCUMENTS_COLLECTION.to_owned(),
                    id: doc_id,
                }),
                placeholder,
                DOCUMENTS_COLLECTION.to_owned(),
            )
        }
        Change::None => {
            let placeholder = parse_replica_entity(
                TASKS_COLLECTION,
                task_value("task-a", 1, "noop", "none", None, false),
            )
            .unwrap()
            .unwrap();
            (None, placeholder, String::new())
        }
    }
}

fn apply_change_to_model(model: &mut Model, workspace_id: &str, change: &Change) {
    let ws = model.workspaces.get_mut(workspace_id).expect("workspace");
    match change {
        Change::UpsertTask {
            id,
            title,
            priority,
            deleted,
        } => {
            let task_id = TASK_IDS[id % TASK_IDS.len()];
            let priority_value =
                ["urgent", "high", "medium", "low", "none"][*priority as usize % 5];
            let value = task_value(
                task_id,
                i64::try_from(*id).unwrap() + 1,
                &format!("Task update {title}"),
                priority_value,
                if id % 2 == 0 {
                    Some(PROJECT_ACTIVE)
                } else {
                    None
                },
                *deleted,
            );
            let entity = parse_replica_entity(TASKS_COLLECTION, value)
                .unwrap()
                .unwrap();
            let mut task: TaskRow = serde_json::from_str(&entity.data_json).unwrap();
            task.identifier = task
                .number
                .map(|number| format_task_identifier(&ws.key, number));
            ws.tasks.insert(task_id.parse().unwrap(), task);
        }
        Change::DeleteTask { id } => {
            ws.tasks.remove(TASK_IDS[id % TASK_IDS.len()]);
        }
        Change::UpsertDocument { id, title, deleted } => {
            let doc_id = DOC_IDS[id % DOC_IDS.len()];
            let value = document_value(doc_id, &format!("Document update {title}"), *deleted);
            let entity = parse_replica_entity(DOCUMENTS_COLLECTION, value)
                .unwrap()
                .unwrap();
            let doc: WorkspaceDocumentListItem = serde_json::from_str(&entity.data_json).unwrap();
            ws.documents.insert(doc.id.clone(), doc);
        }
        Change::DeleteDocument { id } => {
            ws.documents.remove(DOC_IDS[id % DOC_IDS.len()]);
        }
        Change::None => {}
    }
}

fn build_mutation(mid: u8, kind: u8, variant: u8) -> ReplicaMutation {
    let mutation_id = mutation_id(mid);
    match kind % 4 {
        0 => ReplicaMutation {
            mutation_id: mutation_id.clone().parse().unwrap(),
            mutation_type: CREATE_TASK_MUTATION.to_owned(),
            payload: json!({
                "id": format!("task-{mutation_id}"),
                "title": format!("Offline task {variant}")
            }),
        },
        1 => ReplicaMutation {
            mutation_id: mutation_id.parse().unwrap(),
            mutation_type: UPDATE_TASK_MUTATION.to_owned(),
            payload: json!({
                "id": TASK_IDS[variant as usize % TASK_IDS.len()],
                "title": format!("Updated title {variant}")
            }),
        },
        2 => ReplicaMutation {
            mutation_id: mutation_id.clone().parse().unwrap(),
            mutation_type: POST_COMMENT_MUTATION.to_owned(),
            payload: json!({
                "id": mutation_id,
                "subject":{"kind":"task","id":TASK_IDS[variant as usize % TASK_IDS.len()]},
                "body": format!("Offline comment {variant}")
            }),
        },
        _ => ReplicaMutation {
            mutation_id: mutation_id.parse().unwrap(),
            mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
            payload: json!({
                "id": DOC_IDS[variant as usize % DOC_IDS.len()],
                "title": format!("Offline document {variant}")
            }),
        },
    }
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn sim_replica_store_matches_reference_model_under_full_operation_sequences(
        ops in prop::collection::vec(op_strategy(), 1..=16),
    ) {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async {
        let (store, mut model, clock) = setup().await;
        assert_reads(&store, &model).await;

        for op in ops {
            let now = clock.now().0;
            match op {
                Op::Delta { target, seq, change } => {
                    let target = target_index(target);
                    let scope = Model::scope_for(target.workspace_id);
                    let (store_change, _entity, _collection) = build_change(change);
                    let actual = store
                        .apply_delta(&scope, &target.workspace_id.parse().unwrap(), seq, store_change).await
                        .unwrap();
                    let expected = if model.is_revoked(target.workspace_id) {
                        SyncResult::Unavailable
                    } else {
                        let prev = model.checkpoints.get(target.workspace_id).copied().unwrap_or(0);
                        if seq > prev + 1 {
                            SyncResult::Gap
                        } else if seq <= prev {
                            SyncResult::Ok
                        } else {
                            apply_change_to_model(&mut model, target.workspace_id, &change);
                            model.checkpoints.insert(target.workspace_id.to_owned(), seq);
                            SyncResult::Ok
                        }
                    };
                    prop_assert_eq!(actual, expected, "apply_delta result");
                }
                Op::Stage { target, variant, action } => {
                    let target = target_index(target);
                    let scope = Model::scope_for(target.workspace_id);
                    let entries = snapshot_entries(variant);
                    let begin = store
                        .begin_snapshot_staging(&scope, &target.workspace_id.parse().unwrap()).await
                        .unwrap();
                    if model.is_revoked(target.workspace_id) {
                        prop_assert_eq!(begin, SyncResult::Unavailable);
                    } else {
                        prop_assert_eq!(begin, SyncResult::Ok);
                        for chunk in entries.chunks(3) {
                            prop_assert_eq!(
                                store
                                    .stage_snapshot_chunk(&scope, &target.workspace_id.parse().unwrap(), chunk.to_vec()).await
                                    .unwrap(),
                                SyncResult::Ok
                            );
                        }
                        model
                            .staged
                            .insert(target.workspace_id.to_owned(), entries.clone());
                        // Staging must not change visible reads before atomic commit.
                        assert_reads(&store, &model).await;
                        match action % 3 {
                            0 => {
                                let commit_seq = 2 + i64::from(variant % 10);
                                let metadata = WorkspaceSyncMetadata {
                                    key: model.workspaces[target.workspace_id].key.clone(),
                                    role: model.workspaces[target.workspace_id].role,
                                };
                                prop_assert_eq!(
                                    store
                                        .commit_staged_snapshot(
                                            &scope,
                                            &target.workspace_id.parse().unwrap(),
                                            commit_seq,
                                            metadata
                                        ).await
                                        .unwrap(),
                                    SyncResult::Ok
                                );
                                let ws = model.workspaces.get_mut(target.workspace_id).unwrap();
                                let key = ws.key.clone();
                                let role = ws.role;
                                *ws = decode_ws(&key, role, &entries);
                                model.checkpoints.insert(target.workspace_id.to_owned(), commit_seq);
                                model.staged.remove(target.workspace_id);
                            }
                            1 => {
                                store
                                    .abort_snapshot_staging(&scope, &target.workspace_id.parse().unwrap()).await
                                    .unwrap();
                                model.staged.remove(target.workspace_id);
                            }
                            _ => {}
                        }
                    }
                }
                Op::Enqueue { target, mid, kind, variant } => {
                    let target = target_index(target);
                    let scope = Model::scope_for(target.workspace_id);
                    let mutation = build_mutation(mid, kind, variant);
                    let actual = store
                        .enqueue(&scope, &target.workspace_id.parse().unwrap(), mutation.clone()).await
                        .unwrap();
                    let expected = if model.is_revoked(target.workspace_id) {
                        EnqueueResult::Unavailable
                    } else if !model.workspaces[target.workspace_id].role.may_send(&mutation.mutation_type) {
                        EnqueueResult::Guest
                    } else if let Some(existing) = model.outbox.iter().find(|entry| {
                        entry.scope_key == scope.scope_key()
                            && entry.workspace_id == target.workspace_id
                            && entry.mutation.mutation_id == mutation.mutation_id
                    }) {
                        if existing.mutation == mutation {
                            EnqueueResult::Ok
                        } else {
                            EnqueueResult::Conflict
                        }
                    } else {
                        model.outbox.push(ModelEntry {
                            scope_key: scope.scope_key(),
                            workspace_id: target.workspace_id.to_owned(),
                            mutation,
                            queued_at: now,
                            outcome: None,
                        });
                        EnqueueResult::Ok
                    };
                    prop_assert_eq!(actual, expected, "enqueue result");
                }
                Op::Finish { target, outcome, seq, variant } => {
                    let target = target_index(target);
                    let scope = Model::scope_for(target.workspace_id);
                    if model.is_revoked(target.workspace_id) {
                        prop_assert_eq!(store.next_mutation(&scope).await.unwrap(), None);
                    } else {
                        let scope_key = scope.scope_key();
                        let pending_index = model.outbox.iter().position(|entry| {
                            entry.scope_key == scope_key && entry.outcome.is_none()
                        });
                        match pending_index {
                            None => prop_assert_eq!(store.next_mutation(&scope).await.unwrap(), None),
                            Some(index) => {
                                let store_entry = store
                                    .next_mutation(&scope).await
                                    .unwrap()
                                    .expect("pending mutation");
                                let expected_entry = &model.outbox[index];
                                prop_assert_eq!(
                                    store_entry.mutation.mutation_id.clone(),
                                    expected_entry.mutation.mutation_id.clone()
                                );
                                prop_assert_eq!(
                                    store_entry.workspace_id.to_string(),
                                    expected_entry.workspace_id.clone()
                                );
                                prop_assert_eq!(
                                    store.begin_attempt(&scope, &store_entry).await.unwrap(),
                                    true
                                );
                                let (store_outcome, model_outcome, expected_query) = if outcome % 2 == 0 {
                                    let result = json!({});
                                    (
                                        MutationOutcome::Confirmed { seq, result: result.clone() },
                                        ModelOutcome::Confirmed { seq, result: result.clone() },
                                        Some(MutationOutcome::Confirmed { seq, result }),
                                    )
                                } else {
                                    let code = "usage".to_owned();
                                    let message = Some(format!("rejected {variant}"));
                                    (
                                        MutationOutcome::Rejected {
                                            code: code.clone(),
                                            message: message.clone(),
                                        },
                                        ModelOutcome::Rejected { code: code.clone(), message: message.clone() },
                                        Some(MutationOutcome::Rejected { code, message }),
                                    )
                                };
                                store
                                    .finish_mutation(&scope, &store_entry, store_outcome).await
                                    .unwrap();
                                let query = store
                                    .outcome(
                                        &scope,
                                        &store_entry.workspace_id,
                                        &store_entry.mutation.mutation_id,
                                    ).await
                                    .unwrap();
                                prop_assert_eq!(query, expected_query);
                                model.outbox[index].outcome = Some(model_outcome);
                            }
                        }
                    }
                }
                Op::Forget => {
                    let scope = revoked_scope();
                    store.forget(&scope).await.unwrap();
                    model.revoked.insert(scope.scope_key());
                    model
                        .workspaces
                        .remove(REVOKED_WS);
                    model.outbox.retain(|entry| entry.scope_key != scope.scope_key());
                    model.staged.remove(REVOKED_WS);
                    prop_assert!(store.receipt_revoked(&scope).await.unwrap());
                }
                Op::Read => {}
            }
            clock.advance(std::time::Duration::from_millis(1_000));
            assert_reads(&store, &model).await;
        }
        store.close().await;
        Ok(())
        })?;
    }
}

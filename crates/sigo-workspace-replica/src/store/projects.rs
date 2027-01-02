use crate::types::WorkspaceScopeKey;
use sigo_types::id::WorkspaceId;
use sigo_types::id::{AccountId, ProjectId, TaskId};
use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::Value;
use sigo_service_client::Workspace;
use sigo_store::StoreError;

use super::helpers::{
    load_cached_task, read_all_tasks, read_task_checkpoint, read_task_statuses, read_workspace_tx,
};
use super::outbox::{is_receipt_revoked, read_mutation_overlay};
use crate::model::{ProjectListSnapshot, ProjectViewSnapshot, ReadContentError};
use crate::mutations::{CacheInfo, OutboxEntry};
use crate::optimistic::{effective_task_project_id, optimistic_task_rows};
use crate::project_evidence::{
    ADD_EVIDENCE_MUTATION, REMOVE_EVIDENCE_MUTATION, project_evidence, valid_evidence,
};
use crate::project_validation::{
    can_manage_project, can_restore_project, create_workspace_project_from_payload,
    update_fields_from_payload,
};
use crate::projects::{
    ADD_DECISION_MUTATION, ADD_OUTCOME_MUTATION, CREATE_PROJECT_MUTATION, DELETE_OUTCOME_MUTATION,
    DELETE_PROJECT_MUTATION, MARK_MET_MUTATION, MOVE_OUTCOME_MUTATION, REOPEN_OUTCOME_MUTATION,
    RESTORE_DECISION_MUTATION, RESTORE_PROJECT_MUTATION, TAKE_BACK_DECISION_MUTATION,
    UPDATE_DECISION_MUTATION, UPDATE_OUTCOME_MUTATION, UPDATE_PROJECT_MUTATION,
};
use crate::projects::{
    ProjectDecision, ProjectOutcome, ProjectOverlay, ProjectStatus, WorkspaceProject,
    apply_project_overlay, calculate_project_progress, matching_workspace_projects,
    project_decisions, project_outcomes, sort_workspace_projects,
};
use crate::sort_key::preview_sort_key_between;
use crate::store::WorkspaceReplicaStore;
use crate::store::invalid_data;
use crate::types::{
    CREATE_TASK_MUTATION, PROJECT_DECISIONS_COLLECTION, PROJECT_EVIDENCE_COLLECTION,
    PROJECT_OUTCOMES_COLLECTION, PROJECTS_COLLECTION, TaskRow, TaskStatusCategory, TaskStatusRow,
    UPDATE_TASK_MUTATION, WorkspaceReplicaScope,
};

impl WorkspaceReplicaStore {
    pub async fn read_project_list(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
    ) -> Result<Result<ProjectListSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo::stored(synced_at, now_ms);
                let mut projects: Vec<WorkspaceProject> = read_projected_project_rows(
                    conn,
                    &scope_id,
                    &account_id,
                    &workspace,
                    seq,
                    None,
                )?
                .into_iter()
                .filter(|p| p.deleted_at.is_none())
                .collect();
                sort_workspace_projects(&mut projects);
                Ok(Ok(ProjectListSnapshot {
                    workspace,
                    projects,
                    cache,
                }))
            })
            .await
    }
    pub async fn read_project_view(
        &self,
        scope: &WorkspaceReplicaScope,
        workspace_id: &WorkspaceId,
        reference: &str,
    ) -> Result<Result<ProjectViewSnapshot, ReadContentError>, StoreError> {
        let scope_id = scope.scope_key();
        let receipt_id = scope.receipt_id.clone();
        let account_id = scope.account_id.clone();
        let workspace_id = workspace_id.to_owned();
        let reference = reference.to_owned();
        let now_ms = self.now_ms();
        self.backend
            .read(move |conn| {
                if is_receipt_revoked(conn, &scope_id, receipt_id.as_ref())? {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                }
                let Some(workspace) = read_workspace_tx(conn, &scope_id, &workspace_id)? else {
                    return Ok(Err(ReadContentError::WorkspaceUnavailable));
                };
                let Some((seq, synced_at)) = read_task_checkpoint(conn, &scope_id, &workspace_id)?
                else {
                    return Ok(Err(ReadContentError::SyncPending));
                };
                let cache = CacheInfo::stored(synced_at, now_ms);
                let projects = read_projected_project_rows(
                    conn,
                    &scope_id,
                    &account_id,
                    &workspace,
                    seq,
                    None,
                )?;
                let matches = matching_workspace_projects(&projects, &reference);
                let [project] = matches.as_slice() else {
                    return Ok(Err(ReadContentError::ProjectNotFound));
                };
                let project = (*project).clone();

                let mut statement = conn.prepare(
                    "SELECT data FROM replica_entities WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
                )?;
                let rows = statement.query_map(
                    params![scope_id, workspace.id.as_str(), PROJECT_OUTCOMES_COLLECTION],
                    |row| row.get::<_, String>(0),
                )?;
                let mut outcomes = Vec::new();
                for row in rows {
                    let outcome = serde_json::from_str::<ProjectOutcome>(&row?)
                        .map_err(|err| invalid_data(format!("invalid outcome row: {err}")))?;
                    outcomes.push(outcome);
                }
                let rows = statement.query_map(
                    params![scope_id, workspace.id.as_str(), PROJECT_DECISIONS_COLLECTION],
                    |row| row.get::<_, String>(0),
                )?;
                let mut decisions = Vec::new();
                for row in rows {
                    let decision = serde_json::from_str::<ProjectDecision>(&row?)
                        .map_err(|err| invalid_data(format!("invalid decision row: {err}")))?;
                    decisions.push(decision);
                }
                let mut outcomes = project_outcomes(&project.id, outcomes);
                let rows = statement.query_map(
                    params![scope_id, workspace.id.as_str(), PROJECT_EVIDENCE_COLLECTION],
                    |row| row.get::<_, String>(0),
                )?;
                let mut evidence = Vec::new();
                for row in rows {
                    let item = serde_json::from_str::<Value>(&row?)
                        .map_err(|err| invalid_data(format!("invalid evidence: {err}")))?;
                    if !valid_evidence(&item, true) {
                        return Err(invalid_data("Invalid Project evidence.".to_owned()));
                    }
                    evidence.push(item);
                }
                let overlay = read_mutation_overlay(conn, &scope_id, &workspace, seq)?;
                for entry in &overlay {
                    apply_outcome_change(&mut outcomes, &project.id, &account_id, entry);
                    apply_decision_change(&mut decisions, &project, &account_id, entry);
                    apply_evidence_change(&mut evidence, &project.id, &account_id, entry);
                }
                let tasks = read_all_tasks(conn, &scope_id, &workspace)?;
                let statuses = read_task_statuses(conn, &scope_id, &workspace.id)?;
                let tasks = optimistic_task_rows(tasks, &statuses, &overlay, &account_id);
                let evidence = project_evidence(&project.id, &outcomes, evidence, tasks);
                let progress = calculate_project_progress(&outcomes);
                let decisions = project_decisions(&project.id, decisions);

                Ok(Ok(ProjectViewSnapshot {
                    workspace,
                    project,
                    outcomes,
                    evidence,
                    decisions,
                    progress,
                    cache,
                }))
            })
            .await
    }
}

pub(super) fn read_projected_project_rows(
    conn: &Connection,
    scope_id: &WorkspaceScopeKey,
    account_id: &AccountId,
    workspace: &Workspace,
    seq: i64,
    project_id: Option<&ProjectId>,
) -> Result<Vec<WorkspaceProject>, StoreError> {
    let mut projected: HashMap<ProjectId, WorkspaceProject> = HashMap::new();
    if let Some(pid) = project_id {
        let raw: Option<String> = conn
            .query_row(
                "SELECT data FROM replica_entities
                 WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3 AND id = ?4",
                params![
                    scope_id,
                    workspace.id.as_str(),
                    PROJECTS_COLLECTION,
                    pid.as_str()
                ],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(text) = raw {
            let project = serde_json::from_str::<WorkspaceProject>(&text)
                .map_err(|err| invalid_data(format!("invalid project row: {err}")))?
                .with_default_short_id();
            projected.insert(project.id.clone(), project);
        }
    } else {
        let mut stmt = conn.prepare(
            "SELECT data FROM replica_entities
             WHERE scope_id = ?1 AND workspace_id = ?2 AND collection = ?3",
        )?;
        let rows = stmt.query_map(
            params![scope_id, workspace.id.as_str(), PROJECTS_COLLECTION],
            |r| r.get::<_, String>(0),
        )?;
        for raw in rows {
            let text = raw?;
            let project = serde_json::from_str::<WorkspaceProject>(&text)
                .map_err(|err| invalid_data(format!("invalid project row: {err}")))?
                .with_default_short_id();
            projected.insert(project.id.clone(), project);
        }
    }

    let workspace_id = &workspace.id;
    let overlay = read_mutation_overlay(conn, scope_id, workspace, seq)?;
    if overlay.is_empty() {
        return Ok(projected.into_values().collect());
    }

    let mut statuses: Option<Vec<TaskStatusRow>> = None;
    let mut task_rows: HashMap<TaskId, Option<TaskRow>> = HashMap::new();

    for entry in &overlay {
        let mtype = entry.mutation.mutation_type.as_str();
        if mtype == CREATE_TASK_MUTATION || mtype == UPDATE_TASK_MUTATION {
            if statuses.is_none() {
                statuses = Some(read_task_statuses(conn, scope_id, workspace_id)?);
            }
            let status_list = statuses.as_deref().unwrap_or(&[]);
            let Some(tid) = entry
                .mutation
                .payload
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| id.parse::<TaskId>().ok())
            else {
                continue;
            };
            let previous = load_cached_task(conn, scope_id, workspace, &mut task_rows, &tid);
            let seed = previous.clone().into_iter().collect();
            let Some(next) =
                optimistic_task_rows(seed, status_list, std::slice::from_ref(entry), account_id)
                    .into_iter()
                    .next()
            else {
                continue;
            };
            let prev_started = previous.as_ref().is_some_and(|p| {
                status_list
                    .iter()
                    .find(|s| s.id == p.status_id)
                    .is_some_and(|s| s.category == TaskStatusCategory::Started)
            });
            let next_started = status_list
                .iter()
                .find(|s| s.id == next.status_id)
                .is_some_and(|s| s.category == TaskStatusCategory::Started);
            task_rows.insert(next.id.clone(), Some(next.clone()));

            if next.deleted_at.is_none() && !prev_started && next_started {
                let target_pid = effective_task_project_id(&next, |parent_id| {
                    load_cached_task(conn, scope_id, workspace, &mut task_rows, parent_id)
                });
                if let Some(pid) = target_pid
                    && let Some(project) = projected.get(&pid).cloned()
                {
                    let updated = apply_project_overlay(
                        &project,
                        ProjectOverlay::AutoStart {
                            now: next.updated_at,
                        },
                    );
                    projected.insert(pid, updated);
                }
            }
            continue;
        }

        if !matches!(
            mtype,
            CREATE_PROJECT_MUTATION
                | UPDATE_PROJECT_MUTATION
                | DELETE_PROJECT_MUTATION
                | RESTORE_PROJECT_MUTATION
        ) {
            continue;
        }
        let Some(id) = entry
            .mutation
            .payload
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse::<ProjectId>().ok())
        else {
            continue;
        };
        if let Some(filter_id) = project_id
            && filter_id != &id
        {
            continue;
        }
        let accepted: Option<WorkspaceProject> = entry
            .result
            .as_ref()
            .and_then(|r| r.get("project"))
            .and_then(|v| serde_json::from_value::<WorkspaceProject>(v.clone()).ok())
            .map(WorkspaceProject::with_default_short_id);
        let now = accepted.as_ref().map_or(entry.queued_at, |p| p.updated_at);
        let existing = projected.get(&id).cloned();

        // The Service checks the lead before applying the entire patch, including a transfer.
        let payload = &entry.mutation.payload;
        let marked = payload.get("via").is_some();
        let managing = mtype != UPDATE_PROJECT_MUTATION
            || payload.get("status").is_some()
            || payload.get("leadAccountId").is_some();
        if accepted.is_none()
            && mtype != CREATE_PROJECT_MUTATION
            && managing
            && (marked
                || existing.as_ref().is_none_or(|project| {
                    !can_manage_project(project, Some(account_id), workspace.role)
                }))
        {
            continue;
        }
        match mtype {
            CREATE_PROJECT_MUTATION if existing.is_none() => {
                let pending = accepted.is_none();
                if let Some(proj) = accepted.or_else(|| {
                    create_workspace_project_from_payload(
                        &entry.mutation.payload,
                        Some(account_id),
                        now,
                    )
                }) {
                    if pending
                        && marked
                        && (payload.get("leadAccountId").is_some()
                            || proj.status == ProjectStatus::Paused
                            || proj.status.is_closed())
                    {
                        continue;
                    }
                    projected.insert(id.clone(), proj);
                }
            }
            UPDATE_PROJECT_MUTATION => {
                if let Some(current) = existing
                    && let Some(fields) = update_fields_from_payload(&entry.mutation.payload)
                {
                    projected.insert(
                        id.clone(),
                        apply_project_overlay(&current, ProjectOverlay::Update { now, fields }),
                    );
                }
            }
            DELETE_PROJECT_MUTATION => {
                if let Some(current) = existing {
                    let actor_id = accepted
                        .as_ref()
                        .and_then(|p| p.deleted_by.clone())
                        .or_else(|| Some(account_id.to_owned()));
                    let actor_name = accepted.as_ref().and_then(|p| p.deleted_by_name.clone());
                    projected.insert(
                        id.clone(),
                        apply_project_overlay(
                            &current,
                            ProjectOverlay::Delete {
                                now,
                                actor_id,
                                actor_name,
                            },
                        ),
                    );
                }
            }
            RESTORE_PROJECT_MUTATION => {
                if let Some(current) = existing
                    && (accepted.is_some()
                        || can_restore_project(&current, Some(account_id), workspace.role, now))
                {
                    projected.insert(
                        id.clone(),
                        apply_project_overlay(&current, ProjectOverlay::Restore { now }),
                    );
                }
            }
            _ => {}
        }
    }

    Ok(projected.into_values().collect())
}

fn apply_evidence_change(
    rows: &mut Vec<Value>,
    project_id: &ProjectId,
    account_id: &AccountId,
    entry: &OutboxEntry,
) {
    let payload = &entry.mutation.payload;
    if payload["projectId"] != project_id.as_str() {
        return;
    }
    let matches = |row: &Value| {
        row["id"] == payload["id"]
            && row["projectId"] == payload["projectId"]
            && row["outcomeId"] == payload["outcomeId"]
    };
    match entry.mutation.mutation_type.as_str() {
        REMOVE_EVIDENCE_MUTATION => rows.retain(|row| !matches(row)),
        ADD_EVIDENCE_MUTATION => {
            let row = if let Some(result) = &entry.result {
                result["evidence"].clone()
            } else {
                let Some(mut fields) = payload.as_object().cloned() else {
                    return;
                };
                fields.insert("createdBy".to_owned(), account_id.as_str().into());
                fields.insert("createdAt".to_owned(), entry.queued_at.into());
                Value::Object(fields)
            };
            if !valid_evidence(&row, true) || !matches(&row) {
                return;
            }
            rows.retain(|existing| !matches(existing));
            rows.push(row);
        }
        _ => {}
    }
}

fn apply_decision_change(
    rows: &mut Vec<ProjectDecision>,
    project: &WorkspaceProject,
    account_id: &AccountId,
    entry: &OutboxEntry,
) {
    let payload = &entry.mutation.payload;
    if payload["projectId"].as_str() != Some(project.id.as_str()) {
        return;
    }
    let Some(id) = payload["id"].as_str() else {
        return;
    };
    if let Some(result) = &entry.result {
        if let Some(value) = result.get("decision")
            && let Ok(row) = ProjectDecision::deserialize(value)
            && row.valid()
            && row.id == id
            && row.project_id == project.id
        {
            rows.retain(|current| current.id != id);
            rows.push(row);
        }
        return;
    }
    let kind = entry.mutation.mutation_type.as_str();
    let current = rows.iter_mut().find(|row| row.id == id);
    if let Some(row) = current {
        if &row.author_account_id != account_id
            && project.lead_account_id.as_ref() != Some(account_id)
        {
            return;
        }
        match kind {
            UPDATE_DECISION_MUTATION if row.taken_back_at.is_none() => {
                if let Some(text) = payload["text"].as_str() {
                    text.trim().clone_into(&mut row.text);
                }
            }
            TAKE_BACK_DECISION_MUTATION => row.taken_back_at = Some(entry.queued_at),
            RESTORE_DECISION_MUTATION => row.taken_back_at = None,
            _ => (),
        }
    } else if kind == ADD_DECISION_MUTATION
        && let Some(text) = payload["text"].as_str()
    {
        rows.push(ProjectDecision {
            id: id.to_owned(),
            project_id: project.id.clone(),
            text: text.trim().to_owned(),
            author_account_id: account_id.clone(),
            created_at: entry.queued_at,
            taken_back_at: None,
        });
    }
}

fn apply_outcome_change(
    rows: &mut Vec<ProjectOutcome>,
    project_id: &ProjectId,
    account_id: &AccountId,
    entry: &OutboxEntry,
) {
    let payload = &entry.mutation.payload;
    if payload["projectId"].as_str() != Some(project_id.as_str()) {
        return;
    }
    let Some(id) = payload["id"].as_str().and_then(|id| id.parse().ok()) else {
        return;
    };
    let current = rows.iter().position(|row| row.id == id);
    // An acknowledged write can arrive before its delta. Its Service result wins.
    if let Some(value) = entry
        .result
        .as_ref()
        .and_then(|result| result.get("outcome"))
    {
        if let Ok(outcome) = ProjectOutcome::deserialize(value)
            && outcome.valid()
            && outcome.id == id
            && outcome.project_id == *project_id
        {
            if let Some(index) = current {
                rows.remove(index);
            }
            if outcome.deleted_at.is_none() {
                let index = rows.partition_point(|row| row.order_key < outcome.order_key);
                rows.insert(index, outcome);
            }
        }
        return;
    }
    let kind = entry.mutation.mutation_type.as_str();
    if kind == ADD_OUTCOME_MUTATION && current.is_none() {
        let Some(sentence) = payload["sentence"].as_str() else {
            return;
        };
        let Some((index, order_key)) = outcome_position(rows, payload) else {
            return;
        };
        let outcome = ProjectOutcome {
            id,
            project_id: project_id.clone(),
            sentence: sentence.trim().to_owned(),
            note: None,
            order_key,
            met_by: None,
            met_at: None,
            deleted_at: None,
        };
        rows.insert(index, outcome);
        return;
    }
    let Some(index) = current else { return };
    let Some(row) = rows.get_mut(index) else {
        return;
    };
    match kind {
        UPDATE_OUTCOME_MUTATION => {
            if let Some(sentence) = payload["sentence"].as_str() {
                sentence.trim().clone_into(&mut row.sentence);
            }
            if let Some(note) = payload.get("note") {
                row.note = note.as_str().map(|value| value.trim().to_owned());
            }
        }
        MARK_MET_MUTATION if row.met_at.is_none() => {
            row.met_at = Some(entry.queued_at);
            row.met_by = Some(account_id.clone());
        }
        REOPEN_OUTCOME_MUTATION => {
            row.met_at = None;
            row.met_by = None;
        }
        DELETE_OUTCOME_MUTATION => {
            rows.remove(index);
        }
        MOVE_OUTCOME_MUTATION => {
            let mut outcome = rows.remove(index);
            if let Some((position, order_key)) = outcome_position(rows, payload) {
                outcome.order_key = order_key;
                rows.insert(position, outcome);
            } else {
                rows.insert(index, outcome);
            }
        }
        _ => {}
    }
}

fn outcome_position(rows: &[ProjectOutcome], payload: &Value) -> Option<(usize, String)> {
    let before = payload["beforeId"].as_str();
    let after = payload["afterId"].as_str();
    let index = if let Some(id) = before {
        rows.iter().position(|row| row.id.as_str() == id)
    } else if let Some(id) = after {
        rows.iter()
            .position(|row| row.id.as_str() == id)
            .map(|index| index + 1)
    } else {
        Some(rows.len())
    };
    let index = index?;
    let previous = index.checked_sub(1).and_then(|i| rows.get(i));
    if after.is_some() && previous.map(|row| row.id.as_str()) != after {
        return None;
    }
    let low = previous.map(|row| row.order_key.as_str());
    let high = rows.get(index).map(|row| row.order_key.as_str());
    let key = preview_sort_key_between(low, high).ok()?;
    Some((index, key))
}

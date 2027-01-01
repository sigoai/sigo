use crate::comments::{
    TaskComment, TaskCommentThread, TaskCommentThreadResolution, TaskCommentThreadView,
};
use crate::deliveries::{TaskDeliveryState, TaskDeliverySummary};
use crate::model::UnsentChange;
use crate::mutations::CacheInfo;
use crate::project_validation::project_short_id;
use crate::projects::{ProjectOutcome, ProjectProgress, ProjectStatus, WorkspaceProject};
use crate::relations::{TaskRelationEntry, TaskRelationSide};
use crate::types::{
    TaskAssignee, TaskLabel, TaskPriority, TaskProjectContext, TaskRow, TaskStatusCategory,
    TaskStatusRole, TaskStatusRow, WorkspaceDocument, WorkspaceDocumentListItem,
};
use sigo_protocol::workspaces::v1::{
    DocumentEntry, DocumentListItemEntry, ProjectEntry, ProjectOutcomeEntry, ProjectProgressEntry,
    ReplicaCacheInfo, TaskAssignee as WireAssignee, TaskCommentEntry, TaskCommentThreadEntry,
    TaskCommentThreadResolutionEntry, TaskEntry, TaskLabelEntry, TaskProjectContextEntry,
    TaskRelationEntry as WireRelation, TaskStatusEntry, UnsentChangeEntry, WorkspaceEntry,
    task_assignee::Target,
};
use sigo_service_client::{Workspace, WorkspaceRole};
use sigo_types::id::{IdError, TaskCommentId, TaskLabelId};

// ---- Protobuf conversions ----

pub fn workspace_role_to_str(role: WorkspaceRole) -> &'static str {
    match role {
        WorkspaceRole::Owner => "owner",
        WorkspaceRole::Member => "member",
        WorkspaceRole::Guest => "guest",
    }
}

pub fn workspace_role_from_str(raw: &str) -> WorkspaceRole {
    match raw {
        "owner" => WorkspaceRole::Owner,
        "guest" => WorkspaceRole::Guest,
        _ => WorkspaceRole::Member,
    }
}

pub fn workspace_to_proto(ws: &Workspace) -> WorkspaceEntry {
    WorkspaceEntry {
        id: ws.id.to_string(),
        name: ws.name.clone(),
        key: ws.key.clone(),
        color: ws.color.clone(),
        version: ws.version,
        role: workspace_role_to_str(ws.role).to_owned(),
        member_count: ws.member_count,
        members_can_invite: ws.members_can_invite,
        can_invite: ws.can_invite,
        created_at: ws.created_at,
        updated_at: ws.updated_at,
    }
}

pub fn workspace_from_proto(entry: WorkspaceEntry) -> Result<Workspace, IdError> {
    Ok(Workspace {
        id: entry.id.parse()?,
        name: entry.name,
        key: entry.key,
        color: entry.color,
        version: entry.version,
        role: workspace_role_from_str(&entry.role),
        member_count: entry.member_count,
        members_can_invite: entry.members_can_invite,
        can_invite: entry.can_invite,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    })
}

pub fn status_to_proto(status: &TaskStatusRow) -> TaskStatusEntry {
    TaskStatusEntry {
        id: status.id.to_string(),
        name: status.name.clone(),
        category: status.category.as_str().to_owned(),
        position: status.position,
        name_key: status.name_key.clone(),
        description: status.description.clone(),
        color: status.color.clone(),
        roles: status
            .roles
            .iter()
            .map(|role| role.as_str().to_owned())
            .collect(),
        has_merged_into_id: status.merged_into_id.is_some(),
        merged_into_id: status
            .merged_into_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_deleted_at: status.deleted_at.is_some(),
        deleted_at: status.deleted_at.unwrap_or(0),
        created_by: status.created_by.clone(),
        updated_by: status.updated_by.clone(),
        created_at: status.created_at,
        updated_at: status.updated_at,
    }
}

pub fn status_from_proto(entry: TaskStatusEntry) -> Result<TaskStatusRow, IdError> {
    let roles: Vec<TaskStatusRole> = entry
        .roles
        .iter()
        .filter_map(|role| TaskStatusRole::parse(role))
        .collect();
    Ok(TaskStatusRow {
        id: entry.id.parse()?,
        name: entry.name,
        name_key: entry.name_key,
        description: entry.description,
        color: entry.color,
        category: TaskStatusCategory::parse(&entry.category)
            .unwrap_or(TaskStatusCategory::Unstarted),
        position: entry.position,
        roles,
        merged_into_id: entry
            .has_merged_into_id
            .then_some(entry.merged_into_id)
            .map(|id| id.parse())
            .transpose()?,
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        created_by: entry.created_by,
        updated_by: entry.updated_by,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    })
}

pub fn task_label_from_proto(entry: TaskLabelEntry) -> Result<TaskLabel, IdError> {
    Ok(TaskLabel {
        id: entry.id.parse()?,
        name: entry.name,
        archived_at: entry.archived.then_some(0),
        deleted_at: None,
        merged_into_id: entry.merged_into_id.map(|id| id.parse()).transpose()?,
    })
}

pub(crate) fn task_label_to_proto(label: TaskLabel) -> TaskLabelEntry {
    TaskLabelEntry {
        id: label.id.into_inner(),
        name: label.name,
        archived: label.archived_at.is_some(),
        merged_into_id: label.merged_into_id.map(TaskLabelId::into_inner),
    }
}

pub fn task_relation_to_proto(entry: TaskRelationEntry) -> WireRelation {
    WireRelation {
        side: entry.side.as_str().to_owned(),
        task_id: entry.task_id.into_inner(),
        identifier: entry.identifier,
        title: entry.title,
        status_id: entry.status_id.into_inner(),
        holds: entry.holds,
    }
}

pub fn task_relation_from_proto(entry: WireRelation) -> Result<TaskRelationEntry, IdError> {
    Ok(TaskRelationEntry {
        side: TaskRelationSide::parse(&entry.side).ok_or(IdError::InvalidFormat {
            id_type: "relation side",
        })?,
        task_id: entry.task_id.parse()?,
        identifier: entry.identifier,
        title: entry.title,
        status_id: entry.status_id.parse()?,
        holds: entry.holds,
    })
}

pub fn task_to_proto(task: &TaskRow) -> TaskEntry {
    TaskEntry {
        id: task.id.to_string(),
        has_number: task.number.is_some(),
        number: task.number.unwrap_or(0),
        has_identifier: task.identifier.is_some(),
        identifier: task.identifier.clone().unwrap_or_default(),
        title: task.title.clone(),
        status_id: task.status_id.to_string(),
        priority: task.priority.as_str().to_owned(),
        assignee: task.assignee.as_ref().map(|assignee| WireAssignee {
            target: Some(match assignee {
                TaskAssignee::Member { account_id } => Target::AccountId(account_id.to_string()),
                TaskAssignee::Bot { bot_id } => Target::BotId(bot_id.to_string()),
            }),
        }),
        delivery: task.delivery.map(|delivery| {
            sigo_protocol::workspaces::v1::TaskDeliverySummaryEntry {
                revision: i64::from(delivery.revision),
                state: delivery.state.as_str().to_owned(),
            }
        }),
        work: task
            .work
            .as_ref()
            .map(|work| sigo_protocol::workspaces::v1::TaskWorkEntry {
                id: work.id.to_string(),
                environment_id: work.environment_id.to_string(),
                environment_name: work.environment_name.clone(),
                agent_name: work.agent_name.clone(),
                started_at: i64::try_from(work.started_at).unwrap_or(i64::MAX),
            }),
        has_due_date: task.due_date.is_some(),
        due_date: task.due_date.clone().unwrap_or_default(),
        description_markdown: task.description_markdown.clone(),
        description_source: task.description_source.clone(),
        outcome_id: task.outcome_id.as_ref().map(ToString::to_string),
        has_project_id: task.project_id.is_some(),
        project_id: task
            .project_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_parent_task_id: task.parent_task_id.is_some(),
        parent_task_id: task
            .parent_task_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        created_by: task.created_by.clone(),
        created_at: task.created_at,
        updated_at: task.updated_at,
        has_deleted_at: task.deleted_at.is_some(),
        deleted_at: task.deleted_at.unwrap_or(0),
        has_deleted_by: task.deleted_by.is_some(),
        deleted_by: task
            .deleted_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_sub_task_order_key: task.sub_task_order_key.is_some(),
        sub_task_order_key: task.sub_task_order_key.clone().unwrap_or_default(),
        manual_order_key: task.manual_order_key.clone(),
        label_ids: task.label_ids.iter().map(ToString::to_string).collect(),
        ..TaskEntry::default()
    }
}

pub fn task_from_proto(entry: TaskEntry) -> Result<TaskRow, IdError> {
    Ok(TaskRow {
        id: entry.id.parse()?,
        number: entry.has_number.then_some(entry.number),
        identifier: entry.has_identifier.then_some(entry.identifier),
        title: entry.title,
        status_id: entry.status_id.parse()?,
        priority: TaskPriority::parse(&entry.priority).unwrap_or(TaskPriority::None),
        assignee: match entry.assignee.and_then(|assignee| assignee.target) {
            Some(Target::AccountId(id)) => Some(TaskAssignee::Member {
                account_id: id.parse()?,
            }),
            Some(Target::BotId(id)) => Some(TaskAssignee::Bot {
                bot_id: id.parse()?,
            }),
            None => None,
        },
        delivery: entry.delivery.and_then(|delivery| {
            Some(TaskDeliverySummary {
                revision: delivery.revision.try_into().ok()?,
                state: TaskDeliveryState::parse(&delivery.state)?,
            })
        }),
        work: entry
            .work
            .map(|work| -> Result<_, IdError> {
                Ok(crate::TaskWork {
                    id: work.id.parse()?,
                    environment_id: work.environment_id.parse()?,
                    environment_name: work.environment_name,
                    agent_name: work.agent_name,
                    started_at: u64::try_from(work.started_at).map_err(|_| {
                        IdError::InvalidFormat {
                            id_type: "startedAt",
                        }
                    })?,
                })
            })
            .transpose()?,
        due_date: entry.has_due_date.then_some(entry.due_date),
        description_markdown: entry.description_markdown,
        description_source: entry.description_source,
        outcome_id: entry.outcome_id.map(|id| id.parse()).transpose()?,
        project_id: entry
            .has_project_id
            .then_some(entry.project_id)
            .map(|id| id.parse())
            .transpose()?,
        parent_task_id: entry
            .has_parent_task_id
            .then_some(entry.parent_task_id)
            .map(|id| id.parse())
            .transpose()?,
        sub_task_order_key: entry
            .has_sub_task_order_key
            .then_some(entry.sub_task_order_key),
        manual_order_key: if entry.manual_order_key.is_empty() {
            "aV".to_owned()
        } else {
            entry.manual_order_key
        },
        label_ids: entry
            .label_ids
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
        created_by: entry.created_by,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry
            .has_deleted_by
            .then_some(entry.deleted_by)
            .map(|id| id.parse())
            .transpose()?,
    })
}

pub fn comment_thread_to_proto(view: &TaskCommentThreadView) -> TaskCommentThreadEntry {
    TaskCommentThreadEntry {
        id: view.thread.id.to_string(),
        task_id: view.thread.task_id.to_string(),
        resolution: view.thread.resolution.as_ref().map(|resolution| {
            TaskCommentThreadResolutionEntry {
                resolved_by: resolution.resolved_by.to_string(),
                resolved_by_name: resolution.resolved_by_name.clone(),
                resolved_at: resolution.resolved_at,
                conclusion_id: resolution.conclusion_id.as_ref().map(ToString::to_string),
            }
        }),
        comments: view.comments.iter().map(comment_to_proto).collect(),
    }
}

pub fn comment_thread_from_proto(
    entry: TaskCommentThreadEntry,
) -> Result<TaskCommentThreadView, IdError> {
    let id: TaskCommentId = entry.id.parse()?;
    let resolution = entry
        .resolution
        .map(|resolution| {
            Ok::<_, IdError>(TaskCommentThreadResolution {
                resolved_by: resolution.resolved_by.parse()?,
                resolved_by_name: resolution.resolved_by_name,
                resolved_at: resolution.resolved_at,
                conclusion_id: resolution.conclusion_id.map(|id| id.parse()).transpose()?,
            })
        })
        .transpose()?;
    Ok(TaskCommentThreadView {
        comments: entry
            .comments
            .into_iter()
            .map(|comment| comment_from_proto(comment, &id))
            .collect::<Result<_, _>>()?,
        thread: TaskCommentThread {
            id,
            task_id: entry.task_id.parse()?,
            resolution,
        },
    })
}

pub(crate) fn comment_to_proto(comment: &TaskComment) -> TaskCommentEntry {
    TaskCommentEntry {
        id: comment.id.to_string(),
        task_id: comment.task_id.to_string(),
        body: comment.body.clone().unwrap_or_default(),
        author_id: comment.author_id.to_string(),
        created_at: comment.created_at,
        author_name: comment.author_name.clone(),
        via: comment.via.clone(),
        edited_at: comment.edited_at,
        deleted_at: comment.deleted_at,
    }
}

fn comment_from_proto(
    entry: TaskCommentEntry,
    thread_id: &TaskCommentId,
) -> Result<TaskComment, IdError> {
    Ok(TaskComment {
        id: entry.id.parse()?,
        task_id: entry.task_id.parse()?,
        thread_id: thread_id.clone(),
        body: entry.deleted_at.is_none().then_some(entry.body),
        author_id: entry.author_id.parse()?,
        author_name: entry.author_name,
        via: entry.via,
        created_at: entry.created_at,
        edited_at: entry.edited_at,
        deleted_at: entry.deleted_at,
    })
}

pub fn project_context_to_proto(ctx: &TaskProjectContext) -> TaskProjectContextEntry {
    TaskProjectContextEntry {
        id: ctx.id.to_string(),
        brief_markdown: ctx.brief_markdown.clone(),
        has_default_repository: ctx.default_repository.is_some(),
        default_repository: ctx.default_repository.clone().unwrap_or_default(),
    }
}

pub fn project_context_from_proto(
    entry: TaskProjectContextEntry,
) -> Result<TaskProjectContext, IdError> {
    Ok(TaskProjectContext {
        id: entry.id.parse()?,
        brief_markdown: entry.brief_markdown,
        default_repository: entry
            .has_default_repository
            .then_some(entry.default_repository),
    })
}

pub fn cache_to_proto(cache: CacheInfo) -> ReplicaCacheInfo {
    ReplicaCacheInfo {
        synced_at_ms: cache.synced_at.0,
        age_ms: cache.age_ms,
        current: cache.current,
    }
}

pub fn cache_from_proto(entry: ReplicaCacheInfo) -> CacheInfo {
    CacheInfo {
        synced_at: sigo_types::time::UnixMs(entry.synced_at_ms),
        age_ms: entry.age_ms,
        current: entry.current,
    }
}

pub fn document_list_item_to_proto(item: &WorkspaceDocumentListItem) -> DocumentListItemEntry {
    DocumentListItemEntry {
        id: item.id.to_string(),
        title: item.title.clone(),
        has_parent_id: item.parent_id.is_some(),
        parent_id: item
            .parent_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_project_id: item.project_id.is_some(),
        project_id: item
            .project_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        created_at: item.created_at,
        updated_at: item.updated_at,
        short_id: item.short_id.to_string(),
        sort_key: item.sort_key.clone(),
        has_icon: item.icon.is_some(),
        icon: item.icon.clone().unwrap_or_default(),
        has_created_by: item.created_by.is_some(),
        created_by: item
            .created_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_last_edited_by: item.last_edited_by.is_some(),
        last_edited_by: item
            .last_edited_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_last_edited_at: item.last_edited_at.is_some(),
        last_edited_at: item.last_edited_at.unwrap_or(0),
        has_deleted_at: item.deleted_at.is_some(),
        deleted_at: item.deleted_at.unwrap_or(0),
        has_deleted_by: item.deleted_by.is_some(),
        deleted_by: item
            .deleted_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_deleted_by_name: item.deleted_by_name.is_some(),
        deleted_by_name: item.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: item.delete_root_id.is_some(),
        delete_root_id: item
            .delete_root_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
    }
}

pub fn document_list_item_from_proto(
    entry: DocumentListItemEntry,
) -> Result<WorkspaceDocumentListItem, IdError> {
    Ok(WorkspaceDocumentListItem {
        id: entry.id.parse()?,
        short_id: entry.short_id.into(),
        parent_id: entry
            .has_parent_id
            .then_some(entry.parent_id)
            .map(|id| id.parse())
            .transpose()?,
        sort_key: entry.sort_key,
        project_id: entry
            .has_project_id
            .then_some(entry.project_id)
            .map(|id| id.parse())
            .transpose()?,
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry
            .has_created_by
            .then_some(entry.created_by)
            .map(|id| id.parse())
            .transpose()?,
        last_edited_by: entry
            .has_last_edited_by
            .then_some(entry.last_edited_by)
            .map(|id| id.parse())
            .transpose()?,
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry
            .has_deleted_by
            .then_some(entry.deleted_by)
            .map(|id| id.parse())
            .transpose()?,
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry
            .has_delete_root_id
            .then_some(entry.delete_root_id)
            .map(|id| id.parse())
            .transpose()?,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    }
    .with_defaults())
}

pub fn document_to_proto(doc: &WorkspaceDocument) -> DocumentEntry {
    DocumentEntry {
        id: doc.id.to_string(),
        title: doc.title.clone(),
        has_parent_id: doc.parent_id.is_some(),
        parent_id: doc
            .parent_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_project_id: doc.project_id.is_some(),
        project_id: doc
            .project_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        markdown: doc.markdown.clone(),
        short_id: doc.short_id.to_string(),
        sort_key: doc.sort_key.clone(),
        has_icon: doc.icon.is_some(),
        icon: doc.icon.clone().unwrap_or_default(),
        has_created_by: doc.created_by.is_some(),
        created_by: doc
            .created_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_last_edited_by: doc.last_edited_by.is_some(),
        last_edited_by: doc
            .last_edited_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_last_edited_at: doc.last_edited_at.is_some(),
        last_edited_at: doc.last_edited_at.unwrap_or(0),
        has_deleted_at: doc.deleted_at.is_some(),
        deleted_at: doc.deleted_at.unwrap_or(0),
        has_deleted_by: doc.deleted_by.is_some(),
        deleted_by: doc
            .deleted_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_deleted_by_name: doc.deleted_by_name.is_some(),
        deleted_by_name: doc.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: doc.delete_root_id.is_some(),
        delete_root_id: doc
            .delete_root_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        plain_text: doc.plain_text.clone(),
        block_count: doc.block_count,
        word_count: doc.word_count,
        revision_number: doc.revision_number,
    }
}

pub fn document_from_proto(entry: DocumentEntry) -> Result<WorkspaceDocument, IdError> {
    Ok(WorkspaceDocument {
        id: entry.id.parse()?,
        short_id: entry.short_id.into(),
        parent_id: entry
            .has_parent_id
            .then_some(entry.parent_id)
            .map(|id| id.parse())
            .transpose()?,
        sort_key: entry.sort_key,
        project_id: entry
            .has_project_id
            .then_some(entry.project_id)
            .map(|id| id.parse())
            .transpose()?,
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry
            .has_created_by
            .then_some(entry.created_by)
            .map(|id| id.parse())
            .transpose()?,
        last_edited_by: entry
            .has_last_edited_by
            .then_some(entry.last_edited_by)
            .map(|id| id.parse())
            .transpose()?,
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry
            .has_deleted_by
            .then_some(entry.deleted_by)
            .map(|id| id.parse())
            .transpose()?,
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry
            .has_delete_root_id
            .then_some(entry.delete_root_id)
            .map(|id| id.parse())
            .transpose()?,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        markdown: entry.markdown,
        plain_text: entry.plain_text,
        block_count: entry.block_count,
        word_count: entry.word_count,
        revision_number: entry.revision_number,
    }
    .with_defaults())
}

// ---- Protobuf conversions ----

pub fn project_to_proto(project: &WorkspaceProject) -> ProjectEntry {
    ProjectEntry {
        id: project.id.to_string(),
        short_id: project.short_id.to_string(),
        name: project.name.clone(),
        summary: project.summary.clone(),
        has_icon: project.icon.is_some(),
        icon: project.icon.clone().unwrap_or_default(),
        color: project.color.clone(),
        brief_markdown: project.brief_markdown.clone(),
        status: project.status.as_str().to_owned(),
        has_lead_account_id: project.lead_account_id.is_some(),
        lead_account_id: project
            .lead_account_id
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_target_date: project.target_date.is_some(),
        target_date: project.target_date.clone().unwrap_or_default(),
        repositories: project.repositories.clone(),
        has_created_by: project.created_by.is_some(),
        created_by: project
            .created_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        created_at: project.created_at,
        has_started_at: project.started_at.is_some(),
        started_at: project.started_at.unwrap_or(0),
        has_closed_at: project.closed_at.is_some(),
        closed_at: project.closed_at.unwrap_or(0),
        has_deleted_at: project.deleted_at.is_some(),
        deleted_at: project.deleted_at.unwrap_or(0),
        has_deleted_by: project.deleted_by.is_some(),
        deleted_by: project
            .deleted_by
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        has_deleted_by_name: project.deleted_by_name.is_some(),
        deleted_by_name: project.deleted_by_name.clone().unwrap_or_default(),
        updated_at: project.updated_at,
    }
}

pub fn project_from_proto(entry: ProjectEntry) -> Result<WorkspaceProject, IdError> {
    let short_id = if entry.short_id.is_empty() {
        project_short_id(&entry.id.parse()?)
    } else {
        entry.short_id.into()
    };
    Ok(WorkspaceProject {
        id: entry.id.parse()?,
        short_id,
        name: entry.name,
        summary: entry.summary,
        icon: entry.has_icon.then_some(entry.icon),
        color: if entry.color.is_empty() {
            "tile-1".to_owned()
        } else {
            entry.color
        },
        brief_markdown: entry.brief_markdown,
        status: ProjectStatus::parse(&entry.status).unwrap_or(ProjectStatus::Planned),
        lead_account_id: entry
            .has_lead_account_id
            .then_some(entry.lead_account_id)
            .map(|id| id.parse())
            .transpose()?,
        target_date: entry.has_target_date.then_some(entry.target_date),
        repositories: entry.repositories,
        created_by: entry
            .has_created_by
            .then_some(entry.created_by)
            .map(|id| id.parse())
            .transpose()?,
        created_at: entry.created_at,
        started_at: entry.has_started_at.then_some(entry.started_at),
        closed_at: entry.has_closed_at.then_some(entry.closed_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry
            .has_deleted_by
            .then_some(entry.deleted_by)
            .map(|id| id.parse())
            .transpose()?,
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        updated_at: entry.updated_at,
    })
}

pub fn project_outcome_to_proto(outcome: &ProjectOutcome) -> ProjectOutcomeEntry {
    ProjectOutcomeEntry {
        id: outcome.id.clone(),
        project_id: outcome.project_id.to_string(),
        sentence: outcome.sentence.clone(),
        note: outcome.note.clone(),
        order_key: outcome.order_key.clone(),
        met_by: outcome.met_by.as_ref().map(ToString::to_string),
        met_at: outcome.met_at,
        deleted_at: outcome.deleted_at,
    }
}

pub fn project_outcome_from_proto(entry: ProjectOutcomeEntry) -> Result<ProjectOutcome, IdError> {
    Ok(ProjectOutcome {
        id: entry.id,
        project_id: entry.project_id.parse()?,
        sentence: entry.sentence,
        note: entry.note,
        order_key: entry.order_key,
        met_by: entry.met_by.map(|id| id.parse()).transpose()?,
        met_at: entry.met_at,
        deleted_at: entry.deleted_at,
    })
}

pub fn project_progress_to_proto(progress: ProjectProgress) -> ProjectProgressEntry {
    ProjectProgressEntry {
        completed: progress.completed,
        total: progress.total,
        has_ratio: progress.ratio.is_some(),
        ratio: progress.ratio.unwrap_or(0.0),
    }
}

pub fn project_progress_from_proto(entry: ProjectProgressEntry) -> ProjectProgress {
    ProjectProgress {
        completed: entry.completed,
        total: entry.total,
        ratio: entry.has_ratio.then_some(entry.ratio),
    }
}

#[must_use]
pub(crate) fn unsent_change_to_proto(change: &UnsentChange) -> UnsentChangeEntry {
    UnsentChangeEntry {
        mutation_id: change.mutation.mutation_id.to_string(),
        workspace_id: change.workspace.id.to_string(),
        workspace_key: change.workspace.key.clone(),
        workspace_name: change.workspace.name.clone(),
        mutation_type: change.mutation.mutation_type.clone(),
        payload_json: change.mutation.payload.to_string(),
        queued_at: change.queued_at,
        refusal: change.refusal.clone(),
        state: change.state.into(),
        recovery_generation: change.recovery_generation,
    }
}

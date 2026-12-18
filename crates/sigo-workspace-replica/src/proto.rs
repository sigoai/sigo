use crate::mutations::CacheInfo;
use crate::project_validation::project_short_id;
use crate::projects::{ProjectProgress, ProjectStatus, WorkspaceProject};
use crate::types::{
    TaskComment, TaskPriority, TaskProjectContext, TaskRow, TaskStatusCategory, TaskStatusRole,
    TaskStatusRow, WorkspaceDocument, WorkspaceDocumentListItem, task_status_anchor_from_roles,
    task_status_is_default_from_roles,
};
use sigo_protocol::workspaces::v1::{
    DocumentEntry, DocumentListItemEntry, ProjectEntry, ProjectProgressEntry, ReplicaCacheInfo,
    TaskCommentEntry, TaskEntry, TaskProjectContextEntry, TaskStatusEntry, WorkspaceEntry,
};
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};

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
        id: ws.id.clone(),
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

pub fn workspace_from_proto(entry: WorkspaceEntry) -> Workspace {
    Workspace {
        id: entry.id,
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
    }
}

pub fn status_to_proto(status: &TaskStatusRow) -> TaskStatusEntry {
    let legacy_anchor = task_status_anchor_from_roles(&status.roles);
    TaskStatusEntry {
        id: status.id.clone(),
        name: status.name.clone(),
        category: status.category.as_str().to_owned(),
        position: status.position,
        has_anchor: legacy_anchor.is_some(),
        anchor: legacy_anchor.unwrap_or_default().to_owned(),
        is_default: task_status_is_default_from_roles(&status.roles),
        name_key: status.name_key.clone(),
        description: status.description.clone(),
        color: status.color.clone(),
        roles: status
            .roles
            .iter()
            .map(|role| role.as_str().to_owned())
            .collect(),
        has_merged_into_id: status.merged_into_id.is_some(),
        merged_into_id: status.merged_into_id.clone().unwrap_or_default(),
        has_deleted_at: status.deleted_at.is_some(),
        deleted_at: status.deleted_at.unwrap_or(0),
        created_by: status.created_by.clone(),
        updated_by: status.updated_by.clone(),
        created_at: status.created_at,
        updated_at: status.updated_at,
    }
}

pub fn status_from_proto(entry: TaskStatusEntry) -> TaskStatusRow {
    let roles: Vec<TaskStatusRole> = entry
        .roles
        .iter()
        .filter_map(|role| TaskStatusRole::parse(role))
        .collect();
    let anchor = task_status_anchor_from_roles(&roles).map(ToOwned::to_owned);
    let is_default = task_status_is_default_from_roles(&roles);
    TaskStatusRow {
        id: entry.id,
        name: entry.name,
        name_key: entry.name_key,
        description: entry.description,
        color: entry.color,
        category: TaskStatusCategory::parse(&entry.category)
            .unwrap_or(TaskStatusCategory::Unstarted),
        position: entry.position,
        roles,
        merged_into_id: entry.has_merged_into_id.then_some(entry.merged_into_id),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        anchor,
        is_default,
        created_by: entry.created_by,
        updated_by: entry.updated_by,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    }
}

pub fn task_to_proto(task: &TaskRow) -> TaskEntry {
    TaskEntry {
        id: task.id.clone(),
        has_number: task.number.is_some(),
        number: task.number.unwrap_or(0),
        has_identifier: task.identifier.is_some(),
        identifier: task.identifier.clone().unwrap_or_default(),
        title: task.title.clone(),
        status_id: task.status_id.clone(),
        priority: task.priority.as_str().to_owned(),
        has_owner_id: task.owner_id.is_some(),
        owner_id: task.owner_id.clone().unwrap_or_default(),
        has_due_date: task.due_date.is_some(),
        due_date: task.due_date.clone().unwrap_or_default(),
        description_markdown: task.description_markdown.clone(),
        description_source: task.description_source.clone(),
        has_project_id: task.project_id.is_some(),
        project_id: task.project_id.clone().unwrap_or_default(),
        has_parent_task_id: task.parent_task_id.is_some(),
        parent_task_id: task.parent_task_id.clone().unwrap_or_default(),
        created_by: task.created_by.clone(),
        created_at: task.created_at,
        updated_at: task.updated_at,
        has_deleted_at: task.deleted_at.is_some(),
        deleted_at: task.deleted_at.unwrap_or(0),
        has_deleted_by: task.deleted_by.is_some(),
        deleted_by: task.deleted_by.clone().unwrap_or_default(),
        has_sort_key: task.sort_key.is_some(),
        sort_key: task.sort_key.clone().unwrap_or_default(),
    }
}

pub fn task_from_proto(entry: TaskEntry) -> TaskRow {
    TaskRow {
        id: entry.id,
        number: entry.has_number.then_some(entry.number),
        identifier: entry.has_identifier.then_some(entry.identifier),
        title: entry.title,
        status_id: entry.status_id,
        priority: TaskPriority::parse(&entry.priority).unwrap_or(TaskPriority::None),
        owner_id: entry.has_owner_id.then_some(entry.owner_id),
        due_date: entry.has_due_date.then_some(entry.due_date),
        description_markdown: entry.description_markdown,
        description_source: entry.description_source,
        project_id: entry.has_project_id.then_some(entry.project_id),
        parent_task_id: entry.has_parent_task_id.then_some(entry.parent_task_id),
        sort_key: entry.has_sort_key.then_some(entry.sort_key),
        created_by: entry.created_by,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
    }
}

pub fn comment_to_proto(comment: &TaskComment) -> TaskCommentEntry {
    TaskCommentEntry {
        id: comment.id.clone(),
        task_id: comment.task_id.clone(),
        body: comment.body.clone(),
        author_id: comment.author_id.clone(),
        created_at: comment.created_at,
    }
}

pub fn comment_from_proto(entry: TaskCommentEntry) -> TaskComment {
    TaskComment {
        id: entry.id,
        task_id: entry.task_id,
        body: entry.body,
        author_id: entry.author_id,
        created_at: entry.created_at,
    }
}

pub fn project_context_to_proto(ctx: &TaskProjectContext) -> TaskProjectContextEntry {
    TaskProjectContextEntry {
        id: ctx.id.clone(),
        brief_markdown: ctx.brief_markdown.clone(),
        has_default_repository: ctx.default_repository.is_some(),
        default_repository: ctx.default_repository.clone().unwrap_or_default(),
    }
}

pub fn project_context_from_proto(entry: TaskProjectContextEntry) -> TaskProjectContext {
    TaskProjectContext {
        id: entry.id,
        brief_markdown: entry.brief_markdown,
        default_repository: entry
            .has_default_repository
            .then_some(entry.default_repository),
    }
}

pub fn cache_to_proto(cache: CacheInfo) -> ReplicaCacheInfo {
    ReplicaCacheInfo {
        synced_at_ms: cache.synced_at.0,
        age_ms: cache.age_ms,
    }
}

pub fn cache_from_proto(entry: ReplicaCacheInfo) -> CacheInfo {
    CacheInfo {
        synced_at: sigo_types::time::UnixMs(entry.synced_at_ms),
        age_ms: entry.age_ms,
    }
}

pub fn document_list_item_to_proto(item: &WorkspaceDocumentListItem) -> DocumentListItemEntry {
    DocumentListItemEntry {
        id: item.id.clone(),
        title: item.title.clone(),
        has_parent_id: item.parent_id.is_some(),
        parent_id: item.parent_id.clone().unwrap_or_default(),
        has_project_id: item.project_id.is_some(),
        project_id: item.project_id.clone().unwrap_or_default(),
        created_at: item.created_at,
        updated_at: item.updated_at,
        short_id: item.short_id.clone(),
        sort_key: item.sort_key.clone(),
        has_icon: item.icon.is_some(),
        icon: item.icon.clone().unwrap_or_default(),
        has_created_by: item.created_by.is_some(),
        created_by: item.created_by.clone().unwrap_or_default(),
        has_last_edited_by: item.last_edited_by.is_some(),
        last_edited_by: item.last_edited_by.clone().unwrap_or_default(),
        has_last_edited_at: item.last_edited_at.is_some(),
        last_edited_at: item.last_edited_at.unwrap_or(0),
        has_deleted_at: item.deleted_at.is_some(),
        deleted_at: item.deleted_at.unwrap_or(0),
        has_deleted_by: item.deleted_by.is_some(),
        deleted_by: item.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: item.deleted_by_name.is_some(),
        deleted_by_name: item.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: item.delete_root_id.is_some(),
        delete_root_id: item.delete_root_id.clone().unwrap_or_default(),
    }
}

pub fn document_list_item_from_proto(entry: DocumentListItemEntry) -> WorkspaceDocumentListItem {
    WorkspaceDocumentListItem {
        id: entry.id,
        short_id: entry.short_id,
        parent_id: entry.has_parent_id.then_some(entry.parent_id),
        sort_key: entry.sort_key,
        project_id: entry.has_project_id.then_some(entry.project_id),
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry.has_created_by.then_some(entry.created_by),
        last_edited_by: entry.has_last_edited_by.then_some(entry.last_edited_by),
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry.has_delete_root_id.then_some(entry.delete_root_id),
        created_at: entry.created_at,
        updated_at: entry.updated_at,
    }
    .with_defaults()
}

pub fn document_to_proto(doc: &WorkspaceDocument) -> DocumentEntry {
    DocumentEntry {
        id: doc.id.clone(),
        title: doc.title.clone(),
        has_parent_id: doc.parent_id.is_some(),
        parent_id: doc.parent_id.clone().unwrap_or_default(),
        has_project_id: doc.project_id.is_some(),
        project_id: doc.project_id.clone().unwrap_or_default(),
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        markdown: doc.markdown.clone(),
        short_id: doc.short_id.clone(),
        sort_key: doc.sort_key.clone(),
        has_icon: doc.icon.is_some(),
        icon: doc.icon.clone().unwrap_or_default(),
        has_created_by: doc.created_by.is_some(),
        created_by: doc.created_by.clone().unwrap_or_default(),
        has_last_edited_by: doc.last_edited_by.is_some(),
        last_edited_by: doc.last_edited_by.clone().unwrap_or_default(),
        has_last_edited_at: doc.last_edited_at.is_some(),
        last_edited_at: doc.last_edited_at.unwrap_or(0),
        has_deleted_at: doc.deleted_at.is_some(),
        deleted_at: doc.deleted_at.unwrap_or(0),
        has_deleted_by: doc.deleted_by.is_some(),
        deleted_by: doc.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: doc.deleted_by_name.is_some(),
        deleted_by_name: doc.deleted_by_name.clone().unwrap_or_default(),
        has_delete_root_id: doc.delete_root_id.is_some(),
        delete_root_id: doc.delete_root_id.clone().unwrap_or_default(),
        plain_text: doc.plain_text.clone(),
        block_count: doc.block_count,
        word_count: doc.word_count,
        revision_number: doc.revision_number,
    }
}

pub fn document_from_proto(entry: DocumentEntry) -> WorkspaceDocument {
    WorkspaceDocument {
        id: entry.id,
        short_id: entry.short_id,
        parent_id: entry.has_parent_id.then_some(entry.parent_id),
        sort_key: entry.sort_key,
        project_id: entry.has_project_id.then_some(entry.project_id),
        title: entry.title,
        icon: entry.has_icon.then_some(entry.icon),
        created_by: entry.has_created_by.then_some(entry.created_by),
        last_edited_by: entry.has_last_edited_by.then_some(entry.last_edited_by),
        last_edited_at: entry.has_last_edited_at.then_some(entry.last_edited_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        delete_root_id: entry.has_delete_root_id.then_some(entry.delete_root_id),
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        markdown: entry.markdown,
        plain_text: entry.plain_text,
        block_count: entry.block_count,
        word_count: entry.word_count,
        revision_number: entry.revision_number,
    }
    .with_defaults()
}

// ---- Protobuf conversions ----

pub fn project_to_proto(project: &WorkspaceProject) -> ProjectEntry {
    ProjectEntry {
        id: project.id.clone(),
        short_id: project.short_id.clone(),
        name: project.name.clone(),
        summary: project.summary.clone(),
        has_icon: project.icon.is_some(),
        icon: project.icon.clone().unwrap_or_default(),
        color: project.color.clone(),
        brief_markdown: project.brief_markdown.clone(),
        status: project.status.as_str().to_owned(),
        has_lead_account_id: project.lead_account_id.is_some(),
        lead_account_id: project.lead_account_id.clone().unwrap_or_default(),
        has_target_date: project.target_date.is_some(),
        target_date: project.target_date.clone().unwrap_or_default(),
        repositories: project.repositories.clone(),
        has_created_by: project.created_by.is_some(),
        created_by: project.created_by.clone().unwrap_or_default(),
        created_at: project.created_at,
        has_started_at: project.started_at.is_some(),
        started_at: project.started_at.unwrap_or(0),
        has_closed_at: project.closed_at.is_some(),
        closed_at: project.closed_at.unwrap_or(0),
        has_deleted_at: project.deleted_at.is_some(),
        deleted_at: project.deleted_at.unwrap_or(0),
        has_deleted_by: project.deleted_by.is_some(),
        deleted_by: project.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: project.deleted_by_name.is_some(),
        deleted_by_name: project.deleted_by_name.clone().unwrap_or_default(),
        updated_at: project.updated_at,
    }
}

pub fn project_from_proto(entry: ProjectEntry) -> WorkspaceProject {
    let short_id = if entry.short_id.is_empty() {
        project_short_id(&entry.id)
    } else {
        entry.short_id
    };
    WorkspaceProject {
        id: entry.id,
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
        lead_account_id: entry.has_lead_account_id.then_some(entry.lead_account_id),
        target_date: entry.has_target_date.then_some(entry.target_date),
        repositories: entry.repositories,
        created_by: entry.has_created_by.then_some(entry.created_by),
        created_at: entry.created_at,
        started_at: entry.has_started_at.then_some(entry.started_at),
        closed_at: entry.has_closed_at.then_some(entry.closed_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        updated_at: entry.updated_at,
    }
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

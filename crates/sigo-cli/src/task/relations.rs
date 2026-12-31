//! The relations that `sigo task create` and `sigo task edit` set (ADR-0132).

use serde_json::{Map, Value, json};
use sigo_types::id::TaskId;
use sigo_workspace_replica::{
    ChangeTaskRelations, TaskListRow, TaskRelation, TaskRelationEntry, TaskRelationKind,
    TaskRelationSide,
};

use super::fields::find_task;
use crate::codes::ErrorCode;
use crate::output::CliError;
use crate::workspace::sanitize_display;

#[derive(Debug, Default, clap::Args)]
pub struct RelationOptions {
    /// A Task that has to deliver before work on this one can start. Repeat for each.
    #[arg(long, value_name = "TASK")]
    pub blocked_by: Vec<String>,
    /// A Task that is worth reading with this one. Repeat for each.
    #[arg(long, value_name = "TASK")]
    pub related_to: Vec<String>,
    /// The Task that this one repeats. This one goes to the status for duplicates. With `edit`, none
    /// takes the relation away.
    #[arg(long, value_name = "TASK")]
    pub duplicate_of: Option<String>,
}

impl RelationOptions {
    pub(super) fn is_empty(&self) -> bool {
        self.blocked_by.is_empty() && self.related_to.is_empty() && self.duplicate_of.is_none()
    }

    /// What the options set on `task`.
    pub(super) fn resolve(
        &self,
        task: &TaskId,
        tasks: &[TaskListRow],
    ) -> Result<Vec<TaskRelation>, CliError> {
        let named = self
            .blocked_by
            .iter()
            .map(|raw| (TaskRelationKind::BlockedBy, raw));
        let named = named.chain(
            self.related_to
                .iter()
                .map(|raw| (TaskRelationKind::RelatedTo, raw)),
        );
        let named = named.chain(
            self.duplicate_of
                .iter()
                .map(|raw| (TaskRelationKind::DuplicateOf, raw)),
        );
        named
            .map(|(kind, raw)| {
                let related = find_task(tasks, raw).ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Usage,
                        format!(
                            "No Task of this Workspace matches \"{}\".",
                            sanitize_display(raw)
                        ),
                        "sigo task list",
                    )
                })?;
                Ok(TaskRelation {
                    kind,
                    task_id: task.clone(),
                    related_task_id: related.id.clone(),
                })
            })
            .collect()
    }
}

/// The relation on `side` of `task` with the Task that `raw` names.
pub(super) fn existing_relation(
    task: &TaskId,
    relations: &[TaskRelationEntry],
    side: TaskRelationSide,
    raw: &str,
) -> Result<TaskRelation, CliError> {
    let raw = raw.trim();
    relations
        .iter()
        .filter(|entry| entry.side == side)
        .find(|entry| {
            let identifier = entry.identifier.as_deref();
            entry.task_id.as_str() == raw
                || identifier.is_some_and(|it| it.eq_ignore_ascii_case(raw))
        })
        .and_then(|entry| relation_of(task, entry))
        .ok_or_else(|| {
            CliError::new(
                ErrorCode::Usage,
                format!(
                    "This Task has no \"{}\" relation with {}.",
                    side.label(),
                    sanitize_display(raw)
                ),
                "sigo task view shows the relations of a Task.",
            )
        })
}

/// The relation as it is stored, for a side on which `task` comes first.
pub(super) fn relation_of(task: &TaskId, entry: &TaskRelationEntry) -> Option<TaskRelation> {
    let kind = match entry.side {
        TaskRelationSide::BlockedBy => TaskRelationKind::BlockedBy,
        TaskRelationSide::RelatedTo => TaskRelationKind::RelatedTo,
        TaskRelationSide::DuplicateOf => TaskRelationKind::DuplicateOf,
        TaskRelationSide::Blocking | TaskRelationSide::Duplicates => return None,
    };
    Some(TaskRelation {
        kind,
        task_id: task.clone(),
        related_task_id: entry.task_id.clone(),
    })
}

pub(super) fn payload(change: &ChangeTaskRelations) -> Map<String, Value> {
    match json!(change) {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

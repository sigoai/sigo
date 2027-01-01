//! Relations between the Tasks of one Workspace (Design Decision 0072, ADR-0132), as in
//! `contexts/tasks/src/domain/task-relations.ts`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use sigo_types::id::{AccountId, TaskId, TaskStatusId};

use crate::mutations::{OutboxEntry, ReplicaValidationError};

/// Most relations that one write may set or take away.
pub const TASK_RELATION_CHANGE_LIMIT: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskRelationKind {
    BlockedBy,
    RelatedTo,
    DuplicateOf,
}

impl TaskRelationKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::BlockedBy => "blocked_by",
            Self::RelatedTo => "related_to",
            Self::DuplicateOf => "duplicate_of",
        }
    }
}

/// `task_id` is blocked by, related to, or a duplicate of `related_task_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRelation {
    pub kind: TaskRelationKind,
    pub task_id: TaskId,
    pub related_task_id: TaskId,
}

impl TaskRelation {
    /// The one form of a relation: `Related to` has no direction, so its smaller ID comes first.
    #[must_use]
    pub fn normalized(self) -> Self {
        if self.kind == TaskRelationKind::RelatedTo && self.related_task_id < self.task_id {
            Self {
                kind: self.kind,
                task_id: self.related_task_id,
                related_task_id: self.task_id,
            }
        } else {
            self
        }
    }

    /// Derived, so that two people who set the same relation write the same row.
    fn row_id(&self) -> String {
        let Self {
            kind,
            task_id,
            related_task_id,
        } = self;
        format!("{}:{task_id}:{related_task_id}", kind.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRelationRow {
    pub id: String,
    #[serde(flatten)]
    pub relation: TaskRelation,
    pub created_by: String,
    pub created_at: i64,
}

/// What a relation is called on one of its Tasks, in the order in which they are shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskRelationSide {
    BlockedBy,
    Blocking,
    RelatedTo,
    DuplicateOf,
    Duplicates,
}

impl TaskRelationSide {
    const ALL: [Self; 5] = [
        Self::BlockedBy,
        Self::Blocking,
        Self::RelatedTo,
        Self::DuplicateOf,
        Self::Duplicates,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BlockedBy => "blocked_by",
            Self::Blocking => "blocking",
            Self::RelatedTo => "related_to",
            Self::DuplicateOf => "duplicate_of",
            Self::Duplicates => "duplicates",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|side| side.as_str() == raw)
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::BlockedBy => "Blocked by",
            Self::Blocking => "Blocking",
            Self::RelatedTo => "Related to",
            Self::DuplicateOf => "Duplicate of",
            Self::Duplicates => "Duplicates",
        }
    }
}

/// A relation as one of its Tasks reads it, with the other Task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRelationEntry {
    pub side: TaskRelationSide,
    pub task_id: TaskId,
    pub identifier: Option<String>,
    pub title: String,
    pub status_id: TaskStatusId,
    /// The other Task is a blocker that has not let go, so work cannot start.
    pub holds: bool,
}

/// The payload of `tasks.changeRelations`. Undo is for clients that show it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeTaskRelations {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add: Vec<TaskRelation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove: Vec<TaskRelation>,
}

pub(crate) fn validate_relations(relations: &[TaskRelation]) -> Result<(), ReplicaValidationError> {
    if relations.len() > TASK_RELATION_CHANGE_LIMIT {
        return Err(ReplicaValidationError::Rule(
            "one write can set up to 200 relations",
        ));
    }
    for relation in relations {
        if relation.task_id == relation.related_task_id {
            return Err(ReplicaValidationError::Rule(
                "a Task cannot have a relation with itself",
            ));
        }
        for id in [&relation.task_id, &relation.related_task_id] {
            if id.as_str().encode_utf16().count() > 64 {
                return Err(ReplicaValidationError::Invalid("Task ID of a relation"));
            }
        }
    }
    Ok(())
}

/// The relations with the writes that the replica does not hold yet, in the order they were set.
pub(crate) fn optimistic_relations(
    mut rows: Vec<TaskRelationRow>,
    entries: &[OutboxEntry],
    account: &AccountId,
) -> Vec<TaskRelationRow> {
    #[derive(Deserialize)]
    struct Changed {
        added: Vec<TaskRelationRow>,
        removed: Vec<TaskRelationRow>,
    }
    #[derive(Deserialize)]
    struct Created {
        #[serde(default)]
        relations: Vec<TaskRelationRow>,
    }

    for entry in entries {
        let (add, remove) = match entry.mutation.mutation_type.as_str() {
            crate::types::CHANGE_TASK_RELATIONS_MUTATION => {
                if let Some(result) = &entry.result {
                    let Ok(changed) = Changed::deserialize(result) else {
                        continue;
                    };
                    let removed: HashSet<_> =
                        changed.removed.into_iter().map(|row| row.id).collect();
                    rows.retain(|row| !removed.contains(&row.id));
                    insert_missing(&mut rows, changed.added);
                    continue;
                }
                match ChangeTaskRelations::deserialize(without_attribution(&entry.mutation.payload))
                {
                    Ok(change) => (change.add, change.remove),
                    Err(_) => continue,
                }
            }
            crate::types::CREATE_MANY_TASKS_MUTATION => {
                if let Some(result) = &entry.result {
                    if let Ok(created) = Created::deserialize(result) {
                        insert_missing(&mut rows, created.relations);
                    }
                    continue;
                }
                let relations = entry.mutation.payload.get("relations");
                let add = relations.and_then(|it| Vec::<TaskRelation>::deserialize(it).ok());
                (add.unwrap_or_default(), Vec::new())
            }
            _ => continue,
        };
        let removed: HashSet<_> = remove
            .into_iter()
            .map(|relation| relation.normalized().row_id())
            .collect();
        rows.retain(|row| !removed.contains(&row.id));
        for relation in add.into_iter().map(TaskRelation::normalized) {
            // A Task is a duplicate of one other Task at most, so the new original replaces the first.
            if relation.kind == TaskRelationKind::DuplicateOf {
                let id = relation.row_id();
                rows.retain(|row| {
                    row.id == id
                        || row.relation.kind != TaskRelationKind::DuplicateOf
                        || row.relation.task_id != relation.task_id
                });
            }
            let row = TaskRelationRow {
                id: relation.row_id(),
                relation,
                created_by: account.to_string(),
                created_at: entry.queued_at,
            };
            insert_missing(&mut rows, vec![row]);
        }
    }
    rows.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    rows
}

fn insert_missing(rows: &mut Vec<TaskRelationRow>, added: Vec<TaskRelationRow>) {
    for row in added {
        if !rows.iter().any(|known| known.id == row.id) {
            rows.push(row);
        }
    }
}

fn without_attribution(payload: &serde_json::Value) -> serde_json::Value {
    let mut payload = payload.clone();
    if let Some(fields) = payload.as_object_mut() {
        fields.remove("via");
        fields.remove("reason");
    }
    payload
}

//! What holds a Task (ADR-0132), and how its relations read.
//!
//! The rule is the one of `contexts/tasks/src/domain/task-blockers.ts`. Both pass the cases of
//! `contexts/tasks/fixtures/open-blockers.json`. The Service applies it again when work starts.

use std::collections::{HashMap, HashSet};

use sigo_types::id::{TaskId, TaskStatusId};

use crate::deliveries::TaskDeliveryState;
use crate::relations::{TaskRelationEntry, TaskRelationKind, TaskRelationRow, TaskRelationSide};
use crate::types::{
    TaskRow, TaskStatusCategory, TaskStatusRole, TaskStatusRow, resolve_task_status,
    task_status_for_role,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Delivery {
    Open,
    Delivered,
    Closed,
}

/// The Tasks of a Workspace, or as many as a question needs, with their relations.
///
/// A deleted Task counts as not there: it holds nothing, and its relations are not shown.
pub struct TaskGraph<'a> {
    tasks: HashMap<&'a TaskId, &'a TaskRow>,
    relations: HashMap<&'a TaskId, Vec<&'a TaskRelationRow>>,
    statuses: &'a [TaskStatusRow],
    /// The status with which a person says that a Task without a revision is delivered. `None` when it
    /// says something else too.
    delivered: Option<&'a TaskStatusId>,
    new_task: Option<&'a TaskStatusId>,
}

impl<'a> TaskGraph<'a> {
    /// `relations` are in the order in which they were set.
    pub fn new(
        tasks: impl IntoIterator<Item = &'a TaskRow>,
        statuses: &'a [TaskStatusRow],
        relations: &'a [TaskRelationRow],
    ) -> Self {
        let holder = |role| task_status_for_role(statuses, role).map(|status| &status.id);
        let delivered = holder(TaskStatusRole::ReviewRequested).filter(|review| {
            holder(TaskStatusRole::WorkStarted) != Some(review)
                && holder(TaskStatusRole::ChangesRequested) != Some(review)
        });
        let mut by_task: HashMap<&TaskId, Vec<&TaskRelationRow>> = HashMap::new();
        for row in relations {
            for id in [&row.relation.task_id, &row.relation.related_task_id] {
                by_task.entry(id).or_default().push(row);
            }
        }
        Self {
            tasks: tasks
                .into_iter()
                .filter(|task| task.deleted_at.is_none())
                .map(|task| (&task.id, task))
                .collect(),
            relations: by_task,
            statuses,
            delivered,
            new_task: holder(TaskStatusRole::NewTask),
        }
    }

    /// A revision says it, whatever status the Task has. A Task without one was not delivered by an
    /// agent, and then the status for review requests is the word of a person.
    fn delivery(&self, task: &TaskRow) -> Delivery {
        match resolve_task_status(&task.status_id, self.statuses) {
            Some(status)
                if matches!(
                    status.category,
                    TaskStatusCategory::Completed | TaskStatusCategory::Canceled
                ) =>
            {
                Delivery::Closed
            }
            status => {
                let is_delivered = match task.delivery {
                    Some(delivery) => delivery.state != TaskDeliveryState::ChangesRequested,
                    None => status.is_some_and(|it| self.delivered == Some(&it.id)),
                };
                if is_delivered {
                    Delivery::Delivered
                } else {
                    Delivery::Open
                }
            }
        }
    }

    fn top_level<'b>(&'b self, task: &'b TaskId) -> &'b TaskId {
        let mut seen = HashSet::new();
        let mut id = task;
        while seen.insert(id) {
            let parent = self
                .tasks
                .get(id)
                .and_then(|task| task.parent_task_id.as_ref());
            let Some(parent) = parent else { break };
            id = parent;
        }
        id
    }

    fn holds(&self, task: &TaskId, blocker: &TaskRow) -> bool {
        match self.delivery(blocker) {
            Delivery::Closed => false,
            Delivery::Open => true,
            Delivery::Delivered => self.top_level(task) != self.top_level(&blocker.id),
        }
    }

    /// The Tasks that `task` waits on now. A closed Task waits on nothing.
    pub fn open_blockers(&self, task: &TaskId) -> Vec<&'a TaskRow> {
        let Some(row) = self.tasks.get(task) else {
            return Vec::new();
        };
        if self.delivery(row) == Delivery::Closed {
            return Vec::new();
        }
        self.relations
            .get(task)
            .into_iter()
            .flatten()
            .filter(|row| {
                row.relation.kind == TaskRelationKind::BlockedBy && row.relation.task_id == *task
            })
            .filter_map(|row| self.tasks.get(&row.relation.related_task_id).copied())
            .filter(|blocker| self.holds(task, blocker))
            .collect()
    }

    /// Whether an agent can take the Task: it is new work, nobody works on it, and nothing holds it.
    pub fn is_ready(&self, task: &TaskRow) -> bool {
        let status = resolve_task_status(&task.status_id, self.statuses).map(|status| &status.id);
        status.is_some()
            && status == self.new_task
            && task.work.is_none()
            && self.open_blockers(&task.id).is_empty()
    }

    /// The relations of `task`, by kind and then in the order in which they were set.
    pub fn entries(&self, task: &TaskId) -> Vec<TaskRelationEntry> {
        let waits_on: HashSet<&TaskId> = self
            .open_blockers(task)
            .into_iter()
            .map(|blocker| &blocker.id)
            .collect();
        let mut entries: Vec<TaskRelationEntry> = self
            .relations
            .get(task)
            .into_iter()
            .flatten()
            .filter_map(|row| {
                let (side, other) = side_of(row, task);
                let other = self.tasks.get(other)?;
                Some(TaskRelationEntry {
                    side,
                    task_id: other.id.clone(),
                    identifier: other.identifier.clone(),
                    title: other.title.clone(),
                    status_id: other.status_id.clone(),
                    holds: side == TaskRelationSide::BlockedBy && waits_on.contains(&other.id),
                })
            })
            .collect();
        entries.sort_by_key(|entry| entry.side);
        entries
    }
}

fn side_of<'a>(row: &'a TaskRelationRow, task: &TaskId) -> (TaskRelationSide, &'a TaskId) {
    let relation = &row.relation;
    if relation.task_id == *task {
        let side = match relation.kind {
            TaskRelationKind::BlockedBy => TaskRelationSide::BlockedBy,
            TaskRelationKind::RelatedTo => TaskRelationSide::RelatedTo,
            TaskRelationKind::DuplicateOf => TaskRelationSide::DuplicateOf,
        };
        (side, &relation.related_task_id)
    } else {
        let side = match relation.kind {
            TaskRelationKind::BlockedBy => TaskRelationSide::Blocking,
            TaskRelationKind::RelatedTo => TaskRelationSide::RelatedTo,
            TaskRelationKind::DuplicateOf => TaskRelationSide::Duplicates,
        };
        (side, &relation.task_id)
    }
}

/// "PAY-1", "PAY-1 and PAY-2", "PAY-1, PAY-2, and PAY-3", as the Service writes it.
pub fn list_names(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [one, two] => format!("{one} and {two}"),
        [init @ .., last] => format!("{}, and {last}", init.join(", ")),
    }
}

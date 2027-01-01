//! One read of the Task list, for the replica and for the CLI without a daemon.

use std::collections::{HashMap, HashSet};

use sigo_types::id::{AccountId, TaskId, TaskLabelId};

use crate::mutations::TaskFilters;
use crate::optimistic::select_task_rows;
use crate::relations::{TaskRelationEntry, TaskRelationRow};
use crate::task_graph::TaskGraph;
use crate::types::{
    TaskLabel, TaskRow, TaskStatusRow, default_task_statuses, task_status_name_key,
};

/// What a Workspace holds about its Tasks.
pub struct TaskTable {
    pub tasks: Vec<TaskRow>,
    pub statuses: Vec<TaskStatusRow>,
    pub labels: Vec<TaskLabel>,
    /// In the order in which they were set.
    pub relations: Vec<TaskRelationRow>,
}

/// The relations of each Task that has any.
pub type TaskRelations = HashMap<TaskId, Vec<TaskRelationEntry>>;

impl TaskTable {
    /// The Tasks that match, in the order of the list, with their relations.
    pub fn list(
        &mut self,
        filters: &TaskFilters,
        account: &AccountId,
    ) -> (Vec<TaskRow>, TaskRelations) {
        self.inherit_projects();
        let defaults;
        let statuses = if self.statuses.is_empty() {
            defaults = default_task_statuses();
            &defaults
        } else {
            &self.statuses
        };
        let graph = TaskGraph::new(&self.tasks, statuses, &self.relations);
        let label = match filters.label.as_deref() {
            None => None,
            Some(raw) => match find_task_label(raw, &self.labels) {
                Some(label) => Some(&label.id),
                None => return (Vec::new(), TaskRelations::new()),
            },
        };
        let candidates = self
            .tasks
            .iter()
            .filter(|task| {
                filters
                    .parent
                    .as_ref()
                    .is_none_or(|parent| task.parent_task_id.as_ref() == Some(parent))
            })
            .filter(|task| label.is_none_or(|label| has_label(task, label, &self.labels)))
            .filter(|task| !filters.ready || graph.is_ready(task))
            .cloned()
            .collect();
        let selected = select_task_rows(candidates, statuses, filters, account);
        let relations = selected
            .iter()
            .map(|task| (task.id.clone(), graph.entries(&task.id)))
            .filter(|(_, entries)| !entries.is_empty())
            .collect();
        (selected, relations)
    }

    /// A Sub-task follows the Project and outcome of its top-level Task.
    fn inherit_projects(&mut self) {
        let by_id: HashMap<&TaskId, &TaskRow> =
            self.tasks.iter().map(|task| (&task.id, task)).collect();
        let project_of = |task: &TaskRow| {
            let mut seen = HashSet::new();
            let mut current = task;
            while seen.insert(&current.id) {
                let parent = current.parent_task_id.as_ref();
                match parent.and_then(|id| by_id.get(id)) {
                    Some(parent) => current = parent,
                    None => return (current.project_id.clone(), current.outcome_id.clone()),
                }
            }
            (None, None)
        };
        let inherited: Vec<_> = self
            .tasks
            .iter()
            .map(|task| task.parent_task_id.as_ref().map(|_| project_of(task)))
            .collect();
        for (task, project) in self.tasks.iter_mut().zip(inherited) {
            if let Some((project, outcome)) = project {
                task.project_id = project;
                task.outcome_id = outcome;
            }
        }
    }
}

/// Follows `merged_into_id` from a stored label to the live one it went into.
pub fn resolve_task_label<'a>(id: &TaskLabelId, labels: &'a [TaskLabel]) -> Option<&'a TaskLabel> {
    let mut id = id;
    // A chain is never longer than the labels are many, also when it runs in a circle.
    for _ in 0..labels.len() {
        let label = labels.iter().find(|label| label.id == *id)?;
        match &label.merged_into_id {
            Some(next) => id = next,
            None => return label.is_live().then_some(label),
        }
    }
    None
}

/// The live label with this ID or name. A live label wins over one that was merged.
pub fn find_task_label<'a>(raw: &str, labels: &'a [TaskLabel]) -> Option<&'a TaskLabel> {
    let raw = raw.trim();
    if let Some(label) = labels.iter().find(|label| label.id.as_str() == raw) {
        return resolve_task_label(&label.id, labels);
    }
    let key = task_status_name_key(raw);
    let named = |live: bool| {
        labels
            .iter()
            .find(|label| label.is_live() == live && task_status_name_key(&label.name) == key)
    };
    named(true).or_else(|| resolve_task_label(&named(false)?.id, labels))
}

fn has_label(task: &TaskRow, label: &TaskLabelId, labels: &[TaskLabel]) -> bool {
    task.label_ids.iter().any(|id| {
        id == label || resolve_task_label(id, labels).is_some_and(|resolved| resolved.id == *label)
    })
}

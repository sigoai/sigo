//! A Task as the CLI prints it: its row, with what the row only points at.

use serde::Serialize;
use sigo_types::id::{TaskId, TaskLabelId};
use sigo_workspace_replica::{TaskLabel, TaskRelationEntry, list_names, resolve_task_label};

use crate::workspace::sanitize_display;

#[derive(Serialize)]
struct LabelRecord<'a> {
    /// The live label, also when the row still has one that was merged into it.
    id: &'a TaskLabelId,
    /// Empty when this computer has no name for it yet.
    name: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BlockerRecord<'a> {
    task_id: &'a TaskId,
    identifier: Option<&'a str>,
    title: &'a str,
}

/// A Task as the replica holds it, with the names of its labels, its relations and what it waits on.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TaskRecord<'a, T> {
    #[serde(flatten)]
    task: &'a T,
    labels: Vec<LabelRecord<'a>>,
    relations: &'a [TaskRelationEntry],
    waiting_on: Vec<BlockerRecord<'a>>,
}

impl<'a, T> TaskRecord<'a, T> {
    pub(super) fn new(
        task: &'a T,
        label_ids: &'a [TaskLabelId],
        vocabulary: &'a [TaskLabel],
        relations: &'a [TaskRelationEntry],
    ) -> Self {
        let labels = label_ids
            .iter()
            .map(|id| match resolve_task_label(id, vocabulary) {
                Some(label) => LabelRecord {
                    id: &label.id,
                    name: Some(&label.name),
                },
                None => LabelRecord { id, name: None },
            })
            .collect();
        let waiting_on = blockers(relations)
            .map(|entry| BlockerRecord {
                task_id: &entry.task_id,
                identifier: entry.identifier.as_deref(),
                title: &entry.title,
            })
            .collect();
        Self {
            task,
            labels,
            relations,
            waiting_on,
        }
    }

    pub(super) fn label_text(&self) -> String {
        self.labels
            .iter()
            .map(|label| sanitize_display(label.name.unwrap_or(label.id.as_str())))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// The Tasks that have to let go before work can start.
pub(super) fn blockers(
    relations: &[TaskRelationEntry],
) -> impl Iterator<Item = &TaskRelationEntry> {
    relations.iter().filter(|entry| entry.holds)
}

/// "Waiting on PAY-2 and PAY-3", or nothing for a Task that nothing holds.
pub(super) fn waiting_text(relations: &[TaskRelationEntry]) -> Option<String> {
    let names: Vec<String> = blockers(relations).map(relation_name).collect();
    (!names.is_empty()).then(|| format!("Waiting on {}", list_names(&names)))
}

/// One line for each relation, as the page of the Task names it.
pub(super) fn relation_lines(relations: &[TaskRelationEntry]) -> impl Iterator<Item = String> + '_ {
    relations.iter().map(|entry| {
        format!(
            "{}: {}  {}",
            entry.side.label(),
            relation_name(entry),
            sanitize_display(&entry.title)
        )
    })
}

fn relation_name(entry: &TaskRelationEntry) -> String {
    let name = entry.identifier.as_deref();
    sanitize_display(name.unwrap_or(entry.task_id.as_str()))
}

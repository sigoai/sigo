//! Label names for the JSON of Tasks, whose rows carry label IDs only.

use serde::Serialize;
use sigo_types::id::TaskLabelId;
use sigo_workspace_replica::TaskLabel;

use crate::workspace::sanitize_display;

#[derive(Serialize)]
struct LabelRecord<'a> {
    id: &'a TaskLabelId,
    /// Empty when the replica has no name for it, such as for a label that was merged into another.
    name: Option<&'a str>,
}

/// A Task as the replica holds it, with the names of its labels.
#[derive(Serialize)]
pub(super) struct LabeledTask<'a, T> {
    #[serde(flatten)]
    task: &'a T,
    labels: Vec<LabelRecord<'a>>,
}

impl<'a, T> LabeledTask<'a, T> {
    pub(super) fn new(task: &'a T, ids: &'a [TaskLabelId], vocabulary: &'a [TaskLabel]) -> Self {
        let labels = ids
            .iter()
            .map(|id| LabelRecord {
                id,
                name: vocabulary
                    .iter()
                    .find(|label| label.id == *id)
                    .map(|label| label.name.as_str()),
            })
            .collect();
        Self { task, labels }
    }

    pub(super) fn label_text(&self) -> String {
        self.labels
            .iter()
            .map(|label| sanitize_display(label.name.unwrap_or(label.id.as_str())))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

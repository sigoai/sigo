//! The one rule for finding a Task by text (Design Decision 0279, ADR-0065).
//!
//! `matchTask` in `contexts/tasks` is the same rule, and both pass the cases in
//! `contexts/tasks/fixtures/match-tasks.json`. Here nothing is highlighted, so only the circle is told.

use sigo_types::id::TaskLabelId;
use sigo_types::words::{SearchWords, fold};

use crate::task_list::resolve_task_label;
use crate::types::{TaskLabel, TaskListRow, TaskRow};

/// The words of a query, folded. There is always at least one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskQuery {
    words: SearchWords,
}

/// How far the search had to look to find every word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMatchCircle {
    /// The number, the title and the names of the labels, taken together.
    Primary,
    /// Only together with the description.
    Description,
}

impl TaskQuery {
    /// `None` when the text has no words and so asks for nothing.
    pub fn parse(text: &str) -> Option<Self> {
        let words = SearchWords::split(text);
        (!words.is_empty()).then_some(Self { words })
    }

    /// Where the Task is found, or `None` when a word is missing.
    pub fn find(&self, task: &TaskRow, labels: &[TaskLabel]) -> Option<TaskMatchCircle> {
        let listed = listed_texts(
            task.identifier.as_deref(),
            task.number,
            &task.title,
            &task.label_ids,
            labels,
        );
        let mut missing = self.words.missing_from(&listed).peekable();
        if missing.peek().is_none() {
            return Some(TaskMatchCircle::Primary);
        }
        let description = fold(&task.description_markdown);
        missing
            .all(|word| description.contains(word))
            .then_some(TaskMatchCircle::Description)
    }

    /// Whether a Task of a list, which comes without its description, is found.
    pub fn finds_row(&self, task: &TaskListRow, labels: &[TaskLabel]) -> bool {
        let listed = listed_texts(
            task.identifier.as_deref(),
            task.number,
            &task.title,
            &task.label_ids,
            labels,
        );
        self.words.missing_from(&listed).next().is_none()
    }
}

/// The number, the title and the names of the labels, folded.
fn listed_texts(
    identifier: Option<&str>,
    number: Option<i64>,
    title: &str,
    label_ids: &[TaskLabelId],
    labels: &[TaskLabel],
) -> Vec<String> {
    let identifier = match (identifier, number) {
        (Some(identifier), _) => fold(identifier),
        (None, Some(number)) => number.to_string(),
        (None, None) => String::new(),
    };
    let names = label_ids
        .iter()
        .filter_map(|id| resolve_task_label(id, labels))
        .map(|label| fold(&label.name));
    [identifier, fold(title)].into_iter().chain(names).collect()
}

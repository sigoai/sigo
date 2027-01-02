//! The one rule for finding a Task by text (Design Decision 0281, ADR-0065).
//!
//! `matchTask` in `contexts/tasks` is the same rule, and both pass the cases in
//! `contexts/tasks/fixtures/match-tasks.json`. Here nothing is highlighted, so only the circle is told.

use std::borrow::Cow;

use unicode_normalization::UnicodeNormalization;

use crate::task_list::resolve_task_label;
use crate::types::{TaskLabel, TaskRow};

/// The words of a query, folded. There is always at least one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskQuery {
    words: Vec<String>,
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
        let words: Vec<String> = fold(text).split_whitespace().map(str::to_owned).collect();
        (!words.is_empty()).then_some(Self { words })
    }

    /// Where the Task is found, or `None` when a word is missing.
    pub fn find(&self, task: &TaskRow, labels: &[TaskLabel]) -> Option<TaskMatchCircle> {
        let identifier = match (&task.identifier, task.number) {
            (Some(identifier), _) => Cow::Borrowed(identifier.as_str()),
            (None, Some(number)) => Cow::Owned(number.to_string()),
            (None, None) => Cow::Borrowed(""),
        };
        let names = task
            .label_ids
            .iter()
            .filter_map(|id| resolve_task_label(id, labels))
            .map(|label| label.name.as_str());
        let listed: Vec<String> = [&*identifier, &task.title]
            .into_iter()
            .chain(names)
            .map(fold)
            .collect();
        let mut missing = self
            .words
            .iter()
            .filter(|word| !listed.iter().any(|text| text.contains(word.as_str())))
            .peekable();
        if missing.peek().is_none() {
            return Some(TaskMatchCircle::Primary);
        }
        let description = fold(&task.description_markdown);
        missing
            .all(|word| description.contains(word.as_str()))
            .then_some(TaskMatchCircle::Description)
    }
}

/// The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one.
fn fold(text: &str) -> String {
    text.nfkc()
        .collect::<String>()
        .to_lowercase()
        .replace('\u{3c2}', "\u{3c3}")
}

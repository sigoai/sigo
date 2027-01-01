use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};
use sigo_types::id::{BotId, TaskId, WorkspaceId};
use thiserror::Error;

pub const MAX_TITLE_CHARS: usize = 200;
pub const MAX_DESCRIPTION_CHARS: usize = 20_000;

/// Why a title or description cannot be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum TaskTextError {
    #[error("Give the Task a title.")]
    BlankTitle,
    #[error("A title is one line of at most {MAX_TITLE_CHARS} characters.")]
    BadTitle,
    #[error("A description has at most {MAX_DESCRIPTION_CHARS} characters.")]
    LongDescription,
    #[error("Each checklist item is one line of text.")]
    BadChecklistItem,
}

/// One line that names a Task. Never blank.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskTitle(String);

impl TaskTitle {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<&str> for TaskTitle {
    type Error = TaskTextError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        let title = value.trim();
        if title.is_empty() {
            return Err(TaskTextError::BlankTitle);
        }
        if title.chars().count() > MAX_TITLE_CHARS || title.chars().any(char::is_control) {
            return Err(TaskTextError::BadTitle);
        }
        Ok(Self(title.to_owned()))
    }
}

/// Markdown whose `- [ ]` items are the **Acceptance checklist**.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskDescription(String);

impl TaskDescription {
    /// A description that ends in a checklist of `items`.
    pub fn with_checklist(text: &str, items: &[String]) -> Result<Self, TaskTextError> {
        let mut description = text.trim().to_owned();
        for (index, item) in items.iter().enumerate() {
            let item = item.trim();
            if item.is_empty() || item.chars().any(char::is_control) {
                return Err(TaskTextError::BadChecklistItem);
            }
            if !description.is_empty() {
                description.push_str(if index == 0 { "\n\n" } else { "\n" });
            }
            description.push_str("- [ ] ");
            description.push_str(item);
        }
        Self::try_from(description.as_str())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// [`Self::checklist`] on its own.
    pub fn items(&self) -> Vec<String> {
        self.checklist().into_iter().map(str::to_owned).collect()
    }

    /// The items of the **Acceptance checklist**, in order. A tick says nothing: an item has no
    /// status of its own.
    pub fn checklist(&self) -> Vec<&str> {
        let mut fence = None;
        self.0
            .lines()
            .filter_map(|line| {
                let line = line.trim();
                let marker = ["```", "~~~"].into_iter().find(|it| line.starts_with(it));
                if let Some(marker) = marker {
                    match fence {
                        None => fence = Some(marker),
                        Some(open) if open == marker => fence = None,
                        Some(_) => {}
                    }
                    return None;
                }
                if fence.is_some() {
                    return None;
                }
                let item = line.strip_prefix(['-', '*', '+'])?;
                let item = item.strip_prefix(char::is_whitespace)?.trim_start();
                ["[ ] ", "[x] ", "[X] "]
                    .into_iter()
                    .find_map(|tick| item.strip_prefix(tick))
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
            })
            .collect()
    }
}

impl TryFrom<&str> for TaskDescription {
    type Error = TaskTextError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        let description = value.trim();
        if description.chars().count() > MAX_DESCRIPTION_CHARS {
            return Err(TaskTextError::LongDescription);
        }
        Ok(Self(description.to_owned()))
    }
}

/// Counts the edits of a Task's title and description, from 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct RequirementsVersion(pub u32);

/// What a Task asks for, as it read at one version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskRequirements {
    pub version: RequirementsVersion,
    pub title: TaskTitle,
    pub description: TaskDescription,
}

impl TaskRequirements {
    /// Preserve the exact Markdown issued from the Workspace replica, including
    /// indentation and trailing newlines. Workspace titles and descriptions have
    /// their own limits in UTF-16 units, independent of Local Task editing.
    pub fn from_workspace(
        version: RequirementsVersion,
        title: String,
        description: String,
    ) -> Result<Self, TaskTextError> {
        if title.trim().is_empty() || title.encode_utf16().count() > 500 {
            return Err(TaskTextError::BadTitle);
        }
        if description.encode_utf16().count() > 524_288 {
            return Err(TaskTextError::LongDescription);
        }
        Ok(Self {
            version,
            title: TaskTitle(title),
            description: TaskDescription(description),
        })
    }
}

/// The number of a **Delivery revision**, shown as `r1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct RevisionNumber(pub u32);

/// Whether a Task is finished. Only the place that keeps the Task decides it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TaskOutcome {
    #[default]
    Open,
    Accepted(RevisionNumber),
    Canceled,
}

/// Who created a Task. A recorded fact that changes nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskAuthor {
    Person,
    /// A Bot, for the person who owns it.
    Bot(BotId),
}

/// Who supervises work on a Local Task. The person is always this computer's owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalAssignee {
    Person,
    Bot(BotId),
}

/// The one place that keeps a Task, with what only that place adds.
///
/// A **Local Task** has no number:
///
/// ```compile_fail
/// let kept = sigo_tasks::Kept::OnComputer { number: std::num::NonZeroU32::MIN };
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kept {
    /// A **Local Task**.
    OnComputer,
    /// A **Workspace Task**.
    OnWorkspace {
        workspace: WorkspaceId,
        number: NonZeroU32,
    },
}

/// A **Task**.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task {
    pub id: TaskId,
    pub kept: Kept,
    pub requirements: TaskRequirements,
    pub outcome: TaskOutcome,
    pub created_by: TaskAuthor,
    pub assignee: LocalAssignee,
}

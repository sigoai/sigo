//! Tasks on the computer (ADR-0103).
//!
//! A [`Task`] is kept in exactly one place. This crate defines the type for both places and keeps
//! the **Local Tasks**, in its own `task_` tables inside `bots.sqlite`. Whoever works a Task reads
//! it here and holds no copy.

mod delivery;
mod delivery_rows;
pub mod evidence;
mod local;
mod task;

pub use delivery::{DeliveryRevision, ReviewStatus, Reviewer};
pub use local::{LocalTaskError, LocalTasks, NewLocalTask, schema_plan};
pub use task::{
    Kept, LocalAssignee, MAX_DESCRIPTION_CHARS, MAX_TITLE_CHARS, RequirementsVersion,
    RevisionNumber, Task, TaskAuthor, TaskDescription, TaskOutcome, TaskRequirements,
    TaskTextError, TaskTitle,
};

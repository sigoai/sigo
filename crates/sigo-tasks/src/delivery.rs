use serde::{Deserialize, Serialize};
use sigo_types::id::AttemptId;

use crate::RevisionNumber;

/// The person who reviews a Local Task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reviewer {
    ComputerOwner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum ReviewStatus {
    Open,
    Accepted,
    ChangesRequested,
    /// A newer revision was presented.
    Superseded {
        by: RevisionNumber,
    },
    /// The Task was canceled.
    Expired,
}

/// A result presented to the Task, with its Review request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryRevision {
    pub number: RevisionNumber,
    /// The Attempt that delivered it.
    pub attempt: AttemptId,
    pub review: ReviewStatus,
    pub reviewer: Reviewer,
}

impl DeliveryRevision {
    pub fn next(current: Option<RevisionNumber>, attempt: AttemptId) -> Self {
        Self {
            number: RevisionNumber(current.map_or(1, |current| current.0 + 1)),
            attempt,
            review: ReviewStatus::Open,
            reviewer: Reviewer::ComputerOwner,
        }
    }
}

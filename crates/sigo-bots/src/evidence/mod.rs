//! **Delivery evidence**: what Sigo itself saw of the work in an Attempt, and what the Bot found
//! when it checked it (ADR-0104).
//!
//! The agent hands in only its summary, which is a claim. Sigo compares two snapshots of the
//! directory and reads the commands from the agent's own conversation; it runs none of them.
//!
//! The types with serde derives are stored in `bots.sqlite`.

mod capture;
mod changes;
mod checks;
mod commands;

pub(crate) use self::capture::EvidenceCapture;
pub(crate) use self::changes::{
    Baseline, CapturedChanges, ChangeKind, ChangedFile, Changes, NoPatch, Snapshot, snapshot,
};
pub(crate) use self::checks::{Basis, CheckRefused, Finding, GivenCheck, ItemCheck, judge};
pub(crate) use self::commands::Commands;
pub use self::commands::{CommandOutcome, RanCommand};

/// Everything stored about the result of an Attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Evidence {
    /// What the agent says. Untrusted text.
    pub summary: String,
    pub changes: Changes,
    pub commands: Commands,
    /// One for each item of the **Acceptance checklist** that the Attempt was given. Empty until the
    /// Bot has checked the result.
    pub checks: Vec<ItemCheck>,
}

//! **Delivery evidence**: what Sigo itself saw of the work in an Attempt, and what the Bot found
//! when it checked it (ADR-0104).
//!
//! The agent hands in only its summary, which is a claim. Sigo compares two snapshots of the
//! directory and reads the commands from the agent's own conversation; it runs none of them.
//!
//! The types with serde derives are stored in `bots.sqlite`.

mod capture;
pub(crate) mod changes;
mod checks;
mod commands;

pub(crate) use self::capture::EvidenceCapture;
pub(crate) use self::changes::{
    Baseline, CapturedChanges, ChangeKind, ChangedFile, Changes, NoPatch, Snapshot, snapshot,
};
pub(crate) use self::checks::{Basis, CheckRefused, Finding, GivenCheck, ItemCheck, judge};
pub(crate) use self::commands::Commands;
pub use self::commands::{CommandOutcome, RanCommand};

pub(crate) use sigo_tasks::evidence::Evidence;

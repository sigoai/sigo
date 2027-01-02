//! Encrypted Bot snapshots, generational R2 cold archive pages, and Local <-> Cloud Bot migration
//! inside `sigo-bots` (ADR-0030, ADR-0072, SIGO-867).

pub(crate) mod crypto;
pub(crate) mod migration;
mod migration_helpers;
mod moved_routines;
mod moved_side;
mod moved_summaries;
mod moved_tasks;
mod moved_work;
pub(crate) mod publisher;
mod rpc;
pub(crate) mod service;

#[cfg(test)]
mod tests;

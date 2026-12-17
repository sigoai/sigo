//! Encrypted Bot snapshots, generational R2 cold archive pages, and Local <-> Cloud Bot migration
//! inside `sigo-bots` (ADR-0030, ADR-0072, SIGO-867).

pub mod crypto;
pub mod migration;
mod migration_helpers;
pub mod publisher;
pub mod service;

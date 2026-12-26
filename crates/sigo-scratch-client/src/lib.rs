//! Scratch terminal sheet model and controller (`Decision 0113`, `DP-091`, `DP-112`,
//! `SIGO-1189`).
//!
//! Ownership:
//! - Host (`sigo-workbench`) resolves the canonical Files root and finds/creates/reuses one
//!   Scratch terminal per `(core_id, root)` across trusted devices.
//! - `herdr-core` owns terminal sessions, PTYs, labels, and lifecycle.
//! - This module owns the desktop sheet intent, phases, generations, per-root session cache,
//!   focus handoff, input gating, geometry contract, shell-exit observation, and `Open as pane`.
//!
//! Every open, hide, root switch, core loss, retry, and placement attempt advances a generation
//! so stale async results can never reopen the sheet, move focus, or route input to an old target.

mod core;
mod numeric;
mod snapshot;

pub use core::*;
pub use snapshot::*;

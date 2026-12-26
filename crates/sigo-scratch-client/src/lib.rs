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

mod controller;
mod core;
mod numeric;
mod port;
mod snapshot;

pub use controller::{
    Action, CaptureTarget, Controller, Error, GuardedPasteOutcome, OpenAsPaneOutcome,
};
pub use core::{
    FocusReturn, SCRATCH_PANE_ID, is_scratch_pane_id, owns_scratch_focus, scratch_pane_id_for_root,
};
pub use port::{Computer, Connection, FocusAction, Placement, PlacementFailure, Port};

pub use snapshot::*;

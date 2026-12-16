//! Rust client for `herdr-core` (`hc`) and pinned `herdr-app` shared contracts (ADR-0072).

#![forbid(unsafe_code)]

pub mod backoff;
pub mod error;
pub mod events;
pub mod framing;
pub mod handoff;
pub mod labels;
pub mod layout;
pub mod programs;
pub mod session;
pub mod tab_label;
pub mod types;
pub mod viewer;

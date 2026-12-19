//! Layer 3 desktop client for Sigo terminal streams, VT feeding, and native key encoding (ADR-0087).
//!
//! Subscribes to rev-7 `TerminalService/Records` streams through `sigo-environment-client`, drives
//! `sigo-terminal-machine` for control leases and presize, feeds `sigo-vt::Terminal`, encodes keys
//! with `sigo-vt::KeyEncoder`, and emits pure view-model snapshots without exposing terminal bytes
//! to JS.

#![forbid(unsafe_code)]

mod pane;
pub mod resume;
mod session;
mod types;

pub use pane::TerminalPane;
pub use resume::{PaneResumeState, ResumeDisposition};
pub use session::TerminalSession;
pub use sigo_environment_client::TerminalStreamPriority;
pub use sigo_records::records::{PasteResult, TerminalImageType, TerminalResumeCursor};
pub use sigo_vt::{
    CursorStyle, KeyAction, KeyInput, KeyMods, OptionAsAlt, RenderState, ScrollbackConfig, keys,
};
pub use types::{
    PaneGridText, TerminalAddress, TerminalClientError, TerminalPaneConfig, TerminalViewModel,
    WakeSink,
};

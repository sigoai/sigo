//! Safe Rust wrapper over native `libghostty-vt` (ADR-0087, SIGO-1048).
//!
//! All `unsafe` FFI is quarantined in `sigo-vt-sys`; this crate forbids `unsafe` and exposes
//! idiomatic Rust types for terminal byte feeding, dirty-row `RenderState` snapshots, scrollback
//! viewport navigation, search, Kitty graphics, output working-directory tracking, and canonical
//! native key/mouse input encoding.

pub mod input;
pub mod keys;
pub mod terminal;

pub use input::{
    KeyAction, KeyEncoder, KeyInput, KeyModes, KeyMods, MouseAction, MouseButton, MouseEncoder,
    MouseFormat, MouseInput, MouseModes, MouseTracking, OptionAsAlt,
};
pub use terminal::{
    ActiveScreen, CursorState, CursorStyle, CursorVisibility, DecodedCell, HistoryChunk,
    InputModes, KittyImageData, KittyPlacement, PackedRow, RenderState, RowSpan, ScrollViewport,
    ScrollbackConfig, ScrollbarMetrics, SearchMatch, SearchResult, Terminal, TerminalEvent,
    TerminalModes,
};

/// Errors produced by native VT terminal and encoder operations.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum VtError {
    #[error("failed to initialize native libghostty-vt terminal")]
    TerminalInitFailed,
    #[error("failed to initialize native libghostty-vt key encoder")]
    KeyEncoderInitFailed,
    #[error("failed to initialize native libghostty-vt mouse encoder")]
    MouseEncoderInitFailed,
    #[error("failed to capture terminal render state")]
    CaptureFailed,
    #[error("failed to read terminal scrollback history")]
    HistoryReadFailed,
    #[error("failed to execute terminal search")]
    SearchFailed,
}

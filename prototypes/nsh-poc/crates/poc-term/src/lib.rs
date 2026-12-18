//! PROTOTYPE (SIGO-1041): pane core without any nsh dependency.
//! PTY bytes -> native libghostty-vt (`sigo-vt`) -> `sigo-terminal-renderer` into a caller-provided
//! wgpu texture. Terminal bytes never leave Rust.
pub mod glyphcache;
pub mod pane;
pub mod pty;
pub mod raster;

pub use pane::{PaneCore, PaneRenderer, RenderStat};

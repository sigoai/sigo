//! Terminal input rules that Desktop and the Web workbench share (ADR-0098): which key was pressed,
//! which keys belong to the input method, what a line-editing chord sends, how pasted text is encoded,
//! who handles the mouse and the wheel, and what selecting, links and search find on the screen.
//!
//! It holds no parser and no encoder. Both clients encode keys and mouse events with Ghostty's own
//! encoders against the live terminal: natively through `sigo-vt`, and in the browser inside `ghostty-vt.wasm`.

// Sans-IO by construction, so the same code builds for the browser.
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod cells;
pub mod edit;
pub mod keys;
pub mod links;
pub mod modes;
mod mods;
pub mod mouse;
pub mod paste;
pub mod search;
pub mod selection;
pub mod typing;
pub mod wheel;

pub use edit::LineEdit;
pub use mods::KeyMods;
pub use paste::encode_text_paste;
pub use typing::{KeyRoute, TextRoute, route_key, route_text};

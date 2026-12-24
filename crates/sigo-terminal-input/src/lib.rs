//! Terminal input rules that Desktop and the Web workbench share (ADR-0098): which key was pressed,
//! which keys belong to the input method, what a line-editing chord sends, and how pasted text is
//! encoded.
//!
//! It holds no parser and no key encoder. Both clients encode keys with Ghostty's own encoder against
//! the live terminal: natively through `sigo-vt`, and in the browser inside `ghostty-vt.wasm`.

// Sans-IO by construction, so the same code builds for the browser.
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod edit;
pub mod keys;
mod mods;
pub mod paste;
pub mod typing;

pub use edit::LineEdit;
pub use mods::KeyMods;
pub use paste::encode_text_paste;
pub use typing::{KeyRoute, TextRoute, route_key, route_text};

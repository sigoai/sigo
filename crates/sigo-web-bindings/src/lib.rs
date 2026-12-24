//! Browser bindings for the Rust terminal engine (ADR-0098).
//!
//! This is the only crate that may use `wasm-bindgen`, `js-sys` or `web-sys`; `cargo xtask
//! invariants` enforces it. It translates types and owns the canvas. Rules about control, layout or
//! drawing belong in the engine crates, where Desktop shares them.
//!
//! JavaScript sees these classes and rules, each a thin view of one engine crate:
//!
//! - `TerminalMachine`: one method per terminal event. Every method returns the records to send, in
//!   order. JavaScript never numbers takes or input itself.
//! - `TerminalRenderer`: one pane on one canvas. Feed it screens, then `draw()`.
//! - `LayoutScene`: the Spaces of one core as this page shows them. It holds selection, focus and
//!   what can be undone; the layout belongs to the core.
//! - `solveSplits`, `DividerMove`, `paneDrop`: the panes and dividers of one tab, from its tree.
//! - `routeKey`, `routeText`, `lineEditBytes`, `encodeTextPaste`, `physicalKey`: the rules of
//!   `sigo-terminal-input`, which Desktop uses too.
//! - `PointerRules`, `TerminalSelection`, `SearchMatches`, `linkAt`: its rules for the mouse and the
//!   wheel, selected text, search and links. Rows cross as the parser packs them.
//!
//! The parser is not here: it is Ghostty's own wasm module and runs in a Worker. Load both through
//! `@sigo/terminal-engine`, never by importing the generated glue. `pnpm build:wasm` builds both and
//! rewrites the committed declarations in `packages/terminal-engine/wasm/sigo_web_bindings.d.ts`.
//!
//! To expose another engine crate, add a module and a class here.
//! To extend a pane (theme, preedit, selection, images), add a method to `TerminalRenderer`.

#[cfg(target_arch = "wasm32")]
mod input;
#[cfg(target_arch = "wasm32")]
mod layout;
#[cfg(target_arch = "wasm32")]
mod machine;
#[cfg(target_arch = "wasm32")]
mod pointer;
#[cfg(target_arch = "wasm32")]
mod raster;
#[cfg(target_arch = "wasm32")]
mod renderer;
#[cfg(target_arch = "wasm32")]
mod split;

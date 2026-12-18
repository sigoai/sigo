//! Sigo terminal renderer (SIGO-182, ADR-0018).
//!
//! Input is the screen SAB written by the @sigo/terminal-vt parser worker (ADR-0028), written row-by-row into [`grid::Grid`] via [`packed`]. [`scene`]
//! converts dirty rows into instance data (glyphs shaped and rasterized via the [`font`] stack and placed by [`glyphs`], SIGO-184), and [`gpu::GpuRenderer`] draws the entire screen in a single instanced wgpu pass. One codebase, two targets: wasm + WebGPU
//! ([`web`], single-canvas: rendered on the main thread) and native Metal (to be wired in the SIGO-190 prototype).

pub mod atlas;
pub mod chrome;
pub mod chrome_text;
pub mod color;
pub mod font;
pub mod glyphs;
pub mod gpu;
pub mod gpu_chrome;
mod gpu_glyphs;
/// PROTOTYPE (SIGO-1041): exposed so a native host can hold per-pane glyph pages.
pub use gpu_glyphs::GlyphPages;
pub mod gpu_kitty;
pub mod grid;
pub mod overlay;
pub mod packed;
pub mod scene;
#[cfg(test)]
mod test_screen;
#[cfg(target_arch = "wasm32")]
pub mod web;
#[cfg(target_arch = "wasm32")]
mod web_chrome;

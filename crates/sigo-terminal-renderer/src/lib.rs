//! Sigo terminal renderer (ADR-0018, ADR-0028, ADR-0087).
//!
//! Renders neutral packed grid snapshots ([`grid::Grid`] via [`packed`]) into caller-provided
//! `wgpu` textures/surfaces. [`scene`] converts dirty rows into cell and glyph instance batches
//! shaped and rasterized by [`font`] and [`glyphs`], and [`gpu::GpuRenderer`] draws them through
//! device-owned shared pipelines ([`gpu::GpuShared`]) and metrics-keyed shared glyph atlas pages
//! ([`shared_atlas::DeviceGlyphPool`]). Pre-cutover wasm + WebGPU/WebGL2 bindings live behind
//! `#[cfg(target_arch = "wasm32")]`.

#![forbid(unsafe_code)]

pub mod atlas;
pub mod chrome;
pub mod chrome_text;
pub mod color;
pub mod font;
pub mod glyphs;
pub mod gpu;
pub mod gpu_chrome;
mod gpu_glyphs;
pub use gpu_glyphs::GlyphPages;
pub mod gpu_kitty;
pub mod grid;
pub mod overlay;
pub mod packed;
pub mod preedit;
pub mod scene;
pub mod shared_atlas;
pub use wgpu;
#[cfg(test)]
mod test_screen;
#[cfg(target_arch = "wasm32")]
pub mod web;
#[cfg(target_arch = "wasm32")]
mod web_chrome;

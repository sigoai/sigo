//! PROTOTYPE (SIGO-1041): `sigo-native`, the thin nshm composition root (ADR-0086 section 3).
//! Exposes: a `sigo/pane` GPU renderer (one per pane), a `sigo.input` AppKit text input view
//! (NSTextInputClient) per pane, and a `Sigo` module for stats. Terminal bytes never enter JS.

mod gpu;
#[cfg(target_os = "macos")]
mod input;
mod panes;
mod serve;

use nsh_core::prelude::*;
use nsh_gpu::GpuRegistry;

/// What `App.tsx` imports from `sigo-native`.
#[native_module("sigo-native")]
fn native(registry: &mut Registry) {
    registry.module::<Sigo>().gpu_renderer("sigo/pane", gpu::PaneGpu::default);
}

/// The crate's native components on macOS.
#[native_components(macos)]
fn components(components: &nsh_platform_macos::Components) {
    input::register(components);
}

/// Diagnostics for the PoC harness.
#[module]
pub struct Sigo;

#[module]
impl Sigo {
    /// JSON stats of every pane (bytes in, frames, render timings).
    pub fn stats() -> String {
        panes::stats_json()
    }

    /// Reset per-pane render timing samples.
    pub fn reset_stats() {
        panes::reset_stats();
    }

    /// An environment variable of the app process (PoC configuration), or "".
    pub fn env(name: String) -> String {
        std::env::var(name).unwrap_or_default()
    }

    /// Serve a directory on loopback for a Web surface; returns its origin.
    pub fn serve(root: String) -> String {
        serve::serve(root)
    }

    /// The native session token a Web surface receives over the bridge (Account JWT stand-in).
    pub fn session_token() -> String {
        serve::SESSION_TOKEN.clone()
    }

    /// Run a shell command line in pane `id` (as if typed, plus Enter). PoC harness helper.
    pub fn run(id: String, line: String) {
        panes::pane(&id).send_text(&format!("{line}\r"));
    }
}

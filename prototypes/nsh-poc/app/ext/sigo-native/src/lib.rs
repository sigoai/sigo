//! PROTOTYPE (SIGO-1041): `sigo-native`, the thin nshm composition root (ADR-0086 section 3).
//! Exposes: a `sigo/pane` GPU renderer (one per pane), a `sigo.input` AppKit text input view
//! (NSTextInputClient) per pane, a `sigo.pane` Sigo-owned CAMetalLayer pane surface with its own render
//! thread (round 2, replaces the gpuView path), and a `Sigo` module for stats. Terminal bytes never enter JS.

#[cfg(target_os = "macos")]
mod account;
mod gpu;
#[cfg(target_os = "macos")]
mod input;
mod panes;
mod serve;
mod web;
#[cfg(target_os = "macos")]
mod surface;

use nsh_core::prelude::*;
use nsh_gpu::GpuRegistry;

/// What `App.tsx` imports from `sigo-native`.
#[native_module("sigo-native")]
fn native(registry: &mut Registry) {
    registry.register::<web::SigoWeb>().module::<Sigo>().gpu_renderer("sigo/pane", gpu::PaneGpu::default);
}

/// The crate's native components on macOS.
#[native_components(macos)]
fn components(components: &nsh_platform_macos::Components) {
    input::register(components);
    surface::register(components);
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

    /// Round 2 G4: give the window's WKWebView the keyboard focus (AppKit first responder) after a
    /// hidden -> visible switch; nsh's `ref.focus()` does not do it for a WebView on macOS.
    pub fn focus_web() {
        #[cfg(target_os = "macos")]
        surface::focus_web_view();
    }

    /// Round 3 G4: load the Keychain-held Account credential and check it natively (JSON, no secrets).
    pub fn account_load() -> String {
        #[cfg(target_os = "macos")]
        return account::load();
        #[cfg(not(target_os = "macos"))]
        String::new()
    }

    /// Round 3 G4: a short-lived Account JWT minted from the native credential, for the Web bridge only.
    pub fn account_jwt() -> String {
        #[cfg(target_os = "macos")]
        return account::mint_jwt();
        #[cfg(not(target_os = "macos"))]
        String::new()
    }

    /// Round 3 G4: native sign-out (forget the credential).
    pub fn account_sign_out() -> String {
        #[cfg(target_os = "macos")]
        return account::sign_out();
        #[cfg(not(target_os = "macos"))]
        String::new()
    }

    /// Run a shell command line in pane `id` (as if typed, plus Enter). PoC harness helper.
    pub fn run(id: String, line: String) {
        panes::pane(&id).send_text(&format!("{line}\r"));
    }
}

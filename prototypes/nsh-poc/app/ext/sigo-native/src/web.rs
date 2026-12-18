//! PROTOTYPE (SIGO-1041 round 2, gate 4): load `apps/web` without a loopback HTTP server, through nsh's
//! own `WebView::url_scheme` (a `WKURLSchemeHandler` on macOS), which TSX's `<WebView>` does not expose.
//! `SigoWeb` is a Rust component exported to TSX that renders an nsh `WebView` serving `root` at
//! `sigo-app://app/`:
//! - mode "html": `index.html` read natively and loaded inline with `baseUrl` `sigo-app://app/`
//!   (`loadHTMLString:baseURL:`), every subresource through the scheme handler;
//! - mode "src": top-level `src` `sigo-app://app/index.html`.
use std::path::{Path, PathBuf};

use nsh_core::prelude::*;
use nsh_core::web_resource::{WebResource, WebResourceRequest};

pub const SCHEME: &str = "sigo-app";
const ORIGIN: &str = "sigo-app://app/";

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "wasm" => "application/wasm",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}

/// `sigo-app://app/<path>` -> a file under `root` (SPA fallback to index.html), on a thread of its own.
fn serve(root: PathBuf, request: WebResourceRequest) {
    std::thread::spawn(move || {
        let url = request.url().to_owned();
        let path = url.strip_prefix(ORIGIN).unwrap_or("").split(['?', '#']).next().unwrap_or("");
        if path.split('/').any(|seg| seg == "..") {
            request.fail();
            return;
        }
        let mut file = root.join(if path.is_empty() { "index.html" } else { path });
        if !file.is_file() {
            file = root.join("index.html");
        }
        match std::fs::read(&file) {
            Ok(bytes) => {
                if std::env::var("SIGO_POC_WEB_TRACE").is_ok_and(|v| v == "1") {
                    eprintln!("[sigo-poc] scheme {url} -> {} bytes", bytes.len());
                }
                request.respond(WebResource::new(mime(&file), bytes));
            }
            Err(_) => {
                eprintln!("[sigo-poc] scheme {url} -> not found");
                request.fail();
            }
        }
    });
}

/// The props of [`SigoWeb`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct SigoWebProps {
    /// Directory served at `sigo-app://app/`.
    pub root: Prop<SharedString>,
    /// "html" (inline index.html with a `sigo-app://app/` base URL) or "src" (top-level scheme URL).
    pub mode: Prop<SharedString>,
}

/// The events of a [`SigoWeb`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum SigoWebEvent {
    /// The page finished loading.
    Load,
}

/// An nsh WebView that serves a directory at `sigo-app://app/` through nsh's URL scheme handler.
#[component]
pub fn SigoWeb(props: SigoWebProps, cx: Scope<SigoWebEvent>) -> impl IntoElement {
    let root = PathBuf::from(props.root.get().to_string());
    let mode = props.mode.get().to_string();
    let handler_root = root.clone();
    let started = std::time::Instant::now();
    let web = if mode == "src" {
        web_view(format!("{ORIGIN}index.html"))
    } else {
        let html = std::fs::read_to_string(root.join("index.html")).unwrap_or_default();
        web_view_html(html, Some(ORIGIN))
    };
    web.url_scheme(SCHEME, move |request| serve(handler_root.clone(), request))
        .on_load_start(move |_: &WebNavigation| eprintln!("[sigo-poc] sigo-web loadStart +{}ms", started.elapsed().as_millis()))
        .on_load(move |_: &WebNavigation| {
            eprintln!("[sigo-poc] sigo-web load +{}ms", started.elapsed().as_millis());
            cx.emit(SigoWebEvent::Load);
        })
        .on_error(|e: &str| eprintln!("[sigo-poc] sigo-web error {e}"))
        .on_message(|m: &str| eprintln!("[sigo-poc] sigo-web message {m}"))
        .flex_1()
}

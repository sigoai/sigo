//! Loads WebKit on first use, for every `WKWebView` that Sigo makes.

use std::ffi::CStr;
use std::sync::OnceLock;

static WEBKIT_LOADED: OnceLock<bool> = OnceLock::new();

pub(crate) fn ensure_webkit_loaded() -> bool {
    *WEBKIT_LOADED.get_or_init(|| {
        const PATH: &CStr = c"/System/Library/Frameworks/WebKit.framework/WebKit";
        // SAFETY: Loading the macOS system WebKit.framework on the main thread; the handle
        // remains open for process lifetime.
        let handle = unsafe { libc::dlopen(PATH.as_ptr(), libc::RTLD_LAZY) };
        if handle.is_null() {
            tracing::error!("failed to dlopen WebKit.framework");
            false
        } else {
            true
        }
    })
}

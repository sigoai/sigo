//! Production `WKURLSchemeHandler` (`SigoSchemeHandler`) serving bundled `apps/web/dist` at
//! `sigo-app://web/` with zero loopback HTTP listeners (ADR-0087 §5, `SIGO-1061`).
//!
//! Security & lifecycle invariants:
//! - Strict canonical path containment via `policy::resolve_asset_path` (rejects `..`, `.`,
//!   `%2e%2e`, encoded separators, backslashes, null bytes, and symlink escapes).
//! - Reserved `/api/*` prefix always returns empty `404 Not Found`.
//! - Every HTTP response (`200`, `403`, `404`) carries `Content-Security-Policy`,
//!   `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and
//!   `Cache-Control: no-store`.
//! - Dynamic CSP updates (`set_csp`) support live Service origin switches (`SIGO-1062`).
//! - Active `WKURLSchemeTask` handles are tracked per handler instance by pointer address and
//!   monotonic ID, and cancelled safely on `stopURLSchemeTask:` and teardown to prevent
//!   use-after-stop WebKit crashes.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, NSObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{
    AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send,
};
use nsh_platform_macos::objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSString, NSURL, NSURLErrorDomain,
    NSURLErrorFileDoesNotExist, NSURLRequest, ns_string,
};

use crate::appkit::webview::policy::{self, AssetError, BUNDLED_ORIGIN};

struct KeptSchemeTask {
    id: u64,
    owner: usize,
    task: Retained<AnyObject>,
    url: Retained<NSURL>,
}

thread_local! {
    static SCHEME_TASKS: RefCell<HashMap<usize, KeptSchemeTask>> = RefCell::default();
}

static NEXT_SCHEME_TASK_ID: AtomicU64 = AtomicU64::new(1);

fn task_key(task: &AnyObject) -> usize {
    (std::ptr::from_ref::<AnyObject>(task)).addr()
}

/// Wraps `bytes` as zero-copy `NSData` backed by `Arc<[u8]>`, or empty `NSData::new()` when empty.
fn shared_ns_data(bytes: Arc<[u8]>) -> Retained<NSData> {
    if bytes.is_empty() {
        return NSData::new();
    }
    let pointer = NonNull::from(&*bytes).cast::<c_void>();
    let length = bytes.len();
    let release = RcBlock::new(move |_: NonNull<c_void>, _: usize| {
        let _ = &bytes;
    });
    // SAFETY: `bytes` is non-empty, immutable, and kept alive by the deallocator block until
    // `NSData` releases it.
    unsafe {
        NSData::initWithBytesNoCopy_length_deallocator(
            NSData::alloc(),
            pointer,
            length,
            Some(&release),
        )
    }
}

pub(crate) struct SchemeHandlerIvars {
    ports: super::Registration,
    root: PathBuf,
    csp: Arc<RwLock<String>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = SchemeHandlerIvars]
    #[name = "SigoProdWebSchemeHandler"]
    pub(crate) struct SigoSchemeHandler;

    unsafe impl NSObjectProtocol for SigoSchemeHandler {}

    impl SigoSchemeHandler {
        #[unsafe(method(webView:startURLSchemeTask:))]
        fn start_url_scheme_task(&self, _web: &AnyObject, task: &AnyObject) {
            self.start_task(task);
        }

        #[unsafe(method(webView:stopURLSchemeTask:))]
        fn stop_url_scheme_task(&self, _web: &AnyObject, task: &AnyObject) {
            SCHEME_TASKS.with(|map| {
                map.borrow_mut().remove(&task_key(task));
            });
        }
    }
);

impl SigoSchemeHandler {
    pub(crate) fn new(
        mtm: MainThreadMarker,
        root: PathBuf,
        csp: String,
        ports: super::Registration,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(SchemeHandlerIvars {
            ports,
            root,
            csp: Arc::new(RwLock::new(csp)),
        });
        // SAFETY: Standard NSObject designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    /// Updates the `Content-Security-Policy` header served on subsequent responses (e.g. when
    /// switching to a self-hosted Service origin).
    pub(crate) fn set_csp(&self, next_csp: String) {
        if let Ok(mut guard) = self.ivars().csp.write() {
            *guard = next_csp;
        }
    }

    fn current_csp(&self) -> String {
        self.ivars()
            .csp
            .read()
            .map_or_else(|_| policy::build_csp(None), |guard| guard.clone())
    }

    fn owner_addr(&self) -> usize {
        std::ptr::from_ref::<Self>(self).addr()
    }

    /// Cancels all in-flight tasks owned by this scheme handler so WebKit never receives callbacks
    /// after teardown.
    pub(crate) fn cancel_all(&self) {
        let owner = self.owner_addr();
        SCHEME_TASKS.with(|map| {
            map.borrow_mut().retain(|_, kept| kept.owner != owner);
        });
    }

    fn start_task(&self, task: &AnyObject) {
        // SAFETY: Standard WebKit WKURLSchemeTask.request on main thread.
        let request: Retained<NSURLRequest> = unsafe { msg_send![task, request] };
        let Some(url) = request.URL() else {
            fail_scheme_task(task);
            return;
        };
        let url_str = url
            .absoluteString()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let key = task_key(task);
        let id = NEXT_SCHEME_TASK_ID.fetch_add(1, Ordering::Relaxed);
        let owner = self.owner_addr();
        let root = self.ivars().root.clone();
        let csp = self.current_csp();

        SCHEME_TASKS.with(|map| {
            map.borrow_mut().insert(
                key,
                KeptSchemeTask {
                    id,
                    owner,
                    task: task.retain(),
                    url,
                },
            );
        });

        let work = move || {
            let outcome = resolve_and_read_asset(&root, &url_str, csp);
            DispatchQueue::main().exec_async(move || {
                finish_scheme_task(key, id, outcome);
            });
        };

        if !self
            .ivars()
            .ports
            .web()
            .is_some_and(|port| port.submit_asset(Box::new(work)))
        {
            SCHEME_TASKS.with(|map| {
                let _ = map.borrow_mut().remove(&key);
            });
            fail_scheme_task(task);
        }
    }
}

struct SchemeResponse {
    status: isize,
    mime: &'static str,
    bytes: Arc<[u8]>,
    csp: String,
}

fn resolve_and_read_asset(root: &Path, url_str: &str, csp: String) -> SchemeResponse {
    match policy::resolve_asset_path(root, url_str) {
        Ok(asset) => match std::fs::read(&asset.path) {
            Ok(bytes) => SchemeResponse {
                status: 200,
                mime: asset.mime,
                bytes: Arc::from(bytes),
                csp,
            },
            Err(err) => {
                tracing::warn!(
                    url = %policy::url_for_log(url_str),
                    error = %err,
                    "sigo-app scheme handler failed reading bundled asset"
                );
                SchemeResponse {
                    status: 404,
                    mime: "text/plain; charset=utf-8",
                    bytes: Arc::from(&b""[..]),
                    csp,
                }
            }
        },
        Err(AssetError::ReservedApiPath | AssetError::NotFound) => SchemeResponse {
            status: 404,
            mime: "text/plain; charset=utf-8",
            bytes: Arc::from(&b""[..]),
            csp,
        },
        Err(AssetError::InvalidPath | AssetError::InvalidOrigin) => {
            tracing::warn!(
                url = %policy::url_for_log(url_str),
                "sigo-app scheme handler rejected invalid path or origin"
            );
            SchemeResponse {
                status: 403,
                mime: "text/plain; charset=utf-8",
                bytes: Arc::from(&b""[..]),
                csp,
            }
        }
    }
}

fn finish_scheme_task(key: usize, id: u64, response_data: SchemeResponse) {
    let kept = SCHEME_TASKS.with(|map| {
        let mut map = map.borrow_mut();
        match map.get(&key) {
            Some(entry) if entry.id == id => map.remove(&key),
            _ => None,
        }
    });
    let Some(kept) = kept else { return };
    let task = &*kept.task;

    let length = NSString::from_str(&response_data.bytes.len().to_string());
    let mime_ns = NSString::from_str(response_data.mime);
    let csp_ns = NSString::from_str(&response_data.csp);
    let origin_ns = NSString::from_str(BUNDLED_ORIGIN);

    let headers: Retained<NSDictionary<NSString, NSString>> = NSDictionary::from_slices(
        &[
            ns_string!("Content-Type"),
            ns_string!("Content-Length"),
            ns_string!("Cache-Control"),
            ns_string!("Content-Security-Policy"),
            ns_string!("X-Content-Type-Options"),
            ns_string!("Referrer-Policy"),
            ns_string!("Access-Control-Allow-Origin"),
        ],
        &[
            &*mime_ns,
            &*length,
            ns_string!("no-store"),
            &*csp_ns,
            ns_string!("nosniff"),
            ns_string!("no-referrer"),
            &*origin_ns,
        ],
    );

    let Some(response) = NSHTTPURLResponse::initWithURL_statusCode_HTTPVersion_headerFields(
        NSHTTPURLResponse::alloc(),
        &kept.url,
        response_data.status,
        Some(ns_string!("HTTP/1.1")),
        Some(&headers),
    ) else {
        fail_scheme_task(task);
        return;
    };

    let data = shared_ns_data(response_data.bytes);
    // `task` was just removed from `SCHEME_TASKS` on the main thread, so it is live and answered
    // exactly once.
    // SAFETY: `didReceiveResponse:` takes a live NSURLResponse on the live task.
    let _: () = unsafe { msg_send![task, didReceiveResponse: &*response] };
    if data.length() > 0 {
        // SAFETY: `didReceiveData:` takes live NSData after the response.
        let _: () = unsafe { msg_send![task, didReceiveData: &*data] };
    }
    // SAFETY: `didFinish` completes the live task once.
    let _: () = unsafe { msg_send![task, didFinish] };
}

fn fail_scheme_task(task: &AnyObject) {
    // SAFETY: `NSURLErrorDomain` is a Foundation constant and a nil userInfo is allowed.
    let error = unsafe {
        NSError::errorWithDomain_code_userInfo(NSURLErrorDomain, NSURLErrorFileDoesNotExist, None)
    };
    // SAFETY: `didFailWithError:` completes the live WKURLSchemeTask once on the main thread.
    let _: () = unsafe { msg_send![task, didFailWithError: &*error] };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_and_read_asset_maps_200_404_and_403_with_csp() {
        let dir =
            std::env::temp_dir().join(format!("sigo-scheme-handler-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<!doctype html>ok").unwrap();
        std::fs::write(dir.join("assets/app.js"), "export const x = 1;").unwrap();

        let csp = policy::build_csp(Some("https://api.sigo.sh"));

        let ok = resolve_and_read_asset(&dir, "sigo-app://web/assets/app.js", csp.clone());
        assert_eq!(ok.status, 200);
        assert_eq!(ok.mime, "text/javascript; charset=utf-8");
        assert_eq!(&*ok.bytes, b"export const x = 1;");
        assert_eq!(ok.csp, csp);

        let api = resolve_and_read_asset(&dir, "sigo-app://web/api/missing", csp.clone());
        assert_eq!(api.status, 404);
        assert!(api.bytes.is_empty());
        assert_eq!(api.csp, csp);

        let missing = resolve_and_read_asset(&dir, "sigo-app://web/assets/nope.js", csp.clone());
        assert_eq!(missing.status, 404);
        assert!(missing.bytes.is_empty());

        let traversal =
            resolve_and_read_asset(&dir, "sigo-app://web/%2e%2e/etc/passwd", csp.clone());
        assert_eq!(traversal.status, 403);
        assert!(traversal.bytes.is_empty());

        let wrong_origin = resolve_and_read_asset(&dir, "sigo-app://evil/index.html", csp);
        assert_eq!(wrong_origin.status, 403);
        assert!(wrong_origin.bytes.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}

//! The web view of a Live Preview window (decision 0172, SIGO-1215).
//!
//! A preview is untrusted. Its view shares nothing with `sigo.webview`:
//! - its data store is in memory, its own, and gone with the view;
//! - it has no script message handler, user script or URL scheme handler, so no Desktop bridge;
//! - `live_preview::NavigationGuard` decides every navigation;
//! - Sigo's own JSON answers are reported to the owner and never shown.
//!
//! Nothing here logs an address: the first one carries the grant.

use std::cell::RefCell;
use std::ffi::c_void;

use block2::Block;
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::{NSRect, NSString, NSURL};

use crate::appkit::webkit::ensure_webkit_loaded;
use crate::live_preview::{
    self, NavigationGuard, NavigationTarget, PreviewEntry, PreviewNavigation, PreviewPage,
};

const POLICY_CANCEL: isize = 0;
const POLICY_ALLOW: isize = 1;
/// `WKNavigationType.linkActivated`.
const LINK_ACTIVATED: isize = 0;
/// `WKPermissionDecision.deny`.
const PERMISSION_DENY: isize = 2;

/// What the owner of a view learns about its page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PreviewViewEvent {
    /// The one-time link opened this session.
    SessionStarted { id: String },
    /// A page of the preview is on screen.
    PageShown,
    /// The pages that Back and Forward have changed.
    History,
    /// Sigo answered instead of the page's server, with this HTTP status.
    Refused { status: u16 },
    /// No answer came back.
    Unreachable,
    /// A person clicked a link to another site.
    OpenInBrowser { url: String },
}

type OnEvent = Box<dyn Fn(PreviewViewEvent)>;

struct DelegateIvars {
    guard: RefCell<NavigationGuard>,
    on_event: OnEvent,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    #[name = "SigoLivePreviewDelegate"]
    struct PreviewDelegate;

    unsafe impl NSObjectProtocol for PreviewDelegate {}

    impl PreviewDelegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_navigation(
            &self,
            web: &AnyObject,
            action: &AnyObject,
            decide: &Block<dyn Fn(isize)>,
        ) {
            // SAFETY: `WKNavigationAction.request` returns a retained NSURLRequest.
            let request: Retained<AnyObject> = unsafe { msg_send![action, request] };
            // SAFETY: `NSURLRequest.URL` returns a nullable retained NSURL.
            let url: Option<Retained<NSURL>> = unsafe { msg_send![&request, URL] };
            let url = url
                .and_then(|url| url.absoluteString())
                .map(|url| url.to_string())
                .unwrap_or_default();
            let (decision, started) = {
                let mut guard = self.ivars().guard.borrow_mut();
                let had_session = guard.session().is_some();
                let decision =
                    guard.decide(&url, navigation_target(action), is_person_click(action));
                let started = guard.session().filter(|_| !had_session).map(str::to_owned);
                (decision, started)
            };
            decide.call((if decision == PreviewNavigation::Allow {
                POLICY_ALLOW
            } else {
                POLICY_CANCEL
            },));
            if let Some(id) = started {
                (self.ivars().on_event)(PreviewViewEvent::SessionStarted { id });
            }
            match decision {
                PreviewNavigation::Allow => {}
                PreviewNavigation::LoadInstead(url) => load_address(web, &url),
                PreviewNavigation::LoadHere => load(web, &request),
                PreviewNavigation::OpenInBrowser => {
                    (self.ivars().on_event)(PreviewViewEvent::OpenInBrowser { url });
                }
                PreviewNavigation::Block => tracing::warn!("blocked a Live Preview navigation"),
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(
            &self,
            _web: &AnyObject,
            navigation_response: &AnyObject,
            decide: &Block<dyn Fn(isize)>,
        ) {
            // SAFETY: `WKNavigationResponse.forMainFrame` returns a BOOL.
            let main_frame: Bool = unsafe { msg_send![navigation_response, isForMainFrame] };
            let refused = if main_frame.as_bool() {
                refused_status(navigation_response)
            } else {
                None
            };
            decide.call((if refused.is_some() {
                POLICY_CANCEL
            } else {
                POLICY_ALLOW
            },));
            if let Some(status) = refused {
                (self.ivars().on_event)(PreviewViewEvent::Refused { status });
            }
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, _web: &AnyObject, _navigation: Option<&AnyObject>) {
            self.ivars().guard.borrow_mut().shown();
            (self.ivars().on_event)(PreviewViewEvent::PageShown);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn page_crashed(&self, _web: &AnyObject) {
            (self.ivars().on_event)(PreviewViewEvent::Unreachable);
        }

        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn history_changed(
            &self,
            _key_path: Option<&NSString>,
            _object: Option<&AnyObject>,
            _change: Option<&AnyObject>,
            _context: *mut c_void,
        ) {
            (self.ivars().on_event)(PreviewViewEvent::History);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail(&self, _web: &AnyObject, _navigation: Option<&AnyObject>, error: &AnyObject) {
            self.report_failure(error);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(
            &self,
            _web: &AnyObject,
            _navigation: Option<&AnyObject>,
            error: &AnyObject,
        ) {
            self.report_failure(error);
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn request_media_capture(
            &self,
            _web: &AnyObject,
            _origin: &AnyObject,
            _frame: &AnyObject,
            _capture_type: isize,
            decide: &Block<dyn Fn(isize)>,
        ) {
            decide.call((PERMISSION_DENY,));
        }
    }
);

impl PreviewDelegate {
    fn new(mtm: MainThreadMarker, guard: NavigationGuard, on_event: OnEvent) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(DelegateIvars {
            guard: RefCell::new(guard),
            on_event,
        });
        // SAFETY: NSObject designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    fn report_failure(&self, error: &AnyObject) {
        // SAFETY: `NSError.domain` returns a retained NSString.
        let domain: Retained<NSString> = unsafe { msg_send![error, domain] };
        // SAFETY: `NSError.code` returns an NSInteger.
        let code: isize = unsafe { msg_send![error, code] };
        // A cancelled load, and one that a policy above stopped, are not failures.
        if !matches!(
            (domain.to_string().as_str(), code),
            ("NSURLErrorDomain", -999) | ("WebKitErrorDomain", 102)
        ) {
            (self.ivars().on_event)(PreviewViewEvent::Unreachable);
        }
    }
}

fn navigation_target(action: &AnyObject) -> NavigationTarget {
    // SAFETY: `WKNavigationAction.targetFrame` returns a nullable retained WKFrameInfo.
    let frame: Option<Retained<AnyObject>> = unsafe { msg_send![action, targetFrame] };
    let Some(frame) = frame else {
        return NavigationTarget::NewWindow;
    };
    // SAFETY: `WKFrameInfo.isMainFrame` returns a BOOL.
    let main_frame: Bool = unsafe { msg_send![&frame, isMainFrame] };
    if main_frame.as_bool() {
        NavigationTarget::MainFrame
    } else {
        NavigationTarget::SubFrame
    }
}

/// Whether a person activated the link. A script's `link.click()` has the same navigation type,
/// but no button; WebKit names one for the mouse and for Return.
fn is_person_click(action: &AnyObject) -> bool {
    // SAFETY: `WKNavigationAction.navigationType` returns an NSInteger.
    let kind: isize = unsafe { msg_send![action, navigationType] };
    // SAFETY: `WKNavigationAction.buttonNumber` returns an NSInteger.
    let button: isize = unsafe { msg_send![action, buttonNumber] };
    kind == LINK_ACTIVATED && button != 0
}

/// The status of an answer that is not a page of the preview, or `None` for a page.
fn refused_status(navigation_response: &AnyObject) -> Option<u16> {
    // SAFETY: `WKNavigationResponse.response` returns a retained NSURLResponse.
    let response: Retained<AnyObject> = unsafe { msg_send![navigation_response, response] };
    let http = AnyClass::get(c"NSHTTPURLResponse").is_some_and(|class| {
        // SAFETY: `isKindOfClass:` takes a class and returns a BOOL.
        let is_http: Bool = unsafe { msg_send![&response, isKindOfClass: class] };
        is_http.as_bool()
    });
    if !http {
        return Some(0);
    }
    let name = NSString::from_str(live_preview::PASSED_ON_HEADER);
    // SAFETY: the response is an NSHTTPURLResponse (checked above); the method takes an NSString
    // and returns a nullable retained NSString.
    let header: Option<Retained<NSString>> =
        unsafe { msg_send![&response, valueForHTTPHeaderField: &*name] };
    if live_preview::is_preview_page(header.map(|value| value.to_string()).as_deref()) {
        return None;
    }
    // SAFETY: `NSHTTPURLResponse.statusCode` returns an NSInteger.
    let status: isize = unsafe { msg_send![&response, statusCode] };
    Some(u16::try_from(status).unwrap_or(0))
}

fn load(web: &AnyObject, request: &AnyObject) {
    // SAFETY: `loadRequest:` takes a live NSURLRequest and returns a nullable WKNavigation.
    let _: Option<Retained<AnyObject>> = unsafe { msg_send![web, loadRequest: request] };
}

fn load_address(web: &AnyObject, address: &str) {
    let Some(class) = AnyClass::get(c"NSURLRequest") else {
        return;
    };
    let Some(url) = NSURL::URLWithString(&NSString::from_str(address)) else {
        return;
    };
    // SAFETY: `+requestWithURL:` takes a live NSURL and returns a retained NSURLRequest.
    let request: Retained<AnyObject> = unsafe { msg_send![class, requestWithURL: &*url] };
    load(web, &request);
}

/// What Back and Forward depend on. WebKit reports a change of either.
const HISTORY_KEYS: [&str; 2] = ["canGoBack", "canGoForward"];

/// The pages of one preview session. Dropping it stops the page and frees its data.
pub(crate) struct PreviewView {
    web: Retained<AnyObject>,
    /// WebKit does not retain its delegate.
    delegate: Retained<PreviewDelegate>,
}

impl PreviewView {
    /// Builds a view for `entry` and starts loading it, then goes on with `resume`. `None` when
    /// WebKit is not available.
    pub(crate) fn open(
        mtm: MainThreadMarker,
        frame: NSRect,
        entry: &PreviewEntry,
        resume: Option<PreviewPage>,
        on_event: OnEvent,
    ) -> Option<Self> {
        if !ensure_webkit_loaded() {
            return None;
        }
        let config_class = AnyClass::get(c"WKWebViewConfiguration")?;
        let store_class = AnyClass::get(c"WKWebsiteDataStore")?;
        let web_class = AnyClass::get(c"WKWebView")?;

        // SAFETY: main thread; `+new` returns a retained configuration.
        let config: Retained<AnyObject> = unsafe { msg_send![config_class, new] };
        // SAFETY: `+nonPersistentDataStore` returns a new in-memory store on every call.
        let store: Retained<AnyObject> = unsafe { msg_send![store_class, nonPersistentDataStore] };
        // SAFETY: `setWebsiteDataStore:` takes a live store and returns void.
        let _: () = unsafe { msg_send![&config, setWebsiteDataStore: &*store] };

        // SAFETY: `+alloc` returns an uninitialized instance.
        let alloc: Allocated<AnyObject> = unsafe { msg_send![web_class, alloc] };
        // SAFETY: `initWithFrame:configuration:` takes an NSRect and a live configuration.
        let web: Retained<AnyObject> =
            unsafe { msg_send![alloc, initWithFrame: frame, configuration: &*config] };
        let delegate = PreviewDelegate::new(mtm, NavigationGuard::new(entry, resume), on_event);
        // SAFETY: `setNavigationDelegate:` takes the live delegate, kept in `Self`.
        let _: () = unsafe { msg_send![&web, setNavigationDelegate: &*delegate] };
        // SAFETY: `setUIDelegate:` takes the live delegate, kept in `Self`.
        let _: () = unsafe { msg_send![&web, setUIDelegate: &*delegate] };

        for key in HISTORY_KEYS {
            // SAFETY: the delegate handles the observation and outlives it (`Drop` ends it). 0 asks
            // for no values, and the context may be null.
            unsafe {
                let () = msg_send![
                    &web,
                    addObserver: &*delegate,
                    forKeyPath: &*NSString::from_str(key),
                    options: 0usize,
                    context: std::ptr::null_mut::<c_void>()
                ];
            }
        }
        load_address(&web, entry.url().expose_secret());
        Some(Self { web, delegate })
    }

    /// Loads the page that did not come, or the one on screen.
    pub(crate) fn load_page(&self) {
        let address = self
            .delegate
            .ivars()
            .guard
            .borrow()
            .address(self.current_address());
        if let Some(address) = address {
            load_address(&self.web, &address);
        }
    }

    /// Where a next session goes on.
    pub(crate) fn page(&self) -> Option<PreviewPage> {
        let guard = self.delegate.ivars().guard.borrow();
        guard.page(self.current_address())
    }

    pub(crate) fn reload(&self) {
        // SAFETY: `reload` returns a nullable retained WKNavigation.
        let _: Option<Retained<AnyObject>> = unsafe { msg_send![&self.web, reload] };
    }

    pub(crate) fn go_back(&self) {
        // SAFETY: `goBack` returns a nullable retained WKNavigation, nil without a page.
        let _: Option<Retained<AnyObject>> = unsafe { msg_send![&self.web, goBack] };
    }

    pub(crate) fn go_forward(&self) {
        // SAFETY: `goForward` returns a nullable retained WKNavigation, nil without a page.
        let _: Option<Retained<AnyObject>> = unsafe { msg_send![&self.web, goForward] };
    }

    /// Whether there is a page to go back to, and one to go forward to.
    pub(crate) fn history(&self) -> (bool, bool) {
        // SAFETY: `canGoBack` returns a BOOL.
        let back: Bool = unsafe { msg_send![&self.web, canGoBack] };
        // SAFETY: `canGoForward` returns a BOOL.
        let forward: Bool = unsafe { msg_send![&self.web, canGoForward] };
        (back.as_bool(), forward.as_bool())
    }

    fn current_address(&self) -> Option<String> {
        // SAFETY: `WKWebView.URL` returns a nullable retained NSURL.
        let url: Option<Retained<NSURL>> = unsafe { msg_send![&self.web, URL] };
        Some(url?.absoluteString()?.to_string())
    }

    pub(crate) fn view(&self) -> &NSView {
        // SAFETY: WKWebView is an NSView subclass and `self.web` keeps it alive for this borrow.
        unsafe { &*Retained::as_ptr(&self.web).cast::<NSView>() }
    }
}

impl Drop for PreviewView {
    fn drop(&mut self) {
        for key in HISTORY_KEYS {
            // SAFETY: `open` added exactly this observation, and it is removed once.
            unsafe {
                let () = msg_send![
                    &self.web,
                    removeObserver: &*self.delegate,
                    forKeyPath: &*NSString::from_str(key)
                ];
            }
        }
        // SAFETY: `self.web` is a live WKWebView; `stopLoading` returns void.
        let _: () = unsafe { msg_send![&self.web, stopLoading] };
        // SAFETY: `setNavigationDelegate:` accepts nil and returns void.
        let _: () =
            unsafe { msg_send![&self.web, setNavigationDelegate: std::ptr::null::<AnyObject>()] };
        // SAFETY: `setUIDelegate:` accepts nil and returns void.
        let _: () = unsafe { msg_send![&self.web, setUIDelegate: std::ptr::null::<AnyObject>()] };
        self.view().removeFromSuperview();
    }
}

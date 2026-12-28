//! `WKScriptMessageHandler`, `WKNavigationDelegate`, and `WKUIDelegate` for `sigo.webview`
//! (ADR-0087 §5, SIGO-1059).
//!
//! Security invariants:
//! - Every `WKScriptMessage` MUST pass `policy::is_trusted_bridge_origin` (main frame + trusted
//!   origin). Messages from sandboxed Explainer iframes or foreign origins are logged and dropped.
//! - Main-frame and `target=_blank` navigations outside the configured origin are cancelled;
//!   `http`/`https` URLs route to the external browser handler and clicked `mailto:` links to the
//!   mail app, while `file://`, `javascript:`, `sigo://`, and `data:` are unconditionally rejected.
//! - Camera and microphone requests are denied without a prompt.
//! - JS dialogs (`alert`/`confirm`/`prompt`) and file pickers (`NSOpenPanel`) work natively and
//!   auto-resolve cleanly when the automation seam is active so tests never hang on modal sheets.

use std::cell::RefCell;
use std::path::Path;

use block2::Block;
use nsh_platform_macos::ComponentContext;
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSPoint, NSRect, NSSize, NSString, NSURL, ns_string,
};

use crate::appkit::webview::bridge_script::BRIDGE_HANDLER_NAME;
use crate::appkit::webview::download::{self, Download};
use crate::appkit::webview::policy::{self, NavigationDecision, WebOriginMode};
use crate::appkit::webview::window_drag::{self, WINDOW_DRAG_HANDLER_NAME};
use sigo_web_surface_client::WebHostFailure;

pub(crate) struct DelegateIvars {
    ports: super::Registration,
    cx: ComponentContext,
    origin_mode: RefCell<WebOriginMode>,
    /// Web surface host generation this view was built for.
    generation: u64,
    auto_dialog: bool,
    /// The files being saved, each with the address of its `WKDownload`.
    downloads: RefCell<Vec<(*const AnyObject, Download)>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    #[name = "SigoProdWebDelegate"]
    pub(crate) struct SigoWebDelegate;

    unsafe impl NSObjectProtocol for SigoWebDelegate {}

    impl SigoWebDelegate {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn did_receive_script_message(&self, _controller: &AnyObject, message: &AnyObject) {
            // Standard WebKit WKScriptMessage properties on the main thread.
            // SAFETY: `WKScriptMessage.name` returns a retained NSString.
            let name_ns: Retained<NSString> = unsafe { msg_send![message, name] };
            // SAFETY: `WKScriptMessage.frameInfo` returns a retained WKFrameInfo.
            let frame_info: Retained<AnyObject> = unsafe { msg_send![message, frameInfo] };
            // SAFETY: `WKFrameInfo.isMainFrame` returns a BOOL.
            let is_main: Bool = unsafe { msg_send![&frame_info, isMainFrame] };
            // SAFETY: `WKFrameInfo.securityOrigin` returns a retained WKSecurityOrigin.
            let origin: Retained<AnyObject> = unsafe { msg_send![&frame_info, securityOrigin] };
            // SAFETY: `WKSecurityOrigin.protocol` returns a retained NSString.
            let protocol: Retained<NSString> = unsafe { msg_send![&origin, protocol] };
            // SAFETY: `WKSecurityOrigin.host` returns a retained NSString.
            let host: Retained<NSString> = unsafe { msg_send![&origin, host] };
            // SAFETY: `WKSecurityOrigin.port` returns an NSInteger.
            let port: isize = unsafe { msg_send![&origin, port] };
            // SAFETY: `WKScriptMessage.body` returns a nullable retained object.
            let body: Option<Retained<AnyObject>> = unsafe { msg_send![message, body] };
            let body_str = body
                .map(|b| {
                    // SAFETY: every NSObject answers `description` with a retained NSString.
                    let desc: Retained<NSString> = unsafe { msg_send![&b, description] };
                    desc.to_string()
                })
                .unwrap_or_default();
            let (msg_name, is_main, protocol, host) = (
                name_ns.to_string(),
                is_main.as_bool(),
                protocol.to_string(),
                host.to_string(),
            );

            let mode = self.ivars().origin_mode.borrow().clone();
            if !policy::is_trusted_bridge_origin(is_main, &protocol, &host, port, &mode) {
                let origin_desc = format!("{protocol}://{host}:{port}");
                tracing::warn!(
                    handler = %msg_name,
                    is_main,
                    origin = %origin_desc,
                    "dropped untrusted WKScriptMessage (possible sandboxed iframe or foreign origin)"
                );
                if let Some(web_surface) = self.ivars().ports.web() {
                    web_surface.blocked_bridge(&origin_desc);
                }
                return;
            }

            if msg_name == WINDOW_DRAG_HANDLER_NAME {
                // SAFETY: `WKScriptMessage.webView` returns a nullable retained WKWebView, which
                // is an NSView.
                let web: Option<Retained<NSView>> = unsafe { msg_send![message, webView] };
                if let Some(window) = web.and_then(|web| web.window()) {
                    window_drag::act(&body_str, &window, self.mtm());
                }
                return;
            }

            if msg_name == BRIDGE_HANDLER_NAME
                && let Some(web_surface) = self.ivars().ports.web()
            {
                web_surface.bridge_frame(
                    self.ivars().generation,
                    body_str,
                );
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_policy_for_navigation(
            &self,
            _web: &AnyObject,
            action: &AnyObject,
            decide: &Block<dyn Fn(isize)>,
        ) {
            // Standard WebKit WKNavigationAction properties on the main thread.
            // SAFETY: `WKNavigationAction.targetFrame` returns a nullable retained WKFrameInfo.
            let frame: Option<Retained<AnyObject>> = unsafe { msg_send![action, targetFrame] };
            let is_new_window = frame.is_none();
            let is_main = frame.is_none_or(|f| {
                // SAFETY: `WKFrameInfo.isMainFrame` returns a BOOL.
                let b: Bool = unsafe { msg_send![&*f, isMainFrame] };
                b.as_bool()
            });
            // SAFETY: `WKNavigationAction.request` returns a retained NSURLRequest.
            let request: Retained<AnyObject> = unsafe { msg_send![action, request] };
            // SAFETY: `NSURLRequest.URL` returns a nullable retained NSURL.
            let ns_url: Option<Retained<NSURL>> = unsafe { msg_send![&request, URL] };
            let url = ns_url
                .and_then(|u| u.absoluteString())
                .map(|s| s.to_string())
                .unwrap_or_default();

            let mode = self.ivars().origin_mode.borrow().clone();
            if asks_to_save(action) && policy::is_app_download(&url, is_from_main_frame(action), &mode)
            {
                decide.call((download::POLICY_DOWNLOAD,));
                return;
            }
            match policy::classify_navigation(
                &url,
                is_main,
                is_new_window,
                followed_by_user(action),
                &mode,
            ) {
                NavigationDecision::Allow => {
                    decide.call((1,));
                }
                NavigationDecision::CancelAndOpenExternal => {
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.open_external(&url);
                    }
                    decide.call((0,));
                }
                NavigationDecision::CancelAndOpenLink => {
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.open_link(&url);
                    }
                    decide.call((0,));
                }
                NavigationDecision::Cancel => {
                    tracing::warn!(url = %policy::url_for_log(&url), is_main, "blocked disallowed WKWebView navigation");
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.blocked_navigation(&url);
                    }
                    decide.call((0,));
                }
            }
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn navigation_became_download(
            &self,
            _web: &AnyObject,
            _action: &AnyObject,
            download: &AnyObject,
        ) {
            // SAFETY: `WKDownload.delegate` is weak, and this delegate lives as long as its web view.
            let _: () = unsafe { msg_send![download, setDelegate: self] };
        }

        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn decide_download_destination(
            &self,
            download: &AnyObject,
            _response: &AnyObject,
            suggested: &NSString,
            complete: &Block<dyn Fn(*mut NSURL)>,
        ) {
            let place = download::destination(&suggested.to_string(), self.ivars().auto_dialog);
            let Some(place) = place else {
                complete.call((std::ptr::null_mut(),));
                return;
            };
            let saving = match Download::begin(place.clone()) {
                Ok(saving) => saving,
                Err(error) => {
                    complete.call((std::ptr::null_mut(),));
                    self.say_not_saved(&place, &error.to_string());
                    return;
                }
            };
            let url =
                NSURL::fileURLWithPath(&NSString::from_str(&saving.arriving().to_string_lossy()));
            self.ivars()
                .downloads
                .borrow_mut()
                .push((std::ptr::from_ref(download), saving));
            complete.call((Retained::as_ptr(&url).cast_mut(),));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn download_did_finish(&self, download: &AnyObject) {
            if let Some(saving) = self.take_download(download)
                && let Err(error) = saving.finish()
            {
                self.say_not_saved(&saving.place, &error.to_string());
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn download_did_fail(
            &self,
            download: &AnyObject,
            _error: &AnyObject,
            _resume: Option<&AnyObject>,
        ) {
            // Nothing is taken when the person chose no place.
            if let Some(saving) = self.take_download(download) {
                self.say_not_saved(&saving.place, "the download did not finish");
            }
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start_provisional(&self, web: &AnyObject, _navigation: Option<&AnyObject>) {
            let url = web_url_string(web);
            self.ivars()
                .cx
                .emit("loadStart", serde_json::json!({ "url": url }));
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish_navigation(&self, web: &AnyObject, _navigation: Option<&AnyObject>) {
            let url = web_url_string(web);
            let title = web_title_string(web);
            if let Some(web_surface) = self.ivars().ports.web() {
                web_surface.loaded(&url, &title);
            }
            self.ivars()
                .cx
                .emit("load", serde_json::json!({ "url": url, "title": title }));
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail_navigation(
            &self,
            _web: &AnyObject,
            _navigation: Option<&AnyObject>,
            error: &AnyObject,
        ) {
            self.emit_nav_error(error);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(
            &self,
            _web: &AnyObject,
            _navigation: Option<&AnyObject>,
            error: &AnyObject,
        ) {
            self.emit_nav_error(error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn content_process_terminated(&self, _web: &AnyObject) {
            tracing::error!("WKWebView WebContent process terminated");
            if let Some(web_surface) = self.ivars().ports.web() {
                web_surface.terminated(self.ivars().generation);
            }
        }

        #[unsafe(method(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create_web_view_for_popup(
            &self,
            web: &AnyObject,
            _config: &AnyObject,
            action: &AnyObject,
            _features: &AnyObject,
        ) -> *mut AnyObject {
            // SAFETY: `WKNavigationAction.request` returns a retained NSURLRequest (main thread).
            let request: Retained<AnyObject> = unsafe { msg_send![action, request] };
            // SAFETY: `NSURLRequest.URL` returns a nullable retained NSURL.
            let ns_url: Option<Retained<NSURL>> = unsafe { msg_send![&request, URL] };
            let url = ns_url
                .and_then(|u| u.absoluteString())
                .map(|s| s.to_string())
                .unwrap_or_default();
            let mode = self.ivars().origin_mode.borrow().clone();
            match policy::classify_navigation(&url, true, true, followed_by_user(action), &mode) {
                NavigationDecision::Allow => {
                    if let (Some(ns_url), Some(req_cls)) = (
                        NSURL::URLWithString(&NSString::from_str(&url)),
                        AnyClass::get(c"NSURLRequest"),
                    ) {
                        // Load the trusted same-origin popup in place in the single WKWebView.
                        // SAFETY: `+requestWithURL:` takes a live NSURL and returns a request.
                        let req: Retained<AnyObject> =
                            unsafe { msg_send![req_cls, requestWithURL: &*ns_url] };
                        // SAFETY: `loadRequest:` takes the request and returns a nullable
                        // WKNavigation.
                        let _: Option<Retained<AnyObject>> =
                            unsafe { msg_send![web, loadRequest: &*req] };
                    }
                }
                NavigationDecision::CancelAndOpenExternal => {
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.open_external(&url);
                    }
                }
                NavigationDecision::CancelAndOpenLink => {
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.open_link(&url);
                    }
                }
                NavigationDecision::Cancel => {
                    tracing::warn!(url = %policy::url_for_log(&url), "blocked disallowed WKWebView target=_blank popup");
                    if let Some(web_surface) = self.ivars().ports.web() {
                        web_surface.blocked_navigation(&url);
                    }
                }
            }
            std::ptr::null_mut()
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn request_media_capture(
            &self,
            _web: &AnyObject,
            _origin: &AnyObject,
            _frame: &AnyObject,
            capture_type: isize,
            decide: &Block<dyn Fn(isize)>,
        ) {
            decide.call((policy::media_capture_decision(capture_type),));
        }

        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn run_js_alert(
            &self,
            _web: &AnyObject,
            message: &NSString,
            _frame: &AnyObject,
            complete: &Block<dyn Fn()>,
        ) {
            let msg = message.to_string();
            if !self.ivars().auto_dialog {
                show_ns_alert(&msg, false, None);
            }
            complete.call(());
        }

        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn run_js_confirm(
            &self,
            _web: &AnyObject,
            message: &NSString,
            _frame: &AnyObject,
            complete: &Block<dyn Fn(Bool)>,
        ) {
            let msg = message.to_string();
            let accepted = if self.ivars().auto_dialog {
                true
            } else {
                show_ns_alert(&msg, true, None).0
            };
            complete.call((Bool::new(accepted),));
        }

        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        fn run_js_prompt(
            &self,
            _web: &AnyObject,
            prompt: &NSString,
            default_text: Option<&NSString>,
            _frame: &AnyObject,
            complete: &Block<dyn Fn(*mut NSString)>,
        ) {
            let msg = prompt.to_string();
            let default_str = default_text.map(ToString::to_string).unwrap_or_default();
            if self.ivars().auto_dialog {
                let reply = NSString::from_str(&default_str);
                complete.call((Retained::as_ptr(&reply).cast_mut(),));
                return;
            }
            let (accepted, text) = show_ns_alert(&msg, true, Some(&default_str));
            if accepted {
                let reply = NSString::from_str(&text.unwrap_or_default());
                complete.call((Retained::as_ptr(&reply).cast_mut(),));
            } else {
                complete.call((std::ptr::null_mut(),));
            }
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn run_open_panel(
            &self,
            _web: &AnyObject,
            params: &AnyObject,
            _frame: &AnyObject,
            complete: &Block<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            if self.ivars().auto_dialog {
                complete.call((std::ptr::null_mut(),));
                return;
            }
            // SAFETY: `WKOpenPanelParameters.allowsMultipleSelection` returns a BOOL.
            let allows_multiple: Bool = unsafe { msg_send![params, allowsMultipleSelection] };
            // SAFETY: `WKOpenPanelParameters.allowsDirectories` returns a BOOL.
            let allows_dirs: Bool = unsafe { msg_send![params, allowsDirectories] };
            if let Some(urls) =
                crate::appkit::open_panel::run(allows_dirs.as_bool(), allows_multiple.as_bool())
            {
                complete.call((Retained::as_ptr(&urls).cast_mut(),));
            } else {
                complete.call((std::ptr::null_mut(),));
            }
        }
    }
);

impl SigoWebDelegate {
    pub(crate) fn new(
        mtm: MainThreadMarker,
        cx: ComponentContext,
        origin_mode: WebOriginMode,
        generation: u64,
        ports: super::Registration,
    ) -> Retained<Self> {
        let auto_dialog = {
            #[cfg(feature = "automation")]
            {
                std::env::var_os("SIGO_AUTOMATION_SOCKET").is_some()
            }
            #[cfg(not(feature = "automation"))]
            {
                false
            }
        };
        let this = Self::alloc(mtm).set_ivars(DelegateIvars {
            cx,
            origin_mode: RefCell::new(origin_mode),
            generation,
            auto_dialog,
            downloads: RefCell::default(),
            ports,
        });
        // SAFETY: NSObject designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    fn say_not_saved(&self, place: &Path, reason: &str) {
        tracing::warn!(reason, "the Web surface could not save a file");
        if !self.ivars().auto_dialog {
            show_ns_alert(&download::not_saved_message(place), false, None);
        }
    }

    fn take_download(&self, download: &AnyObject) -> Option<Download> {
        let mut downloads = self.ivars().downloads.borrow_mut();
        let at = downloads
            .iter()
            .position(|(of, _)| std::ptr::eq(*of, download))?;
        Some(downloads.swap_remove(at).1)
    }

    fn emit_nav_error(&self, error: &AnyObject) {
        // SAFETY: `NSError.domain` returns a retained NSString.
        let domain: Retained<NSString> = unsafe { msg_send![error, domain] };
        // SAFETY: `NSError.code` returns an NSInteger.
        let code: isize = unsafe { msg_send![error, code] };
        // SAFETY: `NSError.localizedDescription` returns a retained NSString.
        let message: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
        let (domain, message) = (domain.to_string(), message.to_string());
        // Ignore deliberate navigation cancellations (-999 NSURLErrorCancelled, 102 WebKit frame load interrupted).
        if (domain == "NSURLErrorDomain" && code == -999)
            || (domain == "WebKitErrorDomain" && code == 102)
        {
            return;
        }
        tracing::warn!(domain = %domain, code, message = %message, "WKWebView navigation failed");
        if let Some(web_surface) = self.ivars().ports.web() {
            web_surface.failed(self.ivars().generation, WebHostFailure::Unreachable);
        }
    }
}

/// The page saves a file: a link with `download`.
fn asks_to_save(action: &AnyObject) -> bool {
    // SAFETY: `WKNavigationAction.shouldPerformDownload` returns a BOOL.
    let saves: Bool = unsafe { msg_send![action, shouldPerformDownload] };
    saves.as_bool()
}

fn is_from_main_frame(action: &AnyObject) -> bool {
    // SAFETY: `WKNavigationAction.sourceFrame` returns a retained WKFrameInfo, which WebKit leaves
    // out for some actions of the app itself.
    let frame: Option<Retained<AnyObject>> = unsafe { msg_send![action, sourceFrame] };
    frame.is_some_and(|frame| {
        // SAFETY: `WKFrameInfo.isMainFrame` returns a BOOL.
        let main: Bool = unsafe { msg_send![&frame, isMainFrame] };
        main.as_bool()
    })
}

/// See [`policy::is_link_followed_by_user`].
pub(in crate::appkit) fn followed_by_user(action: &AnyObject) -> bool {
    // SAFETY: `WKNavigationAction.navigationType` returns a WKNavigationType (NSInteger).
    let kind: isize = unsafe { msg_send![action, navigationType] };
    // SAFETY: `WKNavigationAction.buttonNumber` returns an NSInteger.
    let button: isize = unsafe { msg_send![action, buttonNumber] };
    policy::is_link_followed_by_user(kind, button)
}

fn show_ns_alert(
    message: &str,
    has_cancel: bool,
    prompt_default: Option<&str>,
) -> (bool, Option<String>) {
    let Some(alert_cls) = AnyClass::get(c"NSAlert") else {
        return (false, None);
    };
    // Standard AppKit NSAlert modal on the main thread.
    // SAFETY: `+[NSAlert new]` returns a retained alert.
    let alert: Retained<AnyObject> = unsafe { msg_send![alert_cls, new] };
    // SAFETY: `setMessageText:` takes an NSString and returns void.
    let _: () = unsafe { msg_send![&alert, setMessageText: &*NSString::from_str(message)] };
    // SAFETY: `addButtonWithTitle:` takes an NSString and returns the new NSButton.
    let _: Option<Retained<AnyObject>> =
        unsafe { msg_send![&alert, addButtonWithTitle: ns_string!("OK")] };
    if has_cancel {
        // SAFETY: `addButtonWithTitle:` takes an NSString and returns the new NSButton.
        let _: Option<Retained<AnyObject>> =
            unsafe { msg_send![&alert, addButtonWithTitle: ns_string!("Cancel")] };
    }
    let field: Option<Retained<AnyObject>> = if let Some(def) = prompt_default {
        AnyClass::get(c"NSTextField").map(|tf_cls| {
            // SAFETY: `+alloc` on NSTextField returns an uninitialized instance.
            let alloc: Allocated<AnyObject> = unsafe { msg_send![tf_cls, alloc] };
            let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(260.0, 24.0));
            // SAFETY: `initWithFrame:` takes an NSRect and returns the initialized field.
            let tf: Retained<AnyObject> = unsafe { msg_send![alloc, initWithFrame: rect] };
            // SAFETY: `setStringValue:` takes an NSString and returns void.
            let _: () = unsafe { msg_send![&tf, setStringValue: &*NSString::from_str(def)] };
            // SAFETY: `setAccessoryView:` takes a live NSView and returns void.
            let _: () = unsafe { msg_send![&alert, setAccessoryView: &*tf] };
            tf
        })
    } else {
        None
    };
    // NSAlertFirstButtonReturn = 1000.
    // SAFETY: `runModal` returns an NSModalResponse (NSInteger).
    let response: isize = unsafe { msg_send![&alert, runModal] };
    let accepted = response == 1000;
    let text = field.map(|tf| {
        // SAFETY: `stringValue` returns a retained NSString.
        let s: Retained<NSString> = unsafe { msg_send![&tf, stringValue] };
        s.to_string()
    });
    (accepted, text)
}

fn web_url_string(web: &AnyObject) -> String {
    // SAFETY: WKWebView.URL on main thread.
    let url: Option<Retained<NSURL>> = unsafe { msg_send![web, URL] };
    url.and_then(|u| u.absoluteString())
        .map(|s| s.to_string())
        .unwrap_or_default()
}

fn web_title_string(web: &AnyObject) -> String {
    // SAFETY: WKWebView.title on main thread.
    let title: Option<Retained<NSString>> = unsafe { msg_send![web, title] };
    title.map(|t| t.to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use nsh_platform_macos::objc2::{ClassType as _, sel};

    use super::*;

    #[test]
    fn webkit_can_ask_the_delegate_about_media_capture() {
        let selector = sel!(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:);
        assert!(SigoWebDelegate::class().instance_method(selector).is_some());
    }

    #[test]
    fn webkit_can_ask_the_delegate_where_a_file_goes() {
        for selector in [
            sel!(webView:navigationAction:didBecomeDownload:),
            sel!(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:),
            sel!(downloadDidFinish:),
            sel!(download:didFailWithError:resumeData:),
        ] {
            assert!(SigoWebDelegate::class().instance_method(selector).is_some());
        }
    }
}

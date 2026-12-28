//! Sigo-owned `sigo.webview` NSH native component for macOS (ADR-0087 §5, SIGO-1059, SIGO-1061).
//!
//! Submodule layout:
//! - `policy.rs`: Pure origin, path-containment, CSP, navigation, external-URL, and per-account
//!   UUIDv5 policy (zero `unsafe`).
//! - `scheme_handler.rs`: Production `SigoSchemeHandler` (`WKURLSchemeHandler`) serving bundled
//!   `apps/web/dist` at `sigo-app://web/` with zero loopback HTTP listeners.
//! - `content_rules.rs`: Two-layer `WKContentRuleList` generator and compiler attached before the
//!   first navigation, with dynamic Service-origin recompilation support.
//! - `bridge_script.rs`: Document-start `WKUserScript` (`window.sigoDesktopBridge` + caret keeper).
//! - `data_store.rs`: Per-account `WKWebsiteDataStore` selection and sign-out wipe with retry.
//! - `delegate.rs`: `WKScriptMessageHandler`, `WKNavigationDelegate`, and `WKUIDelegate`.
//! - `mod.rs`: Demand-allocated long-lived `WKWebView` lifecycle, `sigo.webview` `NativeComponent`,
//!   main-thread registry for bridge delivery, `evaluateJavaScript` automation seam, and
//!   bidirectional `makeFirstResponder` focus handoff (ADR-0093, SIGO-1150).
//! - `dialog.rs`: `sigo.webview.dialog`, which borrows the view for a dialog over the whole window.

pub(crate) mod bridge_script;
pub(crate) mod content_rules;
pub(crate) mod data_store;
pub(super) mod delegate;
mod dialog;
mod download;
pub(crate) mod policy;
mod scheme_handler;
pub(crate) mod signed_out_drafts;
mod window_drag;

use sigo_types::id::{AccountId, TabId};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_core::{FocusDirection, JsonValue};
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAutoresizingMaskOptions, NSEvent, NSEventModifierFlags, NSResponder, NSView,
};
#[cfg(feature = "automation")]
use nsh_platform_macos::objc2_foundation::{NSNotFound, NSRange};
use nsh_platform_macos::objc2_foundation::{NSRect, NSString, NSURL};
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};
use tokio::sync::oneshot;

use crate::appkit::ports::{Registration, WebSession};
use crate::appkit::webkit::ensure_webkit_loaded;
use crate::appkit::webview::bridge_script::{BRIDGE_HANDLER_NAME, build_bridge_user_script};
use crate::appkit::webview::content_rules::compile_and_attach_content_rules;
use crate::appkit::webview::data_store::{
    configure_website_data_store, remove_data_store_with_retry,
};
use crate::appkit::webview::delegate::SigoWebDelegate;
use crate::appkit::webview::policy::{
    BUNDLED_SCHEME, WebOriginMode, build_csp, initial_url, js_string_literal,
};
use crate::appkit::webview::scheme_handler::SigoSchemeHandler;
use crate::appkit::webview::signed_out_drafts::SignedOutDrafts;
use crate::appkit::webview::window_drag::{
    TITLE_ROW_ATTRIBUTE, WINDOW_DRAG_HANDLER_NAME, window_drag_script,
};
use sigo_web_surface_client::WebHostFailure;
use sigo_web_surface_client::{PageZoom, PageZoomLevel};

pub(crate) use dialog::picture_page;

/// Registered NSH native component tag name consumed by `nativeComponent("sigo.webview", ...)`.
pub(crate) const NAME: &str = "sigo.webview";

/// What the page may post to; `SigoWebDelegate` receives both and checks who sent it.
const MESSAGE_HANDLERS: [&str; 2] = [BRIDGE_HANDLER_NAME, WINDOW_DRAG_HANDLER_NAME];

fn audit_storage_enabled() -> bool {
    #[cfg(any(debug_assertions, feature = "automation"))]
    {
        cfg!(feature = "automation")
            || std::env::var("SIGO_WEB_AUDIT_STORAGE").is_ok_and(|v| v == "1")
    }
    #[cfg(not(any(debug_assertions, feature = "automation")))]
    {
        false
    }
}

/// Replaces all document-start `WKUserScript` entries on `content_controller` with a freshly
/// generated bridge script bound to `service_origin`.
///
/// # Safety
/// Must be called on the macOS AppKit main thread with a valid `WKUserContentController`.
unsafe fn install_bridge_user_script(content_controller: &AnyObject, props: &WebViewProps) {
    let mut bridge_js =
        build_bridge_user_script(props.service_origin.as_deref(), audit_storage_enabled());
    bridge_js.push_str(&window_drag_script());
    bridge_js.push_str(&place_script(props));
    if let Some(drafts) = &props.signed_out_drafts {
        bridge_js.push_str(&drafts.restore_script());
    }
    // The caller guarantees the main thread and a valid `WKUserContentController`.
    // SAFETY: `removeAllUserScripts` takes no arguments and returns void.
    let _: () = unsafe { msg_send![content_controller, removeAllUserScripts] };
    if let Some(script_cls) = AnyClass::get(c"WKUserScript") {
        // SAFETY: `+alloc` on the `WKUserScript` class returns an uninitialized instance.
        let alloc: Allocated<AnyObject> = unsafe { msg_send![script_cls, alloc] };
        // WKUserScriptInjectionTimeAtDocumentStart = 0, forMainFrameOnly = YES.
        // SAFETY: `initWithSource:injectionTime:forMainFrameOnly:` takes an NSString, an
        // NSInteger and a BOOL and returns the initialized script.
        let script: Retained<AnyObject> = unsafe {
            msg_send![
                alloc,
                initWithSource: &*NSString::from_str(&bridge_js),
                injectionTime: 0isize,
                forMainFrameOnly: Bool::YES
            ]
        };
        // SAFETY: `addUserScript:` takes a live `WKUserScript` and returns void.
        let _: () = unsafe { msg_send![content_controller, addUserScript: &*script] };
    }
}

/// Publishes the space native window controls take, in the page's zoomed CSS pixels, and whether the
/// page is a dialog over the whole window.
fn place_script(props: &WebViewProps) -> String {
    let inset = f64::from(props.header_inset.unwrap_or(0)) / props.page_zoom.factor();
    let dialog = props.dialog;
    let title_row = props.header_inset.is_some() && !dialog;
    format!(
        ";(() => {{
            const apply = () => {{
                document.documentElement.style.setProperty('--sigo-native-header-inset', '{inset}px');
                document.documentElement.toggleAttribute('data-sigo-dialog', {dialog});
                document.documentElement.toggleAttribute('{TITLE_ROW_ATTRIBUTE}', {title_row});
            }};
            if (document.documentElement) apply();
            else {{
                const observer = new MutationObserver(() => {{
                    if (!document.documentElement) return;
                    observer.disconnect();
                    apply();
                }});
                observer.observe(document, {{ childList: true }});
            }}
        }})();"
    )
}

/// Tells the current document and every later one where it is.
fn update_place(web: &AnyObject, content_controller: &AnyObject, props: &WebViewProps) {
    // SAFETY: callers run on the AppKit main thread with a live `WKUserContentController`.
    unsafe { install_bridge_user_script(content_controller, props) };
    let script = NSString::from_str(&place_script(props));
    // SAFETY: main thread; `evaluateJavaScript:completionHandler:` takes an NSString and a
    // nullable block and returns void.
    unsafe {
        let _: () = msg_send![
            web,
            evaluateJavaScript: &*script,
            completionHandler: std::ptr::null::<AnyObject>()
        ];
    }
}

fn apply_page_zoom(web: &AnyObject, level: PageZoomLevel) {
    // SAFETY: main-thread `WKWebView.setPageZoom:` (macOS 11+) takes a CGFloat and returns void.
    let _: () = unsafe { msg_send![web, setPageZoom: level.factor()] };
}

fn reload_webview(web: &AnyObject) {
    // SAFETY: Main-thread WKWebView.reload to re-fetch bundled document with updated CSP.
    unsafe {
        let _: Option<Retained<AnyObject>> = msg_send![web, reload];
    }
}

/// Notifies the embedded SPA that the surface gained or lost visibility so visibility-dependent
/// work and CSS animations pause while hidden (ADR-0093 Web surfaces, SIGO-1150).
fn notify_surface_visibility(web: &AnyObject, visible: bool) {
    let js =
        format!("window.__sigoSetSurfaceVisible && window.__sigoSetSurfaceVisible({visible});");
    // SAFETY: Main-thread WKWebView.evaluateJavaScript:completionHandler:.
    unsafe {
        let _: () = msg_send![
            web,
            evaluateJavaScript: &*NSString::from_str(&js),
            completionHandler: std::ptr::null::<AnyObject>()
        ];
    }
}

#[derive(Default, Clone)]
struct WebViewProps {
    service_origin: Option<String>,
    visible: bool,
    /// From the edge of a full page to the end of the window controls over it; none in a peek,
    /// whose title row is not at the top of the window.
    header_inset: Option<u32>,
    /// In `sigo.webview.dialog`, with nothing drawn around the dialog.
    dialog: bool,
    page_zoom: PageZoomLevel,
    inspectable: bool,
    /// For the first document of a view that follows signing in.
    signed_out_drafts: Option<SignedOutDrafts>,
}

struct LiveWebView {
    web: Retained<AnyObject>,
    config: Retained<AnyObject>,
    content_controller: Retained<AnyObject>,
    /// Retained while `WKWebView` holds weak/unowned delegate references.
    _delegate: Retained<SigoWebDelegate>,
    scheme_handler: Option<Retained<SigoSchemeHandler>>,
}

impl LiveWebView {
    fn view(&self) -> &NSView {
        // SAFETY: WKWebView is an NSView subclass and `self.web` keeps it alive for this borrow.
        unsafe { &*(Retained::as_ptr(&self.web).cast::<NSView>()) }
    }

    fn teardown(&self) {
        if let Some(handler) = &self.scheme_handler {
            handler.cancel_all();
        }
        // Breaks WKWebView -> WKUserContentController -> delegate retain cycles on the main thread.
        // SAFETY: `self.web` is a live WKWebView; `stopLoading` returns void.
        let _: () = unsafe { msg_send![&self.web, stopLoading] };
        // SAFETY: `setNavigationDelegate:` accepts nil and returns void.
        let _: () =
            unsafe { msg_send![&self.web, setNavigationDelegate: std::ptr::null::<AnyObject>()] };
        // SAFETY: `setUIDelegate:` accepts nil and returns void.
        let _: () = unsafe { msg_send![&self.web, setUIDelegate: std::ptr::null::<AnyObject>()] };
        // SAFETY: `self.config` is a live WKWebViewConfiguration; `userContentController` returns
        // a retained controller.
        let content: Retained<AnyObject> =
            unsafe { msg_send![&self.config, userContentController] };
        for name in MESSAGE_HANDLERS {
            // SAFETY: `removeScriptMessageHandlerForName:` takes an NSString and returns void.
            unsafe {
                let _: () = msg_send![
                    &content,
                    removeScriptMessageHandlerForName: &*NSString::from_str(name)
                ];
            }
        }
        // SAFETY: `removeAllUserScripts` takes no arguments and returns void.
        let _: () = unsafe { msg_send![&content, removeAllUserScripts] };
        // SAFETY: `removeAllContentRuleLists` takes no arguments and returns void.
        let _: () = unsafe { msg_send![&content, removeAllContentRuleLists] };
        self.view().removeFromSuperview();
    }
}

define_class!(
    /// Hosts the `WKWebView` and takes the page zoom keys of the window it is visible in.
    ///
    /// NSH never fires a `notEditing` binding while a hosted view or text field has the keyboard,
    /// so the zoom keys arrive here. A key NSH does fire is routed in `DesktopShortcutsBootstrap`.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Registration]
    #[name = "SigoDesktopWebHostView"]
    struct SigoWebHostView;

    impl SigoWebHostView {
        #[unsafe(method(performKeyEquivalent:))]
        fn perform_key_equivalent(&self, event: &NSEvent) -> bool {
            self.zoom_for_key(event) || {
                // SAFETY: Invokes the superclass method on the AppKit main thread.
                let handled: Bool = unsafe { msg_send![super(self), performKeyEquivalent: event] };
                handled.as_bool()
            }
        }
    }
);

impl SigoWebHostView {
    fn new(mtm: MainThreadMarker, ports: Registration) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ports);
        // SAFETY: Invokes `NSView`'s designated initializer.
        unsafe { msg_send![super(this), initWithFrame: NSRect::ZERO] }
    }

    fn zoom_for_key(&self, event: &NSEvent) -> bool {
        // `performKeyEquivalent:` visits hidden views and every view of the window.
        if self.isHiddenOrHasHiddenAncestor()
            || !event
                .modifierFlags()
                .contains(NSEventModifierFlags::Command)
        {
            return false;
        }
        let Some(zoom) = crate::appkit::pane::keystroke(event)
            .and_then(|stroke| PageZoom::from_keystroke(&stroke))
        else {
            return false;
        };
        // A focused terminal changes its font with the same keys.
        if self
            .window()
            .is_none_or(|window| crate::appkit::pane::terminal_has_keyboard(&window))
        {
            return false;
        }
        self.ivars().web().is_some_and(|port| port.zoom(zoom))
    }
}

struct SharedWebViewState {
    container: Retained<SigoWebHostView>,
    /// Has the live view instead of `container` while a dialog is up.
    dialog: Option<Retained<SigoWebHostView>>,
    /// The page a dialog replaced, drawn in `container` meanwhile.
    picture: Option<Retained<NSView>>,
    cx: ComponentContext,
    props: WebViewProps,
    live: Option<LiveWebView>,
}

type ActiveWebViewEntry = (Rc<RefCell<SharedWebViewState>>, Rc<Cell<bool>>);

thread_local! {
    /// Main-thread handle to the active window's long-lived `sigo.webview` instance.
    static ACTIVE_WEBVIEW: RefCell<Option<ActiveWebViewEntry>> =
        const { RefCell::new(None) };
}

fn load_url(web: &AnyObject, url: &str) {
    let Some(ns_url) = NSURL::URLWithString(&NSString::from_str(url)) else {
        tracing::warn!(url = %policy::url_for_log(url), "sigo.webview ignored invalid URL");
        return;
    };
    let Some(req_cls) = AnyClass::get(c"NSURLRequest") else {
        return;
    };
    // SAFETY: `+requestWithURL:` takes a live NSURL and returns a retained NSURLRequest.
    let req: Retained<AnyObject> = unsafe { msg_send![req_cls, requestWithURL: &*ns_url] };
    // SAFETY: Standard WKWebView `loadRequest:` on the main thread; it returns a nullable
    // WKNavigation.
    let _: Option<Retained<AnyObject>> = unsafe { msg_send![web, loadRequest: &*req] };
}

/// Creates the view for `generation` and starts loading the Web app.
fn build_live_webview(
    state: &Rc<RefCell<SharedWebViewState>>,
    alive: &Rc<Cell<bool>>,
    generation: u64,
    web_surface: &dyn WebSession,
) -> Result<(), WebHostFailure> {
    let config = web_surface.configuration()?;
    let origin_mode = config.origin;
    let target_url = initial_url("/", &origin_mode).ok_or(WebHostFailure::Unreachable)?;
    let mtm = MainThreadMarker::new().ok_or(WebHostFailure::Unreachable)?;
    if !ensure_webkit_loaded() {
        return Err(WebHostFailure::Unreachable);
    }
    let config_cls = AnyClass::get(c"WKWebViewConfiguration").ok_or(WebHostFailure::Unreachable)?;
    let web_cls = AnyClass::get(c"WKWebView").ok_or(WebHostFailure::Unreachable)?;

    let (props, container, cx, ports) = {
        let mut st = state.borrow_mut();
        if !config.service.is_empty() {
            st.props.service_origin = Some(config.service);
        }
        st.props.page_zoom = config.zoom;
        st.props.signed_out_drafts = config.signed_out_drafts;
        (
            st.props.clone(),
            st.container.clone(),
            st.cx.clone(),
            st.container.ivars().clone(),
        )
    };

    let is_bundled = matches!(origin_mode, WebOriginMode::BundledScheme { .. });
    let scheme_handler = match &origin_mode {
        WebOriginMode::BundledScheme { root } => {
            let csp = build_csp(props.service_origin.as_deref());
            Some(SigoSchemeHandler::new(
                mtm,
                root.clone(),
                csp,
                ports.clone(),
            ))
        }
        WebOriginMode::DevOrigin(_) => None,
    };

    let delegate = SigoWebDelegate::new(mtm, cx, origin_mode, generation, ports);

    // All WebKit configuration and WKWebView initialization happens on the AppKit main thread.
    let store_uuid = config.store_uuid;
    // SAFETY: `+new` on WKWebViewConfiguration returns a retained configuration.
    let config: Retained<AnyObject> = unsafe { msg_send![config_cls, new] };
    // SAFETY: main thread, and `config` is a live WKWebViewConfiguration.
    let store_uuid = unsafe { configure_website_data_store(&config, store_uuid) };

    // SAFETY: `preferences` returns the configuration's retained WKPreferences.
    let preferences: Retained<AnyObject> = unsafe { msg_send![&config, preferences] };
    // SAFETY: `setElementFullscreenEnabled:` takes a BOOL and returns void.
    let _: () = unsafe { msg_send![&preferences, setElementFullscreenEnabled: Bool::YES] };
    // SAFETY: `defaultWebpagePreferences` returns the retained WKWebpagePreferences.
    let page_prefs: Retained<AnyObject> = unsafe { msg_send![&config, defaultWebpagePreferences] };
    // SAFETY: `setAllowsContentJavaScript:` takes a BOOL and returns void.
    let _: () = unsafe { msg_send![&page_prefs, setAllowsContentJavaScript: Bool::YES] };

    // Register custom `sigo-app` WKURLSchemeHandler BEFORE creating WKWebView.
    if let Some(handler) = &scheme_handler {
        let scheme_ns = NSString::from_str(BUNDLED_SCHEME);
        // SAFETY: `+handlesURLScheme:` takes an NSString and returns a BOOL.
        let handled: Bool = unsafe { msg_send![web_cls, handlesURLScheme: &*scheme_ns] };
        if !handled.as_bool() {
            // SAFETY: `setURLSchemeHandler:forURLScheme:` takes a live WKURLSchemeHandler and an
            // NSString and returns void.
            unsafe {
                let _: () = msg_send![
                    &config,
                    setURLSchemeHandler: &**handler,
                    forURLScheme: &*scheme_ns
                ];
            }
        }
    }

    // SAFETY: `userContentController` returns the configuration's retained controller.
    let content: Retained<AnyObject> = unsafe { msg_send![&config, userContentController] };
    for name in MESSAGE_HANDLERS {
        // SAFETY: `addScriptMessageHandler:name:` takes a live WKScriptMessageHandler and an
        // NSString and returns void.
        unsafe {
            let _: () = msg_send![
                &content,
                addScriptMessageHandler: &*delegate,
                name: &*NSString::from_str(name)
            ];
        }
    }

    // SAFETY: main thread, and `content` is a live WKUserContentController.
    unsafe { install_bridge_user_script(&content, &props) };

    // SAFETY: `+alloc` on the WKWebView class returns an uninitialized instance.
    let alloc: Allocated<AnyObject> = unsafe { msg_send![web_cls, alloc] };
    // SAFETY: `initWithFrame:configuration:` takes an NSRect and a live configuration and returns
    // the initialized WKWebView.
    let web: Retained<AnyObject> = unsafe {
        msg_send![
            alloc,
            initWithFrame: container.bounds(),
            configuration: &*config
        ]
    };
    apply_page_zoom(&web, props.page_zoom);
    // SAFETY: `setNavigationDelegate:` takes the live delegate (retained in `LiveWebView`).
    let _: () = unsafe { msg_send![&web, setNavigationDelegate: &*delegate] };
    // SAFETY: `setUIDelegate:` takes the live delegate (retained in `LiveWebView`).
    let _: () = unsafe { msg_send![&web, setUIDelegate: &*delegate] };

    // SAFETY: `respondsToSelector:` takes a selector and returns a BOOL.
    let responds_inspect: Bool =
        unsafe { msg_send![&web, respondsToSelector: sel!(setInspectable:)] };
    if responds_inspect.as_bool() {
        let inspectable = {
            #[cfg(any(debug_assertions, feature = "automation"))]
            {
                props.inspectable
            }
            #[cfg(not(any(debug_assertions, feature = "automation")))]
            {
                false
            }
        };
        // SAFETY: the WKWebView responds to `setInspectable:`, which takes a BOOL.
        let _: () = unsafe { msg_send![&web, setInspectable: Bool::new(inspectable)] };
    }

    // SAFETY: WKWebView is an NSView subclass and `web` keeps it alive for this borrow.
    let web_view_ref: &NSView = unsafe { &*(Retained::as_ptr(&web).cast::<NSView>()) };
    web_view_ref.setFrame(container.bounds());
    web_view_ref.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    container.setHidden(!props.visible);
    container.addSubview(web_view_ref);
    let content_controller = content;

    tracing::info!(
        url = %policy::url_for_log(&target_url),
        bundled = is_bundled,
        store_uuid = store_uuid.as_deref().unwrap_or("non-persistent"),
        "sigo.webview mounted long-lived WKWebView"
    );

    {
        let mut st = state.borrow_mut();
        st.live = Some(LiveWebView {
            web: web.clone(),
            config,
            content_controller: content_controller.clone(),
            _delegate: delegate,
            scheme_handler,
        });
    }

    web_surface.mounted(true);
    notify_surface_visibility(&web, props.visible);

    if is_bundled {
        let web_for_load = web;
        // Compile & attach WKContentRuleList BEFORE the very first navigation (ADR-0087 §5).
        // SAFETY: Called on the AppKit main thread with a valid WKUserContentController.
        unsafe {
            compile_and_attach_content_rules(
                content_controller,
                props.service_origin.as_deref(),
                Rc::clone(alive),
                move || {
                    load_url(&web_for_load, &target_url);
                },
            );
        }
    } else {
        load_url(&web, &target_url);
    }
    Ok(())
}

struct SigoWebViewComponent {
    state: Rc<RefCell<SharedWebViewState>>,
    alive: Rc<Cell<bool>>,
}

impl SigoWebViewComponent {
    fn new(mtm: MainThreadMarker, cx: ComponentContext, ports: Registration) -> Self {
        let container = SigoWebHostView::new(mtm, ports);
        container.setWantsLayer(true);
        container.setHidden(true);

        let default_inspectable = {
            #[cfg(any(debug_assertions, feature = "automation"))]
            {
                cfg!(debug_assertions)
                    || std::env::var("SIGO_WEB_INSPECTABLE").is_ok_and(|v| v == "1")
            }
            #[cfg(not(any(debug_assertions, feature = "automation")))]
            {
                false
            }
        };
        let env_service_origin = std::env::var("SIGO_SERVICE_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty());

        let props = WebViewProps {
            service_origin: env_service_origin,
            visible: false,
            header_inset: None,
            dialog: false,
            page_zoom: PageZoomLevel::default(),
            inspectable: default_inspectable,
            signed_out_drafts: None,
        };

        let state = Rc::new(RefCell::new(SharedWebViewState {
            container,
            dialog: None,
            picture: None,
            cx,
            props,
            live: None,
        }));
        let alive = Rc::new(Cell::new(true));

        let replaced = ACTIVE_WEBVIEW.with(|slot| {
            slot.borrow_mut()
                .replace((Rc::clone(&state), Rc::clone(&alive)))
        });
        if replaced.is_some()
            && let Some(web_surface) = state.borrow().container.ivars().web()
        {
            web_surface.unmounted();
        }

        // Keep WebKit cold until a Web surface opens or an account-backed palette query arrives.
        Self { state, alive }
    }

    fn focus_webview(&self) -> bool {
        let st = self.state.borrow();
        let Some(live) = &st.live else {
            return false;
        };
        let Some(window) = st.container.window() else {
            return false;
        };
        // SAFETY: WKWebView inherits from NSView -> NSResponder.
        let responder: &NSResponder =
            unsafe { &*(Retained::as_ptr(&live.web).cast::<NSResponder>()) };
        window.makeFirstResponder(Some(responder))
    }
}

impl Drop for SigoWebViewComponent {
    fn drop(&mut self) {
        self.alive.set(false);
        let was_active = ACTIVE_WEBVIEW.with(|slot| {
            slot.borrow_mut()
                .take_if(|(state, _)| Rc::ptr_eq(state, &self.state))
                .is_some()
        });
        if let Some(live) = self.state.borrow_mut().live.take() {
            live.teardown();
        }
        if was_active && let Some(web_surface) = self.state.borrow().container.ivars().web() {
            web_surface.unmounted();
        }
    }
}

impl NativeComponent for SigoWebViewComponent {
    fn view(&self) -> Retained<NSView> {
        self.state.borrow().container.clone().into_super()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let mut live_surface_visible: Option<(Retained<AnyObject>, bool)> = None;
        let mut became_visible = false;
        let mut place_changed = false;
        let mut live_place_update = None;
        {
            let mut st = self.state.borrow_mut();
            match name {
                "visible" => {
                    let visible = value.and_then(JsonValue::as_bool).unwrap_or(false);
                    became_visible = visible && !st.props.visible;
                    st.props.visible = visible;
                    // Hide instead of unmounting so SPA tabs, scroll, selection, and TipTap drafts survive.
                    st.container.setHidden(!visible);
                    if let Some(live) = &st.live {
                        live_surface_visible = Some((live.web.clone(), visible));
                    }
                }
                "headerInset" => {
                    let inset = value
                        .and_then(JsonValue::as_u64)
                        .and_then(|inset| u32::try_from(inset).ok())
                        .map(|inset| inset.min(200));
                    place_changed = inset != st.props.header_inset;
                    st.props.header_inset = inset;
                }
                "inspectable" => {
                    #[cfg(any(debug_assertions, feature = "automation"))]
                    if let Some(b) = value.and_then(JsonValue::as_bool) {
                        st.props.inspectable = b;
                        if let Some(live) = &st.live {
                            // SAFETY: `respondsToSelector:` takes a selector and returns a BOOL.
                            let responds: Bool = unsafe {
                                msg_send![&live.web, respondsToSelector: sel!(setInspectable:)]
                            };
                            if responds.as_bool() {
                                // SAFETY: macOS 13.3+ WKWebView `setInspectable:` takes a BOOL.
                                let _: () =
                                    unsafe { msg_send![&live.web, setInspectable: Bool::new(b)] };
                            }
                        }
                    }
                    #[cfg(not(any(debug_assertions, feature = "automation")))]
                    let _ = value;
                }
                _ => {}
            }
            if place_changed && let Some(live) = &st.live {
                live_place_update = Some((
                    live.web.clone(),
                    live.content_controller.clone(),
                    st.props.clone(),
                ));
            }
        }
        if let Some((web, visible)) = live_surface_visible {
            notify_surface_visibility(&web, visible);
        }
        if let Some((web, content_controller, props)) = live_place_update {
            update_place(&web, &content_controller, &props);
        }
        if became_visible && let Some(surface) = self.state.borrow().container.ivars().web() {
            surface.focus(true);
        }
    }

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            self.focus_webview();
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.focus_webview()
    }
}

/// Registers the Sigo-owned `sigo.webview` native component with NSH's macOS backend.
pub(crate) fn register(components: &Components, ports: Registration) {
    dialog::register(components, ports.clone());
    components.register(
        NAME,
        Rc::new(move |cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = crate::appkit::require_main_thread();
            Box::new(SigoWebViewComponent::new(mtm, cx, ports.clone()))
        }),
    );
}

/// Reapplies native visibility after the document installs its bridge script.
pub(crate) fn sync_active_visibility() {
    DispatchQueue::main().exec_async(|| {
        ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            if let Some((state, alive)) = guard.as_ref()
                && alive.get()
            {
                let state = state.borrow();
                if let Some(live) = &state.live {
                    notify_surface_visibility(&live.web, state.props.visible);
                }
            }
        });
    });
}

/// Zooms the live view and keeps the space reserved for native window controls unchanged.
pub(crate) fn set_page_zoom(level: PageZoomLevel) {
    DispatchQueue::main().exec_async(move || {
        ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let Some((state, _)) = guard.as_ref() else {
                return;
            };
            let mut state = state.borrow_mut();
            state.props.page_zoom = level;
            if let Some(live) = &state.live {
                apply_page_zoom(&live.web, level);
                update_place(&live.web, &live.content_controller, &state.props);
            }
        });
    });
}

/// Delivers a base64-encoded `sigo.desktop_bridge.v1.NativeToWeb` protobuf frame directly into
/// the active `WKWebView` on the AppKit main queue.
pub(crate) fn deliver_bridge_frame_b64(frame_b64: String) {
    DispatchQueue::main().exec_async(move || {
        let web = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (state, alive) = guard.as_ref()?;
            if !alive.get() {
                return None;
            }
            state.borrow().live.as_ref().map(|l| l.web.clone())
        });
        let Some(web) = web else {
            return;
        };
        let script = format!(
            "window.__sigoDesktopBridgeDeliver && window.__sigoDesktopBridgeDeliver({});",
            js_string_literal(&frame_b64)
        );
        // SAFETY: Main-thread WKWebView.evaluateJavaScript:completionHandler:.
        unsafe {
            let _: () = msg_send![
                &web,
                evaluateJavaScript: &*NSString::from_str(&script),
                completionHandler: std::ptr::null::<AnyObject>()
            ];
        }
    });
}

/// Dynamically updates the active Service origin's CSP header, compiled `WKContentRuleList`,
/// and `window.sigoDesktopBridge.serviceOrigin` on the live bundled `sigo.webview` (supports
/// self-host Service switches without stale rules or app restart, `DP-047`).
pub(crate) fn update_service_origin(service_origin: &str) {
    let trimmed = service_origin.trim().to_owned();
    let next_origin = (!trimmed.is_empty()).then_some(trimmed);
    DispatchQueue::main().exec_async(move || {
        let update_target = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (state, alive) = guard.as_ref()?;
            if !alive.get() {
                return None;
            }
            let mut st = state.borrow_mut();
            if st.props.service_origin == next_origin {
                return None;
            }
            st.props.service_origin.clone_from(&next_origin);
            let live = st.live.as_ref()?;
            if let Some(handler) = live.scheme_handler.as_ref() {
                handler.set_csp(build_csp(next_origin.as_deref()));
            }
            Some((
                live.web.clone(),
                live.content_controller.clone(),
                live.scheme_handler.is_some(),
                Rc::clone(alive),
                st.props.clone(),
            ))
        });
        if let Some((web, content_controller, is_bundled, alive, props)) = update_target {
            let arg = match next_origin.as_deref() {
                Some(origin) => js_string_literal(origin),
                None => String::from("undefined"),
            };
            let js =
                format!("window.__sigoSetServiceOrigin && window.__sigoSetServiceOrigin({arg});");
            // SAFETY: Main-thread WKWebView.evaluateJavaScript:completionHandler:.
            unsafe {
                let _: () = msg_send![
                    &web,
                    evaluateJavaScript: &*NSString::from_str(&js),
                    completionHandler: std::ptr::null::<AnyObject>()
                ];
            }
            if is_bundled {
                let web_for_reload = web;
                // Update document-start bridge script, recompile WKContentRuleList, then reload
                // the bundled document so its CSP `connect-src` immediately allows the new origin.
                // SAFETY: Main-thread WKUserContentController script update.
                unsafe { install_bridge_user_script(&content_controller, &props) };
                // SAFETY: Main-thread WKUserContentController rule-list recompilation.
                unsafe {
                    compile_and_attach_content_rules(
                        content_controller,
                        next_origin.as_deref(),
                        alive,
                        move || {
                            reload_webview(&web_for_reload);
                        },
                    );
                }
            }
        }
    });
}

/// Makes the active `WKWebView` the macOS window's first responder on the main queue.
pub(crate) async fn focus_active_webview(
    is_current: impl FnOnce() -> bool + Send + 'static,
) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let focused = ACTIVE_WEBVIEW.with(|slot| {
            if !is_current() {
                return false;
            }
            let guard = slot.borrow();
            let Some((state, alive)) = guard.as_ref() else {
                return false;
            };
            if !alive.get() {
                return false;
            }
            let st = state.borrow();
            if !st.props.visible {
                return false;
            }
            let Some(live) = &st.live else {
                return false;
            };
            let Some(window) = st.container.window() else {
                return false;
            };
            // SAFETY: WKWebView inherits from NSView -> NSResponder.
            let responder: &NSResponder =
                unsafe { &*(Retained::as_ptr(&live.web).cast::<NSResponder>()) };
            window.makeFirstResponder(Some(responder))
        });
        let _ = tx.send(focused);
    });
    rx.await.unwrap_or(false)
}

#[cfg(feature = "automation")]
pub(crate) fn contains_responder(responder: Retained<NSResponder>) -> bool {
    let Ok(view) = responder.downcast::<NSView>() else {
        return false;
    };
    ACTIVE_WEBVIEW.with(|slot| {
        let guard = slot.borrow();
        let Some((state, _)) = guard.as_ref() else {
            return false;
        };
        let state = state.borrow();
        view.isDescendantOf(state.dialog.as_ref().unwrap_or(&state.container))
    })
}

/// The view of the active Web page. Call it on the main thread.
#[cfg(feature = "automation")]
fn active_page_view() -> Option<Retained<NSView>> {
    let web = ACTIVE_WEBVIEW.with(|slot| {
        let guard = slot.borrow();
        let (state, _) = guard.as_ref()?;
        state.borrow().live.as_ref().map(|live| live.web.clone())
    })?;
    web.downcast::<NSView>().ok()
}

/// Clicks the active Web page at viewport coordinates.
#[cfg(feature = "automation")]
pub(crate) async fn click_page(x: f64, y: f64) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let clicked = active_page_view()
            .and_then(|view| {
                crate::appkit::pane::automation::send_click(
                    &view,
                    nsh_platform_macos::objc2_foundation::NSPoint::new(x, y),
                    NSEventModifierFlags::empty(),
                )
            })
            .is_some();
        let _ = tx.send(clicked);
    });
    rx.await.unwrap_or(false)
}

/// Gives the active Web page text the way an input method does: `composing` text can still change, and
/// other text ends the composition.
#[cfg(feature = "automation")]
pub(crate) async fn input_method_text(text: String, composing: bool) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let view = active_page_view();
        if let Some(view) = &view {
            let end = NSRange::new(text.encode_utf16().count(), 0);
            let text = NSString::from_str(&text);
            let anywhere = NSRange::new(NSNotFound.cast_unsigned(), 0);
            if composing {
                // SAFETY: `WKWebView` is an `NSTextInputClient`, which takes a string and two ranges here.
                let _: () = unsafe { msg_send![&**view, setMarkedText: &*text, selectedRange: end, replacementRange: anywhere] };
            } else {
                // SAFETY: `WKWebView` is an `NSTextInputClient`, which takes a string and a range here.
                let _: () = unsafe { msg_send![&**view, insertText: &*text, replacementRange: anywhere] };
            }
        }
        let _ = tx.send(view.is_some());
    });
    rx.await.unwrap_or(false)
}

/// Lets the active Web page veto a native close while it has edits to protect.
pub(crate) async fn can_close_active_webview(
    tab_id: TabId,
    is_current: impl FnOnce() -> bool + Send + 'static,
) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        if !is_current() {
            let _ = tx.send(false);
            return;
        }
        let web = ACTIVE_WEBVIEW.with(|slot| {
            let contexts = slot.borrow();
            let (state, _) = contexts.as_ref()?;
            state.borrow().live.as_ref().map(|live| live.web.clone())
        });
        let Some(web) = web else {
            let _ = tx.send(true);
            return;
        };
        let tx = RefCell::new(Some(tx));
        let callback = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
            if let Some(tx) = tx.borrow_mut().take() {
                // SAFETY: The script returns a JavaScript boolean, bridged as an NSNumber.
                let allowed = error.is_null() && !result.is_null() && unsafe {
                    let value: Bool = msg_send![result, boolValue];
                    value.as_bool()
                };
                let _ = tx.send(allowed);
            }
        });
        let script = NSString::from_str(&format!(
            "window.dispatchEvent(new CustomEvent('sigo:before-close-web-surface', {{ cancelable: true, detail: {} }})) || window.confirm('Close this page and discard unsaved changes?')",
            js_string_literal(tab_id.as_str()),
        ));
        // SAFETY: The retained Web view is on the AppKit main thread. WebKit copies the callback.
        unsafe {
            let _: () = msg_send![&web, evaluateJavaScript: &*script, completionHandler: &*callback];
        }
    });
    rx.await.unwrap_or(false)
}

/// Destroys the current view, deletes the storage in `wipe`, then builds the view for `build`.
///
/// Runs one main-queue turn later, so the component's initial props arrive before
/// `WKWebViewConfiguration` freezes. Storage can only be deleted once no view uses it.
pub(crate) fn replace(
    build: Option<u64>,
    wipe: Option<(AccountId, String)>,
    web_surface: Arc<dyn WebSession>,
) {
    DispatchQueue::main().exec_async(move || {
        let active = ACTIVE_WEBVIEW.with(|slot| slot.borrow().clone());
        if let Some((state, _)) = active {
            let live = state.borrow_mut().live.take();
            if let Some(live) = live {
                live.teardown();
                web_surface.mounted(false);
            }
        }
        let Some((account_id, store_uuid)) = wipe else {
            build_current(build, web_surface.as_ref());
            return;
        };
        let retries = Arc::clone(&web_surface);
        let on_done = Arc::new(
            move |account: AccountId, uuid: String, removed: bool, _: Option<String>| {
                if removed {
                    web_surface.store_wiped(account, uuid);
                }
                let web_surface = Arc::clone(&web_surface);
                DispatchQueue::main()
                    .exec_async(move || build_current(build, web_surface.as_ref()));
            },
        );
        remove_data_store_with_retry(&retries, account_id, store_uuid, 0, on_done);
    });
}

/// Builds the view for `generation` unless a newer one replaced it meanwhile.
fn build_current(generation: Option<u64>, web_surface: &dyn WebSession) {
    let Some(generation) = generation.filter(|g| web_surface.current(*g)) else {
        return;
    };
    let Some((state, alive)) = ACTIVE_WEBVIEW.with(|slot| slot.borrow().clone()) else {
        web_surface.unmounted();
        return;
    };
    if let Err(reason) = build_live_webview(&state, &alive, generation, web_surface) {
        tracing::error!(?reason, "sigo.webview could not be built");
        web_surface.failed(generation, reason);
    }
}

/// Process id of the live view's WebKit content process, so a test can crash exactly that one.
#[cfg(feature = "automation")]
pub(crate) async fn content_process_id() -> Option<i32> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let pid = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (state, _) = guard.as_ref()?;
            let state = state.borrow();
            let live = state.live.as_ref()?;
            // SAFETY: main thread; `respondsToSelector:` takes a selector and returns a BOOL.
            let supported: Bool = unsafe {
                msg_send![
                    &live.web,
                    respondsToSelector: sel!(_webProcessIdentifier)
                ]
            };
            if !supported.as_bool() {
                return None;
            }
            // SAFETY: main thread; the view responds to this private getter, which returns a
            // `pid_t`. Compiled into test builds only.
            let pid: i32 = unsafe { msg_send![&live.web, _webProcessIdentifier] };
            (pid > 0).then_some(pid)
        });
        let _ = tx.send(pid);
    });
    rx.await.ok().flatten()
}

/// `pageZoom` of the live view, as `WebKit` reports it.
#[cfg(feature = "automation")]
pub(crate) async fn native_page_zoom() -> Option<f64> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let zoom = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let state = guard.as_ref()?.0.borrow();
            let live = state.live.as_ref()?;
            // SAFETY: main thread; `WKWebView.pageZoom` returns a CGFloat.
            Some(unsafe { msg_send![&live.web, pageZoom] })
        });
        let _ = tx.send(zoom);
    });
    rx.await.ok().flatten()
}

/// Evaluates arbitrary JavaScript inside the live `WKWebView` and decodes the JSON-serialized
/// return value (supporting both sync expressions and Promises via `callAsyncJavaScript:`) for
/// the `automation` seam.
#[cfg(feature = "automation")]
pub(crate) enum EvalError {
    Unmounted,
    Failed(String),
}

#[cfg(feature = "automation")]
pub(crate) async fn evaluate_js_json(script: String) -> Result<serde_json::Value, EvalError> {
    let (tx, rx) = oneshot::channel::<Result<serde_json::Value, EvalError>>();

    let async_body = format!(
        "try {{ const __v = await ({script}); return JSON.stringify({{ ok: true, value: __v === undefined ? null : __v }}); }} catch (e) {{ return JSON.stringify({{ ok: false, error: String(e && e.message ? e.message : e) }}); }}"
    );
    let sync_fallback = format!(
        "(() => {{ try {{ const __v = ({script}); return JSON.stringify({{ ok: true, value: __v === undefined ? null : __v }}); }} catch (e) {{ return JSON.stringify({{ ok: false, error: String(e && e.message ? e.message : e) }}); }} }})()"
    );

    DispatchQueue::main().exec_async(move || {
        let web = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (state, alive) = guard.as_ref()?;
            if !alive.get() {
                return None;
            }
            state.borrow().live.as_ref().map(|l| l.web.clone())
        });
        let Some(web) = web else {
            let _ = tx.send(Err(EvalError::Unmounted));
            return;
        };

        let tx_cell = RefCell::new(Some(tx));
        let block = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
            let Some(sender) = tx_cell.borrow_mut().take() else {
                return;
            };
            if !error.is_null() {
                // SAFETY: Non-null NSError passed by WebKit completion handler.
                let desc: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
                let _ = sender.send(Err(EvalError::Failed(format!(
                    "webview.eval failed: {desc}"
                ))));
                return;
            }
            if result.is_null() {
                let _ = sender.send(Ok(serde_json::Value::Null));
                return;
            }
            // SAFETY: Non-null NSObject returned by evaluateJavaScript; description yields JSON string.
            let desc: Retained<NSString> = unsafe { msg_send![result, description] };
            let raw = desc.to_string();
            match serde_json::from_str::<serde_json::Value>(&raw) {
                Ok(parsed) => {
                    if parsed.get("ok").and_then(serde_json::Value::as_bool) == Some(true) {
                        let value = parsed
                            .get("value")
                            .cloned()
                            .unwrap_or(serde_json::Value::Null);
                        let _ = sender.send(Ok(value));
                    } else {
                        let msg = parsed
                            .get("error")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("JavaScript evaluation failed")
                            .to_owned();
                        let _ = sender.send(Err(EvalError::Failed(format!(
                            "webview.eval failed: {msg}"
                        ))));
                    }
                }
                Err(_) => {
                    let _ = sender.send(Ok(serde_json::Value::String(raw)));
                }
            }
        });

        // Main-thread WKWebView.callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:
        // (macOS 11+), falling back to evaluateJavaScript:completionHandler: if unavailable.
        // SAFETY: `respondsToSelector:` is an NSObject method that takes any selector.
        let responds_async: Bool = unsafe {
            msg_send![
                &web,
                respondsToSelector: sel!(callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:)
            ]
        };
        if responds_async.as_bool()
            && let Some(world_cls) = AnyClass::get(c"WKContentWorld")
        {
            // SAFETY: `WKContentWorld` (macOS 11+) has the class method `pageWorld`.
            let page_world: Retained<AnyObject> = unsafe { msg_send![world_cls, pageWorld] };
            // SAFETY: `web` responds to the selector (checked above); the arguments match its
            // signature and `block` is a completion handler taking `(id, NSError *)`.
            unsafe {
                let _: () = msg_send![
                    &web,
                    callAsyncJavaScript: &*NSString::from_str(&async_body),
                    arguments: std::ptr::null::<AnyObject>(),
                    inFrame: std::ptr::null::<AnyObject>(),
                    inContentWorld: &*page_world,
                    completionHandler: &*block
                ];
            }
        } else {
            // SAFETY: `evaluateJavaScript:completionHandler:` exists on every supported WKWebView;
            // `block` is a completion handler taking `(id, NSError *)`.
            unsafe {
                let _: () = msg_send![
                    &web,
                    evaluateJavaScript: &*NSString::from_str(&sync_fallback),
                    completionHandler: &*block
                ];
            }
        }
    });

    rx.await.unwrap_or(Err(EvalError::Unmounted))
}

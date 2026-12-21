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

pub(crate) mod bridge_script;
pub(crate) mod content_rules;
pub(crate) mod data_store;
mod delegate;
pub(crate) mod policy;
mod scheme_handler;

use std::cell::{Cell, RefCell};
use std::ffi::CStr;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_core::{FocusDirection, JsonValue};
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
use nsh_platform_macos::objc2::{MainThreadMarker, MainThreadOnly, msg_send, sel};
use nsh_platform_macos::objc2_app_kit::{NSAutoresizingMaskOptions, NSResponder, NSView};
use nsh_platform_macos::objc2_foundation::{NSRect, NSString, NSURL};
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};
use tokio::sync::oneshot;

use crate::appkit::webview::bridge_script::{BRIDGE_HANDLER_NAME, build_bridge_user_script};
use crate::appkit::webview::content_rules::compile_and_attach_content_rules;
use crate::appkit::webview::data_store::{
    configure_website_data_store, remove_data_store_with_retry,
};
use crate::appkit::webview::delegate::SigoWebDelegate;
use crate::appkit::webview::policy::{
    BUNDLED_SCHEME, WebOriginMode, account_store_uuid, build_csp, initial_url, js_string_literal,
    resolve_bundled_web_dist,
};
use crate::appkit::webview::scheme_handler::SigoSchemeHandler;
#[cfg(feature = "automation")]
use crate::state::ShellError;

/// Registered NSH native component tag name consumed by `nativeComponent("sigo.webview", ...)`.
pub const NAME: &str = "sigo.webview";

static WEBKIT_LOADED: OnceLock<bool> = OnceLock::new();

fn ensure_webkit_loaded() -> bool {
    *WEBKIT_LOADED.get_or_init(|| {
        const PATH: &CStr = c"/System/Library/Frameworks/WebKit.framework/WebKit";
        // SAFETY: Loading the macOS system WebKit.framework on the main thread; the handle
        // remains open for process lifetime.
        let handle = unsafe { libc::dlopen(PATH.as_ptr(), libc::RTLD_LAZY) };
        if handle.is_null() {
            tracing::error!("sigo.webview: failed to dlopen WebKit.framework");
            false
        } else {
            true
        }
    })
}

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
    bridge_js.push_str(&header_inset_script(props.header_inset));
    // SAFETY: Caller guarantees main thread and valid `WKUserContentController`.
    unsafe {
        let _: () = msg_send![content_controller, removeAllUserScripts];
        if let Some(script_cls) = AnyClass::get(c"WKUserScript") {
            let alloc: Allocated<AnyObject> = msg_send![script_cls, alloc];
            // WKUserScriptInjectionTimeAtDocumentStart = 0, forMainFrameOnly = YES.
            let script: Retained<AnyObject> = msg_send![
                alloc,
                initWithSource: &*NSString::from_str(&bridge_js),
                injectionTime: 0isize,
                forMainFrameOnly: Bool::YES
            ];
            let _: () = msg_send![content_controller, addUserScript: &*script];
        }
    }
}

fn header_inset_script(inset: u64) -> String {
    format!(
        ";(() => {{
            const apply = () => document.documentElement.style.setProperty('--sigo-native-header-inset', '{inset}px');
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
    dev_origin: Option<String>,
    bundle_root: Option<PathBuf>,
    service_origin: Option<String>,
    account_id: Option<String>,
    visible: bool,
    header_inset: u64,
    inspectable: bool,
}

impl WebViewProps {
    fn origin_mode(&self) -> Option<WebOriginMode> {
        #[cfg(any(debug_assertions, feature = "automation"))]
        if let Some(dev) = self.dev_origin.as_deref().filter(|s| !s.trim().is_empty()) {
            return Some(WebOriginMode::DevOrigin(dev.trim().to_owned()));
        }
        if let Some(root) = self.bundle_root.clone() {
            return Some(WebOriginMode::BundledScheme { root });
        }
        None
    }
}

struct LiveWebView {
    web: Retained<AnyObject>,
    config: Retained<AnyObject>,
    content_controller: Retained<AnyObject>,
    /// Retained while `WKWebView` holds weak/unowned delegate references.
    _delegate: Retained<SigoWebDelegate>,
    scheme_handler: Option<Retained<SigoSchemeHandler>>,
    store_uuid: Option<String>,
}

impl LiveWebView {
    fn teardown(&self) {
        if let Some(handler) = &self.scheme_handler {
            handler.cancel_all();
        }
        // SAFETY: Breaks WKWebView -> WKUserContentController -> delegate retain cycles on main thread.
        unsafe {
            let _: () = msg_send![&self.web, stopLoading];
            let _: () = msg_send![&self.web, setNavigationDelegate: std::ptr::null::<AnyObject>()];
            let _: () = msg_send![&self.web, setUIDelegate: std::ptr::null::<AnyObject>()];
            let content: Retained<AnyObject> = msg_send![&self.config, userContentController];
            let _: () = msg_send![
                &content,
                removeScriptMessageHandlerForName: &*NSString::from_str(BRIDGE_HANDLER_NAME)
            ];
            let _: () = msg_send![&content, removeAllUserScripts];
            let _: () = msg_send![&content, removeAllContentRuleLists];
            let view_ref: &NSView = &*(Retained::as_ptr(&self.web).cast::<NSView>());
            view_ref.removeFromSuperview();
        }
    }
}

struct SharedWebViewState {
    container: Retained<NSView>,
    cx: ComponentContext,
    props: WebViewProps,
    live: Option<LiveWebView>,
    /// Set by the first explicit Web surface open, Explainer Peek, or restored visible surface.
    /// `WKWebView` is never created before demand (ADR-0093 Web surfaces).
    demanded: bool,
    build_scheduled: bool,
    destroyed: bool,
}

type ActiveWebViewEntry = (Rc<RefCell<SharedWebViewState>>, Rc<Cell<bool>>);

thread_local! {
    /// Main-thread handle to the active window's long-lived `sigo.webview` instance.
    static ACTIVE_WEBVIEW: RefCell<Option<ActiveWebViewEntry>> =
        const { RefCell::new(None) };
}

fn load_url(web: &AnyObject, url: &str) {
    let Some(ns_url) = NSURL::URLWithString(&NSString::from_str(url)) else {
        tracing::warn!(url = %url, "sigo.webview ignored invalid URL");
        return;
    };
    let Some(req_cls) = AnyClass::get(c"NSURLRequest") else {
        return;
    };
    // SAFETY: Standard WKWebView.loadRequest: on the main thread.
    unsafe {
        let req: Retained<AnyObject> = msg_send![req_cls, requestWithURL: &*ns_url];
        let _: Option<Retained<AnyObject>> = msg_send![web, loadRequest: &*req];
    }
}

fn build_live_webview(state: &Rc<RefCell<SharedWebViewState>>, alive: &Rc<Cell<bool>>) {
    let Some(mtm) = MainThreadMarker::new() else {
        tracing::error!("sigo.webview build_live_webview called off the main thread");
        return;
    };
    if !ensure_webkit_loaded() {
        return;
    }

    let (props, container, cx) = {
        let mut st = state.borrow_mut();
        st.build_scheduled = false;
        if st.live.is_some() || st.destroyed || !st.demanded {
            return;
        }
        (st.props.clone(), st.container.clone(), st.cx.clone())
    };

    let Some(origin_mode) = props.origin_mode() else {
        return;
    };
    let Some(target_url) = initial_url("/", &origin_mode) else {
        tracing::warn!("sigo.webview could not derive initial URL from origin mode");
        return;
    };

    let Some(config_cls) = AnyClass::get(c"WKWebViewConfiguration") else {
        return;
    };
    let Some(web_cls) = AnyClass::get(c"WKWebView") else {
        return;
    };

    let is_bundled = matches!(origin_mode, WebOriginMode::BundledScheme { .. });
    let scheme_handler = match &origin_mode {
        WebOriginMode::BundledScheme { root } => {
            let csp = build_csp(props.service_origin.as_deref());
            Some(SigoSchemeHandler::new(mtm, root.clone(), csp))
        }
        WebOriginMode::DevOrigin(_) => None,
    };

    let delegate = SigoWebDelegate::new(mtm, cx, origin_mode);
    let account_id = props.account_id.clone().unwrap_or_default();

    // SAFETY: All WebKit configuration and WKWebView initialization happens on the AppKit main thread.
    let (config, web, content_controller, store_uuid) = unsafe {
        let config: Retained<AnyObject> = msg_send![config_cls, new];
        let store_uuid = configure_website_data_store(&config, props.account_id.as_deref());

        let preferences: Retained<AnyObject> = msg_send![&config, preferences];
        let _: () = msg_send![&preferences, setElementFullscreenEnabled: Bool::YES];
        let page_prefs: Retained<AnyObject> = msg_send![&config, defaultWebpagePreferences];
        let _: () = msg_send![&page_prefs, setAllowsContentJavaScript: Bool::YES];

        // Register custom `sigo-app` WKURLSchemeHandler BEFORE creating WKWebView.
        if let Some(handler) = &scheme_handler {
            let scheme_ns = NSString::from_str(BUNDLED_SCHEME);
            let handled: Bool = msg_send![web_cls, handlesURLScheme: &*scheme_ns];
            if !handled.as_bool() {
                let _: () = msg_send![
                    &config,
                    setURLSchemeHandler: &**handler,
                    forURLScheme: &*scheme_ns
                ];
            }
        }

        let content: Retained<AnyObject> = msg_send![&config, userContentController];
        let _: () = msg_send![
            &content,
            addScriptMessageHandler: &*delegate,
            name: &*NSString::from_str(BRIDGE_HANDLER_NAME)
        ];

        install_bridge_user_script(&content, &props);

        let alloc: Allocated<AnyObject> = msg_send![web_cls, alloc];
        let web: Retained<AnyObject> = msg_send![
            alloc,
            initWithFrame: container.bounds(),
            configuration: &*config
        ];
        let _: () = msg_send![&web, setNavigationDelegate: &*delegate];
        let _: () = msg_send![&web, setUIDelegate: &*delegate];

        let responds_inspect: Bool = msg_send![&web, respondsToSelector: sel!(setInspectable:)];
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
            let _: () = msg_send![&web, setInspectable: Bool::new(inspectable)];
        }

        let web_view_ref: &NSView = &*(Retained::as_ptr(&web).cast::<NSView>());
        web_view_ref.setFrame(container.bounds());
        web_view_ref.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        container.setHidden(!props.visible);
        container.addSubview(web_view_ref);

        (config, web, content, store_uuid)
    };

    tracing::info!(
        url = %target_url,
        bundled = is_bundled,
        account_id = %account_id,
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
            store_uuid,
        });
    }

    if let Ok((_, web_surface)) = crate::web_surface_handles() {
        web_surface.set_native_mounted(true);
    }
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
}

fn schedule_build_shared(state: &Rc<RefCell<SharedWebViewState>>, alive: &Rc<Cell<bool>>) {
    if !alive.get() {
        return;
    }
    {
        let mut st = state.borrow_mut();
        if !st.demanded || st.live.is_some() || st.build_scheduled || st.destroyed {
            return;
        }
        if st.props.origin_mode().is_none() {
            return;
        }
        st.build_scheduled = true;
    }
    // Defer one main-queue turn so initial mount props arrive before WKWebViewConfiguration freezes.
    DispatchQueue::main().exec_async(|| {
        let entry = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (st, alive) = guard.as_ref()?;
            if !alive.get() {
                return None;
            }
            Some((Rc::clone(st), Rc::clone(alive)))
        });
        if let Some((state_ref, alive_ref)) = entry {
            build_live_webview(&state_ref, &alive_ref);
        }
    });
}

struct SigoWebViewComponent {
    state: Rc<RefCell<SharedWebViewState>>,
    alive: Rc<Cell<bool>>,
}

impl SigoWebViewComponent {
    fn new(mtm: MainThreadMarker, cx: ComponentContext) -> Self {
        let container = NSView::initWithFrame(NSView::alloc(mtm), NSRect::ZERO);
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
        let env_dev_origin = {
            #[cfg(any(debug_assertions, feature = "automation"))]
            {
                std::env::var("SIGO_WEB_DEV_ORIGIN")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            }
            #[cfg(not(any(debug_assertions, feature = "automation")))]
            {
                None
            }
        };
        let env_service_origin = std::env::var("SIGO_SERVICE_ORIGIN")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let bundle_root = resolve_bundled_web_dist();

        let props = WebViewProps {
            dev_origin: env_dev_origin,
            bundle_root,
            service_origin: env_service_origin,
            account_id: None,
            visible: false,
            header_inset: 0,
            inspectable: default_inspectable,
        };

        let state = Rc::new(RefCell::new(SharedWebViewState {
            container,
            cx,
            props,
            live: None,
            demanded: false,
            build_scheduled: false,
            destroyed: false,
        }));
        let alive = Rc::new(Cell::new(true));

        ACTIVE_WEBVIEW.with(|slot| {
            *slot.borrow_mut() = Some((Rc::clone(&state), Rc::clone(&alive)));
        });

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
        ACTIVE_WEBVIEW.with(|slot| {
            let mut guard = slot.borrow_mut();
            let same = guard
                .as_ref()
                .is_some_and(|(st, _)| Rc::ptr_eq(st, &self.state));
            if same {
                *guard = None;
            }
        });
        let mut st = self.state.borrow_mut();
        st.destroyed = true;
        let was_demanded = st.demanded;
        if let Some(live) = st.live.take() {
            live.teardown();
        }
        drop(st);
        if was_demanded && let Ok((_, web_surface)) = crate::web_surface_handles() {
            web_surface.set_native_mounted(false);
        }
    }
}

impl NativeComponent for SigoWebViewComponent {
    fn view(&self) -> Retained<NSView> {
        self.state.borrow().container.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let mut should_schedule = false;
        let mut live_surface_visible: Option<(Retained<AnyObject>, bool)> = None;
        let mut became_visible = false;
        let mut live_service_origin_update: Option<(
            Retained<AnyObject>,
            Retained<AnyObject>,
            WebViewProps,
        )> = None;
        let mut live_header_update = None;
        {
            let mut st = self.state.borrow_mut();
            match name {
                "devOrigin" => {
                    #[cfg(any(debug_assertions, feature = "automation"))]
                    {
                        let next = value
                            .and_then(JsonValue::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.trim().to_owned());
                        if next.is_some() {
                            st.props.dev_origin = next;
                            if st.demanded {
                                should_schedule = true;
                            }
                        }
                    }
                    #[cfg(not(any(debug_assertions, feature = "automation")))]
                    let _ = value;
                }
                "bundleRoot" => {
                    #[cfg(any(debug_assertions, feature = "automation"))]
                    {
                        let next = value
                            .and_then(JsonValue::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .map(PathBuf::from);
                        if next.is_some() {
                            st.props.bundle_root = next;
                            if st.demanded {
                                should_schedule = true;
                            }
                        }
                    }
                    #[cfg(not(any(debug_assertions, feature = "automation")))]
                    let _ = value;
                }
                "serviceOrigin" => {
                    let next = value
                        .and_then(JsonValue::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_owned());
                    if next.is_some() && st.props.service_origin != next {
                        st.props.service_origin.clone_from(&next);
                        if let Some(live) = &st.live
                            && let Some(handler) = &live.scheme_handler
                        {
                            handler.set_csp(build_csp(next.as_deref()));
                            live_service_origin_update = Some((
                                live.web.clone(),
                                live.content_controller.clone(),
                                st.props.clone(),
                            ));
                        }
                    }
                }
                "accountId" => {
                    let next = value
                        .and_then(JsonValue::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_owned());
                    st.props.account_id = next;
                }
                "visible" => {
                    let visible = value.and_then(JsonValue::as_bool).unwrap_or(false);
                    became_visible = visible && !st.props.visible;
                    st.props.visible = visible;
                    // Hide instead of unmounting so SPA tabs, scroll, selection, and TipTap drafts survive.
                    st.container.setHidden(!visible);
                    if visible {
                        st.demanded = true;
                        should_schedule = true;
                    }
                    if let Some(live) = &st.live {
                        live_surface_visible = Some((live.web.clone(), visible));
                    }
                }
                "headerInset" => {
                    let inset = value.and_then(JsonValue::as_u64).unwrap_or(0).min(200);
                    if inset != st.props.header_inset {
                        st.props.header_inset = inset;
                        if let Some(live) = &st.live {
                            live_header_update = Some((
                                live.web.clone(),
                                live.content_controller.clone(),
                                st.props.clone(),
                            ));
                        }
                    }
                }
                "inspectable" => {
                    #[cfg(any(debug_assertions, feature = "automation"))]
                    if let Some(b) = value.and_then(JsonValue::as_bool) {
                        st.props.inspectable = b;
                        if let Some(live) = &st.live {
                            // SAFETY: macOS 13.3+ WKWebView.setInspectable:.
                            unsafe {
                                let responds: Bool = msg_send![
                                    &live.web,
                                    respondsToSelector: sel!(setInspectable:)
                                ];
                                if responds.as_bool() {
                                    let _: () = msg_send![&live.web, setInspectable: Bool::new(b)];
                                }
                            }
                        }
                    }
                    #[cfg(not(any(debug_assertions, feature = "automation")))]
                    let _ = value;
                }
                _ => {}
            }
        }
        if let Some((web, visible)) = live_surface_visible {
            notify_surface_visibility(&web, visible);
        }
        if let Some((web, content_controller, props)) = live_service_origin_update {
            // SAFETY: Main-thread WKUserContentController script + rule-list replacement and reload.
            unsafe {
                install_bridge_user_script(&content_controller, &props);
                compile_and_attach_content_rules(
                    content_controller,
                    props.service_origin.as_deref(),
                    Rc::clone(&self.alive),
                    move || {
                        reload_webview(&web);
                    },
                );
            }
        }
        if let Some((web, content_controller, props)) = live_header_update {
            // SAFETY: AppKit's NSH prop callback is on the main thread, with retained WK objects.
            unsafe {
                install_bridge_user_script(&content_controller, &props);
                let _: () = msg_send![
                    &web,
                    evaluateJavaScript: &*NSString::from_str(&header_inset_script(props.header_inset)),
                    completionHandler: std::ptr::null::<AnyObject>()
                ];
            }
        }
        if should_schedule {
            schedule_build_shared(&self.state, &self.alive);
        }
        if became_visible && let Ok((spawner, surface)) = crate::web_surface_handles() {
            spawner.spawn_tracked(async move { surface.focus_reported_page().await });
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
pub fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = crate::appkit::require_main_thread();
            Box::new(SigoWebViewComponent::new(mtm, cx))
        }),
    );
}

/// Starts WebKit on demand for account-backed palette results without showing a Web page.
pub(crate) fn prepare_for_palette_search() {
    DispatchQueue::main().exec_async(|| {
        let entry = ACTIVE_WEBVIEW.with(|slot| slot.borrow().clone());
        if let Some((state, alive)) = entry {
            state.borrow_mut().demanded = true;
            schedule_build_shared(&state, &alive);
        }
    });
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
pub(crate) fn update_service_origin(service_origin: String) {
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
                // SAFETY: Main-thread WKUserContentController update + rule-list recompilation.
                unsafe {
                    install_bridge_user_script(&content_controller, &props);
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
        view.isDescendantOf(&state.borrow().container)
    })
}

/// Lets the active Web page veto a native close while it has edits to protect.
pub(crate) async fn can_close_active_webview(
    tab_id: String,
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
            js_string_literal(&tab_id),
        ));
        // SAFETY: The retained Web view is on the AppKit main thread. WebKit copies the callback.
        unsafe {
            let _: () = msg_send![&web, evaluateJavaScript: &*script, completionHandler: &*callback];
        }
    });
    rx.await.unwrap_or(false)
}

/// Tears down the active `WKWebView`, optionally removes the previous account's persistent
/// `WKWebsiteDataStore` with retry (on sign-out), and recreates a clean `WKWebView` bound to
/// `next_account_id` (empty -> non-persistent store).
pub(crate) fn recreate_for_account(
    next_account_id: String,
    service_origin: String,
    wipe_account_id: Option<String>,
    spawner: crate::runtime::RuntimeSpawner,
    on_store_wiped: Arc<dyn Fn(String, String, bool, Option<String>) + Send + Sync>,
) {
    DispatchQueue::main().exec_async(move || {
        let entry = ACTIVE_WEBVIEW.with(|slot| {
            let guard = slot.borrow();
            let (state, alive) = guard.as_ref()?;
            if !alive.get() {
                return None;
            }
            Some((Rc::clone(state), Rc::clone(alive)))
        });
        let Some((state, alive)) = entry else {
            if let Some(wipe_acct) = wipe_account_id.filter(|s| !s.is_empty() && s != "ephemeral") {
                let uuid = account_store_uuid(&wipe_acct);
                remove_data_store_with_retry(spawner, wipe_acct, uuid, 0, on_store_wiped);
            }
            return;
        };

        let wipe_target = {
            let mut st = state.borrow_mut();
            let prev = st.live.take();
            let prev_target = if let Some(live) = prev {
                live.teardown();
                let target = wipe_account_id.as_ref().map(|acct| {
                    let uuid = if !acct.is_empty() && acct != "ephemeral" {
                        Some(account_store_uuid(acct))
                    } else {
                        live.store_uuid.clone()
                    };
                    (acct.clone(), uuid)
                });
                drop(live);
                target
            } else {
                wipe_account_id
                    .as_ref()
                    .filter(|s| !s.is_empty() && s.as_str() != "ephemeral")
                    .map(|acct| (acct.clone(), Some(account_store_uuid(acct))))
            };
            st.props.account_id = (!next_account_id.trim().is_empty()).then_some(next_account_id);
            if !service_origin.trim().is_empty() {
                st.props.service_origin = Some(service_origin);
            }
            prev_target
        };

        if let Some((acct, Some(uuid))) = wipe_target {
            let on_done = Arc::new(
                move |a: String, u: String, removed: bool, err: Option<String>| {
                    on_store_wiped(a, u, removed, err);
                    // Recreate clean WKWebView on the main queue after the old data store has been removed.
                    DispatchQueue::main().exec_async(|| {
                        let entry = ACTIVE_WEBVIEW.with(|slot| {
                            let guard = slot.borrow();
                            let (st, al) = guard.as_ref()?;
                            if !al.get() {
                                return None;
                            }
                            Some((Rc::clone(st), Rc::clone(al)))
                        });
                        if let Some((st, al)) = entry
                            && st.borrow().demanded
                        {
                            build_live_webview(&st, &al);
                        }
                    });
                },
            );
            remove_data_store_with_retry(spawner, acct, uuid, 0, on_done);
        } else if alive.get() {
            let demanded = state.borrow().demanded;
            if demanded {
                build_live_webview(&state, &alive);
            }
        }
    });
}

/// Evaluates arbitrary JavaScript inside the live `WKWebView` and decodes the JSON-serialized
/// return value (supporting both sync expressions and Promises via `callAsyncJavaScript:`) for
/// the `automation` seam.
#[cfg(feature = "automation")]
pub(crate) async fn evaluate_js_json(script: String) -> Result<serde_json::Value, ShellError> {
    let (tx, rx) = oneshot::channel::<Result<serde_json::Value, ShellError>>();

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
            let _ = tx.send(Err(ShellError::WebViewNotMounted));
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
                let _ = sender.send(Err(ShellError::InvalidIntent(format!(
                    "webview.eval failed: {}",
                    desc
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
                        let _ = sender.send(Err(ShellError::InvalidIntent(format!(
                            "webview.eval failed: {msg}"
                        ))));
                    }
                }
                Err(_) => {
                    let _ = sender.send(Ok(serde_json::Value::String(raw)));
                }
            }
        });

        // SAFETY: Main-thread WKWebView.callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:
        // (macOS 11+), falling back to evaluateJavaScript:completionHandler: if unavailable.
        unsafe {
            let responds_async: Bool = msg_send![
                &web,
                respondsToSelector: sel!(callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:)
            ];
            if responds_async.as_bool()
                && let Some(world_cls) = AnyClass::get(c"WKContentWorld")
            {
                let page_world: Retained<AnyObject> = msg_send![world_cls, pageWorld];
                let _: () = msg_send![
                    &web,
                    callAsyncJavaScript: &*NSString::from_str(&async_body),
                    arguments: std::ptr::null::<AnyObject>(),
                    inFrame: std::ptr::null::<AnyObject>(),
                    inContentWorld: &*page_world,
                    completionHandler: &*block
                ];
            } else {
                let _: () = msg_send![
                    &web,
                    evaluateJavaScript: &*NSString::from_str(&sync_fallback),
                    completionHandler: &*block
                ];
            }
        }
    });

    rx.await.unwrap_or(Err(ShellError::WebViewNotMounted))
}

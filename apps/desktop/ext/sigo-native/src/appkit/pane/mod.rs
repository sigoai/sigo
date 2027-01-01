//! Sigo-owned `sigo.pane` NSH native component for macOS (ADR-0087 section 4).
//!
//! Submodule layout partitioned for Stage 6 parallel tickets:
//! - `mod.rs`: NSH `NativeComponent` registration, props (`paneId`, `mountKey`, `visible`), focus command, and `Drop` join.
//! - `layer.rs`: `SigoPaneSurfaceView` (`CAMetalLayer` host + window visibility/occlusion tracking; `SIGO-1053` adds `resize_tx.rs`).
//! - `render_thread.rs`: per-visible-pane render thread (`USER_INTERACTIVE` / `DEFAULT` QoS, Gate 8 hybrid present, 0 hidden renders).
//! - `submitter.rs`: process-wide Metal device, shared `DeviceGlyphPool`, and single `wgpu::Queue` submitter thread.
//! - `input.rs`: child `NSView` owning first-responder keyboard input (`SIGO-1052` extends with `ime.rs`, `SIGO-1068` adds pointer/clipboard/drag/AX).

pub(crate) mod accessibility;
#[cfg(feature = "automation")]
pub(crate) mod automation;
pub(crate) mod clipboard;
pub(crate) mod drag_drop;
pub(crate) mod ime;
mod input;
pub(crate) mod interactions;
mod keys;
mod layer;
pub(crate) mod pointer;
mod render_thread;
pub(crate) mod resize_tx;
pub(crate) mod secure_input;
mod submitter;
pub(crate) mod viewport;
mod vsync;

use sigo_types::id::PaneId;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::Arc;

use dispatch2::DispatchQueue;
use nsh_core::{FocusDirection, JsonValue};
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{NSAutoresizingMaskOptions, NSView, NSWindow};
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};
use sigo_terminal_client::{DefaultColors, TerminalPane};
use tokio::sync::oneshot;

use crate::appkit::pane::ime::SigoPaneImeView;
use crate::appkit::pane::input::SigoPaneInputView;
pub(crate) use crate::appkit::pane::keys::keystroke;
use crate::appkit::pane::layer::SigoPaneSurfaceView;
use crate::appkit::pane::render_thread::{
    GridPadding, LayerHandle, PaneRenderHandle, PaneRenderShared, parse_default_colors,
};
pub(crate) use crate::appkit::pane::submitter::{GpuContext, set_current_thread_qos};
use crate::appkit::ports::Registration;
use crate::numeric::{narrow_f32, saturating_u16};

/// Registered NSH native component tag name consumed by `nativeComponent("sigo.pane", ...)`.
pub(crate) const NAME: &str = "sigo.pane";

thread_local! {
    /// Main-thread registry of active pane IME/input responders for bidirectional focus handoff
    /// between `sigo.webview` and `sigo.pane` (`makeFirstResponder`).
    static LIVE_PANE_RESPONDERS: RefCell<BTreeMap<PaneId, Retained<SigoPaneImeView>>> =
        const { RefCell::new(BTreeMap::new()) };
    /// One outstanding handoff, for a view still mounting or a composition in progress.
    static PENDING_FOCUS: RefCell<Option<FocusRequest>> = const { RefCell::new(None) };
    /// Hidden capture responder that receives keys/IME/paste while Scratch is `opening`
    /// (`SIGO-1189` input isolation).
    static SCRATCH_CAPTURE_VIEW: RefCell<Option<Retained<SigoPaneImeView>>> =
        const { RefCell::new(None) };
}

/// Moves AppKit first responder to the Scratch capture responder on the main thread right now so
/// keys, paste, and IME commits aimed at a not-yet-ready Scratch never reach the previously
/// focused pane or Web editor, even before the async Host summon settles (`SIGO-1189`).
pub(crate) fn focus_scratch_capture_if_current(generation: u64) -> bool {
    dispatch2::run_on_main(|mtm| {
        let Some(view) = SCRATCH_CAPTURE_VIEW.with(|slot| slot.borrow().clone()) else {
            return false;
        };
        if !view
            .ports()
            .scratch()
            .is_some_and(|port| port.capture_current(generation))
        {
            return false;
        }
        let app = nsh_platform_macos::objc2_app_kit::NSApplication::sharedApplication(mtm);
        let Some(window) = app.keyWindow().or_else(|| app.mainWindow()) else {
            return false;
        };
        if view.window().as_ref() != Some(&window) {
            let Some(content) = window.contentView() else {
                return false;
            };
            view.removeFromSuperview();
            content.addSubview(&view);
        }
        PENDING_FOCUS.with(|pending| pending.borrow_mut().take());
        view.begin_capture(generation);
        window.makeFirstResponder(Some(&view))
    })
}

fn invalidate_ime_coordinates(id: &PaneId) {
    let view = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(id).cloned());
    if let Some(view) = view {
        view.invalidate_coordinates();
    }
}

fn holds_split_composition(pane_id: &PaneId) -> bool {
    LIVE_PANE_RESPONDERS.with(|cell| {
        cell.borrow()
            .values()
            .any(|view| view.holds_composition_for(pane_id))
    })
}

fn resume_split_responder(pane_id: &PaneId) {
    request_focus(FocusRequest::Layout(pane_id.clone()));
}

pub(crate) enum FocusRequest {
    Layout(PaneId),
    Explicit(PaneId),
    Guarded {
        pane: PaneId,
        surface: sigo_web_surface_client::WebSurface,
        generation: u64,
    },
}

pub(crate) fn queue_focus(request: FocusRequest) {
    DispatchQueue::main().exec_async(move || {
        request_focus(request);
    });
}

pub(crate) async fn focus_guarded_pane(
    pane: PaneId,
    surface: sigo_web_surface_client::WebSurface,
    generation: u64,
) -> bool {
    let request = FocusRequest::Guarded {
        pane,
        surface,
        generation,
    };
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let _ = tx.send(request_focus(request));
    });
    rx.await.unwrap_or(false)
}

fn request_focus(request: FocusRequest) -> bool {
    let id = match &request {
        FocusRequest::Layout(id) | FocusRequest::Explicit(id) => id,
        FocusRequest::Guarded {
            pane,
            surface,
            generation,
        } => {
            if !surface.is_focus_generation_current(*generation) {
                return false;
            }
            pane
        }
    };
    let view = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(id).cloned());
    if let Some(view) = view {
        if (matches!(request, FocusRequest::Layout(_))
            || matches!(request, FocusRequest::Guarded { .. })
                && sigo_scratch_client::is_scratch_pane_id(id))
            && !view.wants_focus(id)
        {
            return false;
        }
        if let Some(window) = view.window()
            && view.is_visible()
        {
            let capture = window
                .firstResponder()
                .and_then(|first| first.downcast::<SigoPaneImeView>().ok())
                .filter(|first| first.capture_generation().is_some() && first.is_composing());
            let capturing = capture.is_some();
            if let Some(capture) = capture
                && sigo_scratch_client::is_scratch_pane_id(id)
            {
                capture.anchor_capture(&view);
            }
            if !capturing && !holds_split_composition(id) {
                PENDING_FOCUS.with(|pending| pending.borrow_mut().take());
                return window.makeFirstResponder(Some(&view));
            }
        }
    }
    PENDING_FOCUS.with(|pending| *pending.borrow_mut() = Some(request));
    false
}

fn resume_pending_focus() {
    let target = PENDING_FOCUS.with(|pending| pending.borrow_mut().take());
    if let Some(request) = target {
        request_focus(request);
    }
}

/// Whether a terminal, or Scratch while it opens, is `window`'s first responder.
pub(crate) fn terminal_has_keyboard(window: &NSWindow) -> bool {
    window
        .firstResponder()
        .is_some_and(|first| first.downcast::<SigoPaneImeView>().is_ok())
}

pub(crate) async fn has_focused_terminal() -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let focused = LIVE_PANE_RESPONDERS.with(|cell| {
            cell.borrow()
                .values()
                .any(|view| !view.isHiddenOrHasHiddenAncestor() && view.is_first_responder())
        });
        let _ = tx.send(focused);
    });
    rx.await.unwrap_or(false)
}

/// The view of a mounted pane that takes the pointer.
fn live_input_view(pane_id: &PaneId) -> Option<Retained<SigoPaneInputView>> {
    let ime = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(pane_id).cloned())?;
    // SAFETY: `superview` is read on the main thread and returns a retained view.
    let container = unsafe { ime.superview() }?;
    container
        .subviews()
        .iter()
        .find_map(|child| child.downcast::<SigoPaneInputView>().ok())
}

struct PaneComponent {
    surface_view: Retained<SigoPaneSurfaceView>,
    input_view: Retained<SigoPaneInputView>,
    ime_view: Retained<SigoPaneImeView>,
    shared: Arc<PaneRenderShared>,
    pane_id: Option<PaneId>,
    /// The mount this view draws and types into. One `pane_id` gets a new mount when its terminal
    /// is replaced (rerun, core restart).
    attached: Option<Arc<TerminalPane>>,
    default_colors: Option<DefaultColors>,
    render_handle: Option<PaneRenderHandle>,
}

impl PaneComponent {
    fn new(mtm: MainThreadMarker, ports: Registration) -> Self {
        let shared = Arc::new(PaneRenderShared::with_ports(ports));
        let surface_view = SigoPaneSurfaceView::new(mtm, Arc::clone(&shared));
        let input_view = SigoPaneInputView::new(mtm, Arc::clone(&shared));
        let ime_view = SigoPaneImeView::new(mtm, Arc::clone(&shared));
        let resize_mask = NSAutoresizingMaskOptions::ViewWidthSizable
            | NSAutoresizingMaskOptions::ViewHeightSizable;
        input_view.setFrame(surface_view.bounds());
        input_view.setAutoresizingMask(resize_mask);
        ime_view.setFrame(surface_view.bounds());
        ime_view.setAutoresizingMask(resize_mask);
        surface_view.addSubview(&input_view);
        surface_view.addSubview(&ime_view);
        Self {
            surface_view,
            input_view,
            ime_view,
            shared,
            pane_id: None,
            attached: None,
            default_colors: None,
            render_handle: None,
        }
    }

    /// Takes this view out of the registries, unless a newer view of the pane replaced it there.
    fn unregister_views(&self) {
        let Some(pane_id) = self.pane_id.as_ref() else {
            return;
        };
        resize_tx::unregister_surface(pane_id, &self.surface_view);
        LIVE_PANE_RESPONDERS.with(|cell| {
            resize_tx::remove_own(&mut cell.borrow_mut(), pane_id, &self.ime_view);
        });
    }

    fn attach_pane(&mut self, pane_id: &PaneId) {
        let attachment = self
            .shared
            .ports
            .pane()
            .and_then(|port| port.attach(pane_id));
        let mounted = attachment.as_ref().map(|attachment| &attachment.pane);
        if self.pane_id.as_ref() == Some(pane_id)
            && self.render_handle.is_some()
            && match (&self.attached, mounted) {
                (Some(attached), Some(mounted)) => Arc::ptr_eq(attached, mounted),
                // Between two mounts the last frame stays.
                _ => true,
            }
        {
            return;
        }
        // Drop and join any previous render thread before attaching the new pane.
        self.unregister_views();
        self.render_handle = None;
        self.input_view.set_pane(None);
        self.ime_view.set_pane(None);
        self.attached = None;
        self.pane_id = Some(pane_id.to_owned());
        let Some(super::ports::Attachment {
            pane,
            metrics,
            runtime,
        }) = attachment
        else {
            tracing::debug!(%pane_id, "sigo.pane mounted before terminal pane registered");
            return;
        };
        if let Some(colors) = self.default_colors {
            pane.set_default_colors(colors);
        }
        metrics.record_mount();
        self.input_view.set_pane(Some(Arc::clone(&pane)));
        self.ime_view.set_pane(Some(Arc::clone(&pane)));
        resize_tx::register_surface(pane_id, self.surface_view.clone());
        LIVE_PANE_RESPONDERS.with(|cell| {
            cell.borrow_mut()
                .insert(pane_id.to_owned(), self.ime_view.clone());
        });

        self.surface_view.sync_geometry();
        resume_pending_focus();

        self.attached = Some(Arc::clone(&pane));
        let layer_ptr = Retained::as_ptr(self.surface_view.metal_layer()) as *mut c_void;
        match PaneRenderHandle::spawn(
            pane,
            Arc::clone(&self.shared),
            metrics,
            LayerHandle::new(layer_ptr),
            runtime,
        ) {
            Ok(handle) => {
                self.render_handle = Some(handle);
            }
            Err(err) => {
                tracing::error!(%pane_id, error = %err, "failed to start sigo.pane render thread");
            }
        }
    }
}

impl Drop for PaneComponent {
    fn drop(&mut self) {
        // Detach observers & input/IME views and synchronously join the render thread before the
        // `CAMetalLayer` owned by `surface_view` is deallocated.
        self.unregister_views();
        self.surface_view.unregister_window_observers();
        self.surface_view.stop_scroll_vsync();
        self.input_view.set_pane(None);
        self.ime_view.set_pane(None);
        self.render_handle = None;
    }
}

impl NativeComponent for PaneComponent {
    fn view(&self) -> Retained<NSView> {
        Retained::into_super(self.surface_view.clone())
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "padding" => {
                let points = |side: &str| {
                    let side = value.and_then(|padding| padding.get(side));
                    saturating_u16(narrow_f32(side.and_then(JsonValue::as_f64).unwrap_or(0.0)))
                };
                self.shared.set_padding(GridPadding {
                    x: points("x"),
                    top: points("top"),
                    bottom: points("bottom"),
                });
            }
            "paneId" => {
                if let Some(id) = value
                    .and_then(JsonValue::as_str)
                    .and_then(|v| v.parse().ok())
                {
                    self.attach_pane(&id);
                } else {
                    self.unregister_views();
                    self.input_view.set_pane(None);
                    self.ime_view.set_pane(None);
                    self.render_handle = None;
                    self.attached = None;
                    self.pane_id = None;
                }
            }
            "mountKey" => {
                let mounted = value
                    .and_then(JsonValue::as_f64)
                    .is_some_and(|key| key > 0.0);
                if mounted && let Some(pane_id) = self.pane_id.clone() {
                    self.attach_pane(&pane_id);
                }
            }
            "palette" => {
                if let Some(value) = value {
                    self.shared.set_palette(value);
                }
            }
            "defaultColors" => {
                let Some(colors) = value.and_then(parse_default_colors) else {
                    return;
                };
                // `attach_pane` reports them when this prop arrives before `paneId`.
                self.default_colors = Some(colors);
                if let Some(pane_id) = &self.pane_id
                    && let Some(pane) = self.shared.ports.pane().and_then(|port| port.pane(pane_id))
                {
                    pane.set_default_colors(colors);
                }
            }
            "visible" => {
                let visible = value.and_then(JsonValue::as_bool).unwrap_or(true);
                self.shared.set_prop_visible(visible);
                if let Some(pane_id) = &self.pane_id
                    && let Some(pane) = self.shared.ports.pane().and_then(|port| port.pane(pane_id))
                {
                    pane.set_drawn(visible);
                }
                if visible {
                    resume_pending_focus();
                }
            }
            _ => {}
        }
    }

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            self.ime_view.request_focus();
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.ime_view.request_focus();
        true
    }
}

/// Registers the Sigo-owned `sigo.pane` native component with NSH's macOS backend.
pub(crate) fn register(components: &Components, ports: Registration) {
    // Capture also works from the Web editor when there is no mounted terminal.
    let shared = Arc::new(PaneRenderShared::with_ports(ports.clone()));
    let view = SigoPaneImeView::new(crate::appkit::require_main_thread(), shared);
    SCRATCH_CAPTURE_VIEW.with(|slot| *slot.borrow_mut() = Some(view));
    components.register(
        NAME,
        Rc::new(move |_cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = crate::appkit::require_main_thread();
            Box::new(PaneComponent::new(mtm, ports.clone()))
        }),
    );
}

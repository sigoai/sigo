//! Sigo-owned `sigo.pane` NSH native component for macOS (ADR-0087 section 4).
//!
//! Submodule layout partitioned for Stage 6 parallel tickets:
//! - `mod.rs`: NSH `NativeComponent` registration, props (`paneId`, `terminalId`, `visible`, `focused`), focus command, and `Drop` join.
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
mod interactions;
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
use nsh_platform_macos::objc2_app_kit::{NSAutoresizingMaskOptions, NSResponder, NSView, NSWindow};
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
use crate::numeric::{narrow_f32, saturating_u16};

/// Registered NSH native component tag name consumed by `nativeComponent("sigo.pane", ...)`.
pub(crate) const NAME: &str = "sigo.pane";

thread_local! {
    /// Main-thread registry of active pane IME/input responders for bidirectional focus handoff
    /// between `sigo.webview` and `sigo.pane` (`makeFirstResponder`).
    static LIVE_PANE_RESPONDERS: RefCell<BTreeMap<PaneId, Retained<SigoPaneImeView>>> =
        const { RefCell::new(BTreeMap::new()) };
    /// Hidden capture responder that receives keys/IME/paste while Scratch is `opening`
    /// (`SIGO-1189` input isolation).
    static SCRATCH_CAPTURE_VIEW: RefCell<Option<Retained<SigoPaneImeView>>> =
        const { RefCell::new(None) };
}

/// Moves AppKit first responder to the Scratch capture responder on the main thread right now so
/// keys, paste, and IME commits aimed at a not-yet-ready Scratch never reach the previously
/// focused pane or Web editor, even before the async Host summon settles (`SIGO-1189`).
fn focus_scratch_capture_on_main() -> bool {
    SCRATCH_CAPTURE_VIEW.with(|slot| {
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        let app = nsh_platform_macos::objc2_app_kit::NSApplication::sharedApplication(mtm);
        let window = app.keyWindow().or_else(|| app.mainWindow());
        let Some(window) = window else {
            return false;
        };
        let existing = slot.borrow().clone();
        let view = if let Some(view) = existing {
            if view.window().is_none() {
                let Some(content) = window.contentView() else {
                    return false;
                };
                view.removeFromSuperview();
                content.addSubview(&view);
            }
            view
        } else {
            let Some(content) = window.contentView() else {
                return false;
            };
            let view = SigoPaneImeView::new(mtm, Arc::new(PaneRenderShared::new()));
            content.addSubview(&view);
            *slot.borrow_mut() = Some(view.clone());
            view
        };
        let Some(window) = view.window() else {
            return false;
        };
        let responder: &NSResponder = &view;
        window.makeFirstResponder(Some(responder))
    })
}

/// Stale-safe synchronous capture handoff: moves first responder only when `generation` is still
/// the active Scratch generation at the instant the main thread runs the handoff.
pub(crate) fn focus_scratch_capture_if_current(generation: u64) -> bool {
    dispatch2::run_on_main(|_| {
        if !crate::scratch::capture_generation_current(generation) {
            return false;
        }
        focus_scratch_capture_on_main()
    })
}

fn holds_split_composition(pane_id: &PaneId) -> bool {
    LIVE_PANE_RESPONDERS.with(|cell| {
        cell.borrow()
            .values()
            .any(|view| view.holds_composition_for(pane_id))
    })
}

fn resume_split_responder(pane_id: &PaneId) {
    let view = LIVE_PANE_RESPONDERS.with(|cell| cell.borrow().get(pane_id).cloned());
    if let Some(view) = view {
        view.request_focus();
    }
}

/// Makes the target `sigo.pane` (or the first live pane when `pane_id` is empty) the window's
/// first responder on the AppKit main queue.
pub(crate) async fn focus_pane_by_id(pane_id: Option<PaneId>) -> bool {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let focused = LIVE_PANE_RESPONDERS.with(|cell| {
            let map = cell.borrow();
            let target = pane_id
                .as_ref()
                .and_then(|id| map.get(id))
                .or_else(|| map.values().next());
            let Some(ime_view) = target else {
                return false;
            };
            let Some(window) = ime_view.window() else {
                return false;
            };
            let responder: &NSResponder = ime_view;
            window.makeFirstResponder(Some(responder))
        });
        let _ = tx.send(focused);
    });
    rx.await.unwrap_or(false)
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
            cell.borrow().values().any(|view| {
                let responder: &NSResponder = view;
                !view.isHiddenOrHasHiddenAncestor()
                    && view.window().is_some_and(|window| {
                        window
                            .firstResponder()
                            .is_some_and(|first| std::ptr::eq(responder, &raw const *first))
                    })
            })
        });
        let _ = tx.send(focused);
    });
    rx.await.unwrap_or(false)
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
    fn new(mtm: MainThreadMarker) -> Self {
        let shared = Arc::new(PaneRenderShared::new());
        let surface_view = SigoPaneSurfaceView::new(mtm, Arc::clone(&shared));
        let input_view = SigoPaneInputView::new(mtm, Arc::clone(&shared));
        let ime_view = SigoPaneImeView::new(mtm, Arc::clone(&shared));
        let resize_mask = NSAutoresizingMaskOptions::ViewWidthSizable
            | NSAutoresizingMaskOptions::ViewHeightSizable;
        input_view.setFrame(surface_view.bounds());
        input_view.setAutoresizingMask(resize_mask);
        ime_view.setFrame(surface_view.bounds());
        ime_view.setAutoresizingMask(resize_mask);
        input_view.set_ime_view(Some(ime_view.clone()));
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

    #[cfg_attr(
        not(feature = "automation"),
        expect(
            clippy::unused_self,
            reason = "only the `automation` build reads `self` to unregister the IME bridge"
        )
    )]
    fn detach_ime_automation(&self) {
        #[cfg(feature = "automation")]
        if let Some(id) = &self.pane_id {
            ime::automation_bridge::unregister(id, &self.ime_view);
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
        let handles = crate::workbench_handles();
        let mounted = handles
            .as_ref()
            .ok()
            .and_then(|(_, workbench)| workbench.terminal_pane(pane_id));
        if self.pane_id.as_ref() == Some(pane_id)
            && self.render_handle.is_some()
            && match (&self.attached, &mounted) {
                (Some(attached), Some(mounted)) => Arc::ptr_eq(attached, mounted),
                // Between two mounts the last frame stays.
                _ => true,
            }
        {
            return;
        }
        // Drop and join any previous render thread before attaching the new pane.
        self.unregister_views();
        self.detach_ime_automation();
        self.render_handle = None;
        self.input_view.set_pane(None);
        self.ime_view.set_pane(None);
        self.attached = None;
        self.pane_id = Some(pane_id.to_owned());
        let Ok((rt_handle, workbench)) = handles else {
            return;
        };
        let Some(pane) = mounted else {
            tracing::debug!(%pane_id, "sigo.pane mounted before terminal pane registered");
            return;
        };
        if let Some(colors) = self.default_colors {
            pane.set_default_colors(colors);
        }
        let metrics = workbench.render_metrics(pane_id);
        metrics.record_mount();
        self.input_view.set_pane(Some(Arc::clone(&pane)));
        self.ime_view.set_pane(Some(Arc::clone(&pane)));
        #[cfg(feature = "automation")]
        ime::automation_bridge::register(pane_id, &self.ime_view);
        resize_tx::register_surface(pane_id, self.surface_view.clone());
        LIVE_PANE_RESPONDERS.with(|cell| {
            cell.borrow_mut()
                .insert(pane_id.to_owned(), self.ime_view.clone());
        });

        self.surface_view.sync_geometry();

        self.attached = Some(Arc::clone(&pane));
        let layer_ptr = Retained::as_ptr(self.surface_view.metal_layer()) as *mut c_void;
        match PaneRenderHandle::spawn(
            pane,
            Arc::clone(&self.shared),
            metrics,
            LayerHandle::new(layer_ptr),
            rt_handle,
        ) {
            Ok(handle) => {
                self.render_handle = Some(handle);
            }
            Err(err) => {
                tracing::error!(%pane_id, error = %err, "failed to start sigo.pane render thread");
            }
        }
    }

    fn focus_input(&self) {
        self.ime_view.request_focus();
    }
}

impl Drop for PaneComponent {
    fn drop(&mut self) {
        // Detach observers & input/IME views and synchronously join the render thread before the
        // `CAMetalLayer` owned by `surface_view` is deallocated.
        self.unregister_views();
        self.detach_ime_automation();
        self.surface_view.unregister_window_observers();
        self.surface_view.stop_scroll_vsync();
        self.input_view.set_ime_view(None);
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
                    self.detach_ime_automation();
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
                    && let Ok((_, workbench)) = crate::workbench_handles()
                    && let Some(pane) = workbench.terminal_pane(pane_id)
                {
                    pane.set_default_colors(colors);
                }
            }
            "visible" => {
                let visible = value.and_then(JsonValue::as_bool).unwrap_or(true);
                self.shared.set_prop_visible(visible);
                if let Some(pane_id) = &self.pane_id
                    && let Ok((_, workbench)) = crate::workbench_handles()
                    && let Some(pane) = workbench.terminal_pane(pane_id)
                {
                    pane.set_drawn(visible);
                }
            }
            "focused" => {
                let focused = value.and_then(JsonValue::as_bool).unwrap_or(false);
                if let Some(pane_id) = &self.pane_id
                    && let Ok((_, workbench)) = crate::workbench_handles()
                    && let Some(pane) = workbench.terminal_pane(pane_id)
                {
                    pane.set_focused(focused);
                }
                if focused {
                    self.focus_input();
                } else {
                    self.ime_view.cancel_pending_focus();
                }
            }
            _ => {}
        }
    }

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            self.focus_input();
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.focus_input();
        true
    }
}

/// Registers the Sigo-owned `sigo.pane` native component with NSH's macOS backend.
pub(crate) fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|_cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = crate::appkit::require_main_thread();
            Box::new(PaneComponent::new(mtm))
        }),
    );
}

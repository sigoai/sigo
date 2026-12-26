//! Hosts the views of Live Preview windows: `sigo.livePreview` (SIGO-1215).
//!
//! A window's views live in [`HOSTS`] on the main thread, so a page can load before the window is
//! drawn. A new session gets a new view, which takes the place of the old one once its page is on
//! screen. Until then the old page stays.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;

use dispatch2::DispatchQueue;
use nsh_core::JsonValue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::{MainThreadOnly as _, msg_send};
use nsh_platform_macos::objc2_app_kit::{NSAutoresizingMaskOptions, NSResponder, NSView};
use nsh_platform_macos::objc2_foundation::NSRect;
use nsh_platform_macos::{ComponentContext, Components, FocusDirection, NativeComponent};

use super::live_preview::{PreviewView, PreviewViewEvent};
use crate::live_preview::controller::{ViewCommand, ViewEvent, ViewEvents};
use sigo_types::id::PreviewWindowId;

const NAME: &str = "sigo.livePreview";

thread_local! {
    static HOSTS: RefCell<BTreeMap<PreviewWindowId, Host>> = const { RefCell::new(BTreeMap::new()) };
    static VIEWS_MADE: Cell<u64> = const { Cell::new(0) };
}

/// The views of one window.
#[derive(Default)]
struct Host {
    container: Option<Retained<NSView>>,
    shown: Option<Numbered>,
    /// The view of a newer session, not on screen yet.
    next: Option<Numbered>,
}

struct Numbered {
    number: u64,
    view: Rc<PreviewView>,
}

impl Host {
    fn latest(&self) -> Option<Rc<PreviewView>> {
        let numbered = self.next.as_ref().or(self.shown.as_ref())?;
        Some(Rc::clone(&numbered.view))
    }

    fn put_on_screen(&self) {
        let (Some(container), Some(shown)) = (&self.container, &self.shown) else {
            return;
        };
        let view = shown.view.view();
        view.setFrame(container.bounds());
        view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        container.addSubview(view);
    }

    fn focus(&self) -> bool {
        let (Some(container), Some(shown)) = (&self.container, &self.shown) else {
            return false;
        };
        let responder: &NSResponder = shown.view.view();
        container
            .window()
            .is_some_and(|window| window.makeFirstResponder(Some(responder)))
    }
}

/// Carries out `command` for the window `id` on the main thread.
pub(crate) fn run(id: PreviewWindowId, command: ViewCommand, events: ViewEvents) {
    DispatchQueue::main().exec_async(move || {
        // A view is dropped, and told to load, only while `HOSTS` is free: WebKit may call back.
        let view = with_host(&id, Host::latest);
        match command {
            ViewCommand::Enter(entry) => {
                let resume = view.and_then(|view| view.page());
                let number = VIEWS_MADE.with(|made| {
                    made.set(made.get() + 1);
                    made.get()
                });
                let sink = {
                    let (id, events) = (id.clone(), ViewEvents::clone(&events));
                    Box::new(move |event| on_view_event(&id, number, event, &events))
                };
                let mtm = super::require_main_thread();
                let Some(view) = PreviewView::open(mtm, NSRect::ZERO, &entry, resume, sink) else {
                    events(ViewEvent::Unreachable);
                    return;
                };
                let replaced = HOSTS.with_borrow_mut(|hosts| {
                    let next = Numbered {
                        number,
                        view: Rc::new(view),
                    };
                    hosts.entry(id).or_default().next.replace(next)
                });
                drop(replaced);
            }
            ViewCommand::LoadPage => view.iter().for_each(|view| view.load_page()),
            ViewCommand::Reload => view.iter().for_each(|view| view.reload()),
            ViewCommand::Back => view.iter().for_each(|view| view.go_back()),
            ViewCommand::Forward => view.iter().for_each(|view| view.go_forward()),
            ViewCommand::Close => {
                drop(view);
                drop(HOSTS.with_borrow_mut(|hosts| hosts.remove(&id)));
            }
        }
    });
}

fn with_host<T>(id: &PreviewWindowId, read: impl FnOnce(&Host) -> Option<T>) -> Option<T> {
    HOSTS.with_borrow(|hosts| hosts.get(id).and_then(read))
}

fn on_view_event(id: &PreviewWindowId, number: u64, event: PreviewViewEvent, events: &ViewEvents) {
    let (is_next, is_latest) = HOSTS.with_borrow(|hosts| {
        hosts.get(id).map_or((false, false), |host| {
            let is = |view: &Option<Numbered>| view.as_ref().is_some_and(|v| v.number == number);
            let next = is(&host.next);
            (next, next || (host.next.is_none() && is(&host.shown)))
        })
    });
    if let PreviewViewEvent::OpenInBrowser { url } = event {
        events(ViewEvent::OpenInBrowser { url });
        return;
    }
    // The page of an older session has nothing more to say about this window.
    if !is_latest {
        return;
    }
    match event {
        PreviewViewEvent::SessionStarted { id } => events(ViewEvent::SessionStarted { id }),
        PreviewViewEvent::PageShown => {
            if is_next {
                show_next(id);
            }
            events(ViewEvent::PageShown);
            report_history(id, events);
        }
        PreviewViewEvent::History => {
            if !is_next {
                report_history(id, events);
            }
        }
        PreviewViewEvent::Refused { status } => events(ViewEvent::Answered { status }),
        PreviewViewEvent::Unreachable => events(ViewEvent::Unreachable),
        PreviewViewEvent::OpenInBrowser { .. } => {}
    }
}

fn show_next(id: &PreviewWindowId) {
    let replaced = HOSTS.with_borrow_mut(|hosts| {
        let host = hosts.get_mut(id)?;
        let next = host.next.take()?;
        host.shown.replace(next)
    });
    HOSTS.with_borrow(|hosts| {
        if let Some(host) = hosts.get(id) {
            host.put_on_screen();
            host.focus();
        }
    });
    drop(replaced);
}

fn report_history(id: &PreviewWindowId, events: &ViewEvents) {
    if let Some((back, forward)) = with_host(id, |host| Some(host.shown.as_ref()?.view.history())) {
        events(ViewEvent::History { back, forward });
    }
}

/// The place of a window's page. Unmounting it keeps the page.
struct LivePreviewComponent {
    container: Retained<NSView>,
    preview_id: Option<PreviewWindowId>,
}

impl LivePreviewComponent {
    fn attach(&mut self, preview_id: Option<PreviewWindowId>) {
        self.detach();
        self.preview_id = preview_id;
        let Some(preview_id) = self.preview_id.as_ref() else {
            return;
        };
        HOSTS.with_borrow_mut(|hosts| {
            let host = hosts.entry(preview_id.to_owned()).or_default();
            host.container = Some(self.container.clone());
            host.put_on_screen();
        });
    }

    fn detach(&self) {
        let Some(preview_id) = self.preview_id.as_ref() else {
            return;
        };
        HOSTS.with_borrow_mut(|hosts| {
            let Some(host) = hosts.get_mut(preview_id) else {
                return;
            };
            // Another component may have taken the window's page over already.
            if host.container.as_ref() == Some(&self.container) {
                host.container = None;
                if host.shown.is_none() && host.next.is_none() {
                    hosts.remove(preview_id);
                }
            }
        });
    }
}

impl Drop for LivePreviewComponent {
    fn drop(&mut self) {
        self.detach();
    }
}

impl NativeComponent for LivePreviewComponent {
    fn view(&self) -> Retained<NSView> {
        self.container.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "previewId" => self.attach(
                value
                    .and_then(JsonValue::as_str)
                    .and_then(|id| id.parse().ok()),
            ),
            "visible" => {
                let visible = value.and_then(JsonValue::as_bool).unwrap_or(false);
                self.container.setHidden(!visible);
            }
            "radius" => {
                if let Some(layer) = self.container.layer() {
                    layer.setCornerRadius(value.and_then(JsonValue::as_f64).unwrap_or(0.0));
                    layer.setMasksToBounds(true);
                }
            }
            _ => {}
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.preview_id
            .as_ref()
            .is_some_and(|id| HOSTS.with_borrow(|hosts| hosts.get(id).is_some_and(Host::focus)))
    }
}

pub(crate) fn register(components: &Components) {
    components.register(
        NAME,
        Rc::new(|_cx: ComponentContext| -> Box<dyn NativeComponent> {
            let mtm = super::require_main_thread();
            // SAFETY: main thread; `NSView`'s designated initializer returns a retained view.
            let container: Retained<NSView> =
                unsafe { msg_send![NSView::alloc(mtm), initWithFrame: NSRect::ZERO] };
            container.setWantsLayer(true);
            container.setHidden(true);
            Box::new(LivePreviewComponent {
                container,
                preview_id: None,
            })
        }),
    );
}

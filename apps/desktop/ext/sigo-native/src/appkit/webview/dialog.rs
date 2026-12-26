//! `sigo.webview.dialog`: a Web dialog over the whole window (decision 0197).
//!
//! The window has one `WKWebView`, in the work area, which is out of focus behind a dialog. While
//! this component is mounted it borrows that view, see-through, so the page draws only its dialog.

use nsh_platform_macos::objc2::DefinedClass;
use std::cell::RefCell;
use std::rc::Rc;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_core::{FocusDirection, JsonValue};
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
use nsh_platform_macos::objc2_app_kit::{NSAutoresizingMaskOptions, NSView};
use nsh_platform_macos::objc2_foundation::NSString;
use nsh_platform_macos::{ComponentContext, Components, NativeComponent};

use super::{ACTIVE_WEBVIEW, Registration, SharedWebViewState, SigoWebHostView, update_place};

const NAME: &str = "sigo.webview.dialog";

type SharedState = Rc<RefCell<SharedWebViewState>>;

struct SigoWebDialogComponent {
    container: Retained<SigoWebHostView>,
    /// None when the window has no Web view to borrow.
    state: Option<SharedState>,
}

impl SigoWebDialogComponent {
    fn new(ports: &Registration) -> Self {
        let container = SigoWebHostView::new(crate::appkit::require_main_thread(), ports.clone());
        container.setWantsLayer(true);
        let state = active_state();
        if let Some(state) = &state {
            state.borrow_mut().dialog = Some(container.clone());
            move_web(state);
            if let Some(surface) = ports.web() {
                surface.focus(false);
            }
        }
        Self { container, state }
    }

    fn focus_web(&self) -> bool {
        let Some(state) = &self.state else {
            return false;
        };
        let state = state.borrow();
        let (Some(live), Some(window)) = (&state.live, self.container.window()) else {
            return false;
        };
        window.makeFirstResponder(Some(live.view()))
    }
}

impl Drop for SigoWebDialogComponent {
    fn drop(&mut self) {
        let Some(state) = &self.state else { return };
        // A newer dialog has the view already.
        let ours = state
            .borrow_mut()
            .dialog
            .take_if(|dialog| Retained::as_ptr(dialog) == Retained::as_ptr(&self.container));
        if ours.is_some() {
            move_web(state);
        }
    }
}

impl NativeComponent for SigoWebDialogComponent {
    fn view(&self) -> Retained<NSView> {
        self.container.clone().into_super()
    }

    fn set_prop(&mut self, _name: &str, _value: Option<&JsonValue>) {}

    fn command(&mut self, name: &str, _args: &JsonValue) {
        if name == "focus" {
            self.focus_web();
        }
    }

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        self.focus_web()
    }
}

pub(super) fn register(components: &Components, ports: Registration) {
    components.register(
        NAME,
        Rc::new(move |_cx: ComponentContext| -> Box<dyn NativeComponent> {
            Box::new(SigoWebDialogComponent::new(&ports))
        }),
    );
}

fn active_state() -> Option<SharedState> {
    ACTIVE_WEBVIEW.with(|slot| {
        let guard = slot.borrow();
        guard.as_ref().map(|(state, _)| Rc::clone(state))
    })
}

/// Puts the live view where it belongs now: into the dialog, or back into the work area.
///
/// The view stays unseen until the page has drawn for its new place, so nobody sees it stretched.
fn move_web(shared: &SharedState) {
    {
        let mut state = shared.borrow_mut();
        state.props.dialog = state.dialog.is_some();
    }
    // AppKit may call back while the view moves, so nothing is borrowed for writing.
    let state = shared.borrow();
    let dialog = state.props.dialog;
    let Some(live) = &state.live else { return };
    let host = state.dialog.as_ref().unwrap_or(&state.container);
    let view = live.view();
    let window = view.window();
    let had_keyboard = window
        .as_ref()
        .and_then(|window| window.firstResponder())
        .and_then(|responder| responder.downcast::<NSView>().ok())
        .is_some_and(|focused| focused.isDescendantOf(view));
    view.setAlphaValue(0.0);
    view.setFrame(host.bounds());
    host.addSubview(view);
    set_draws_background(&live.web, !dialog);
    if had_keyboard && let Some(window) = &window {
        window.makeFirstResponder(Some(view));
    }
    let web = live.web.clone();
    update_place(&web, &live.content_controller, &state.props);
    drop(state);

    let shared = Rc::clone(shared);
    after_drawn(&web, move || {
        let mut state = shared.borrow_mut();
        if let Some(live) = &state.live {
            live.view().setAlphaValue(1.0);
        }
        // The page is back in front of its picture.
        if state.dialog.is_none()
            && let Some(picture) = state.picture.take()
        {
            picture.removeFromSuperview();
        }
    });
}

fn set_draws_background(web: &AnyObject, draws: bool) {
    let Some(number) = AnyClass::get(c"NSNumber") else {
        return;
    };
    // SAFETY: `+numberWithBool:` takes a BOOL and returns a retained NSNumber.
    let draws: Retained<AnyObject> = unsafe { msg_send![number, numberWithBool: Bool::new(draws)] };
    // SAFETY: main thread; `WKWebView` has the key `drawsBackground` on every supported macOS, and
    // it is the only way to a see-through page.
    unsafe {
        let _: () =
            msg_send![web, setValue: &*draws, forKey: &*NSString::from_str("drawsBackground")];
    }
}

/// Runs `done` when the page has drawn once more, or soon when it cannot draw.
fn after_drawn(web: &AnyObject, done: impl Fn() + 'static) {
    let block = RcBlock::new(move |_result: *mut AnyObject, _error: *mut AnyObject| done());
    let Some(world) = AnyClass::get(c"WKContentWorld") else {
        return;
    };
    let script = NSString::from_str(
        "await Promise.race([
            new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
            new Promise((late) => setTimeout(late, 250)),
        ]);",
    );
    // SAFETY: `WKContentWorld` has the class method `pageWorld`.
    let page: Retained<AnyObject> = unsafe { msg_send![world, pageWorld] };
    // SAFETY: main thread; the arguments match `WKWebView`'s signature (macOS 11 and later), and
    // WebKit copies the completion handler, which takes `(id, NSError *)`, and always calls it.
    unsafe {
        let _: () = msg_send![
            web,
            callAsyncJavaScript: &*script,
            arguments: std::ptr::null::<AnyObject>(),
            inFrame: std::ptr::null::<AnyObject>(),
            inContentWorld: &*page,
            completionHandler: &*block
        ];
    }
}

/// Keeps a picture of the page in front, which a dialog is about to replace in the one view.
///
/// It is queued before the page is told to go to the dialog, so `WebKit` draws the old page.
pub(crate) fn picture_page() {
    DispatchQueue::main().exec_async(|| {
        let Some(shared) = active_state() else { return };
        let mut state = shared.borrow_mut();
        if let Some(old) = state.picture.take() {
            old.removeFromSuperview();
        }
        let Some(web) = state.live.as_ref().map(|live| live.web.clone()) else {
            return;
        };
        drop(state);
        let Some(config) = AnyClass::get(c"WKSnapshotConfiguration") else {
            return;
        };
        // SAFETY: `+new` returns a retained configuration.
        let config: Retained<AnyObject> = unsafe { msg_send![config, new] };
        // SAFETY: `setAfterScreenUpdates:` takes a BOOL and returns void.
        let _: () = unsafe { msg_send![&config, setAfterScreenUpdates: Bool::NO] };
        let taken = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
            // SAFETY: WebKit passes an NSImage, or nil when it could not draw.
            if let Some(image) = unsafe { Retained::retain(image) } {
                show_picture(&shared, &image);
            }
        });
        // SAFETY: main thread; WebKit copies the completion handler, which takes
        // `(NSImage *, NSError *)`, and calls it on the main thread.
        unsafe {
            let _: () = msg_send![
                &web,
                takeSnapshotWithConfiguration: &*config,
                completionHandler: &*taken
            ];
        }
    });
}

fn show_picture(shared: &SharedState, image: &AnyObject) {
    // The dialog may be gone already, and then nothing would take the picture away.
    if !shared
        .borrow()
        .container
        .ivars()
        .web()
        .is_some_and(|surface| surface.dialog_visible())
    {
        return;
    }
    let Some(image_view) = AnyClass::get(c"NSImageView") else {
        return;
    };
    // SAFETY: main thread; `+imageViewWithImage:` takes an NSImage and returns a retained NSView.
    let picture: Retained<NSView> = unsafe { msg_send![image_view, imageViewWithImage: image] };
    // NSImageScaleAxesIndependently, so it fills the page's place when the window changes size.
    // SAFETY: `setImageScaling:` takes an NSUInteger and returns void.
    let _: () = unsafe { msg_send![&picture, setImageScaling: 1usize] };
    let mut state = shared.borrow_mut();
    picture.setFrame(state.container.bounds());
    picture.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    state.container.addSubview(&picture);
    if let Some(old) = state.picture.replace(picture) {
        old.removeFromSuperview();
    }
}

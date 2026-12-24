//! Test-only headless launch: the automation app draws and answers input as a shown one, with none
//! of it on the user's screen, in the Dock or in the menu bar, and without the user's keyboard.
//!
//! NSH has this mode (`AppOptions::headless`), but its packaged runner fills `AppOptions` itself and
//! has no switch for it. This turns on the same mode before the runner creates the application.

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use nsh_platform_macos::objc2::{ClassType, MainThreadOnly, define_class, msg_send, sel};
use nsh_platform_macos::objc2_app_kit::{NSApplication, NSApplicationActivationPolicy, NSWindow};

/// Set to `1` by the `desktop-native` fixture, unless the test needs an active app.
const HEADLESS_ENV: &str = "SIGO_AUTOMATION_HEADLESS";

define_class!(
    // SAFETY: `NSApplication` allows subclasses, and this one has no instance variables or `Drop`.
    /// An application that macOS never activates, and that is active as far as its own process can
    /// tell: `AppKit` gives no window of an inactive application the keyboard, so tests would find
    /// no key window and no first responder.
    #[unsafe(super(NSApplication))]
    #[thread_kind = MainThreadOnly]
    #[name = "SigoHeadlessApplication"]
    struct HeadlessApplication;

    impl HeadlessApplication {
        /// Keeps the policy whatever the NSH runner asks for.
        #[unsafe(method(setActivationPolicy:))]
        fn set_activation_policy(&self, _policy: NSApplicationActivationPolicy) -> bool {
            // SAFETY: the superclass method, with a policy of its type.
            unsafe {
                msg_send![super(self), setActivationPolicy: NSApplicationActivationPolicy::Prohibited]
            }
        }

        #[unsafe(method(isActive))]
        fn is_active(&self) -> bool {
            true
        }

        /// `AppKit` takes the key window away at the first event of an application that macOS did not
        /// activate, so this gives it back.
        #[unsafe(method(onFirstEvent))]
        fn on_first_event(&self) {
            let key = self.keyWindow();
            // SAFETY: the superclass method, which takes no arguments.
            let _: () = unsafe { msg_send![super(self), onFirstEvent] };
            if let Some(window) = key {
                window.makeKeyWindow();
            }
        }

        /// `AppKit` keeps these two only for an application that macOS activated.
        #[unsafe(method_id(keyWindow))]
        fn key_window(&self) -> Option<Retained<NSWindow>> {
            self.windows().iter().find(|window| window.isKeyWindow())
        }

        #[unsafe(method_id(mainWindow))]
        fn main_window(&self) -> Option<Retained<NSWindow>> {
            self.windows().iter().find(|window| window.isMainWindow())
        }

        /// The private method through which a panel, such as an NSH menu, takes the keyboard from
        /// the application in front. The panel still becomes key in this process.
        #[unsafe(method(_stealKeyFocusWithOptions:))]
        fn steal_key_focus(&self, _options: u32) -> i32 {
            0
        }
    }
);

/// Runs this process headless when the test asked for it. Called before anything else uses
/// `AppKit`: the first `sharedApplication` decides the class of the application.
pub(crate) fn enable_from_env() {
    if std::env::var_os(HEADLESS_ENV).is_none_or(|value| value != "1") {
        return;
    }
    let mtm = crate::appkit::require_main_thread();
    // SAFETY: `sharedApplication` creates the receiver's instance, on the main thread.
    let app: Retained<NSApplication> =
        unsafe { msg_send![HeadlessApplication::class(), sharedApplication] };
    app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    nsh_platform_apple::headless::enable(mtm);
    keep_menus_off_the_keyboard();
}

/// An open `NSMenu` takes the keyboard in this private step, which only prepares it for a person:
/// tests choose an item through the menu itself (`ui_automation`).
fn keep_menus_off_the_keyboard() {
    unsafe extern "C-unwind" fn skip(_session: *mut AnyObject, _selector: Sel) {}
    let setup = AnyClass::get(c"NSMenuTrackingSession")
        .and_then(|class| class.instance_method(sel!(_setupMenuTracking)));
    let Some(setup) = setup else {
        tracing::warn!("an open menu of this headless app takes the user's keyboard");
        return;
    };
    let skip: unsafe extern "C-unwind" fn(*mut AnyObject, Sel) = skip;
    // SAFETY: `Imp` is the untyped form of every method implementation.
    let skip: Imp = unsafe { std::mem::transmute(skip) };
    // SAFETY: `skip` has the method's signature, which takes no arguments and returns nothing.
    unsafe { setup.set_implementation(skip) };
}

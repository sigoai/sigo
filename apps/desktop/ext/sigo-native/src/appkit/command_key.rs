//! macOS source of [`CommandHold`]: watches the Command key and takes no event from anyone.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::time::Duration;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2_app_kit::{
    NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSMenuDidBeginTrackingNotification,
};
use nsh_platform_macos::objc2_foundation::{NSNotification, NSNotificationCenter};
use tokio::sync::watch;

use sigo_shell_client::command_hold::{CommandHold, Step};

thread_local! {
    /// The monitor lives as long as the app.
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

/// Publishes to `hold` for the process lifetime, while `in_front` says that the workbench window
/// is. Later calls do nothing.
pub(crate) fn observe_command_key(hold: CommandHold, in_front: watch::Receiver<bool>) {
    DispatchQueue::main().exec_async(move || {
        MONITOR.with(|slot| {
            if slot.borrow().is_some() {
                return;
            }
            release_in_menus(hold.clone());
            let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
                // SAFETY: AppKit passes a valid event for the duration of the call.
                follow(unsafe { event.as_ref() }, &hold, *in_front.borrow());
                event.as_ptr()
            });
            let mask = NSEventMask::FlagsChanged
                | NSEventMask::KeyDown
                | NSEventMask::LeftMouseDown
                | NSEventMask::RightMouseDown
                | NSEventMask::OtherMouseDown;
            // SAFETY: The block returns the event it got.
            *slot.borrow_mut() =
                unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
        });
    });
}

fn follow(event: &NSEvent, hold: &CommandHold, in_front: bool) {
    let now = Duration::try_from_secs_f64(event.timestamp()).unwrap_or_default();
    match event.r#type() {
        NSEventType::FlagsChanged => {
            let step = modifier_step(event.modifierFlags());
            hold.set_held(in_front && step == Step::Down);
            hold.step(if in_front { step } else { Step::Other }, now);
        }
        NSEventType::KeyDown => {
            if !event.isARepeat() {
                hold.key_pressed();
            }
            hold.step(Step::Other, now);
        }
        _ => hold.step(Step::Other, now),
    }
}

/// Caps Lock is a state and not a key someone holds.
fn modifier_step(modifiers: NSEventModifierFlags) -> Step {
    let others = NSEventModifierFlags::Shift
        | NSEventModifierFlags::Control
        | NSEventModifierFlags::Option
        | NSEventModifierFlags::Function;
    if modifiers.intersects(others) {
        Step::Other
    } else if modifiers.contains(NSEventModifierFlags::Command) {
        Step::Down
    } else {
        Step::Up
    }
}

/// An open menu gets the release of the key instead of the monitor.
fn release_in_menus(hold: CommandHold) {
    let block = RcBlock::new(move |_notification: NonNull<NSNotification>| hold.set_held(false));
    // The center retains the observer until it is removed, which never happens.
    // SAFETY: the name is an immutable framework constant; the center copies the block, which only
    // sends on a Tokio channel.
    let _ = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSMenuDidBeginTrackingNotification),
            None,
            None,
            &block,
        )
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_command_without_another_modifier_counts() {
        let command = NSEventModifierFlags::Command;
        assert_eq!(modifier_step(command), Step::Down);
        assert_eq!(
            modifier_step(command | NSEventModifierFlags::CapsLock),
            Step::Down
        );
        assert_eq!(modifier_step(NSEventModifierFlags::empty()), Step::Up);
        assert_eq!(modifier_step(NSEventModifierFlags::CapsLock), Step::Up);
        for other in [
            NSEventModifierFlags::Shift,
            NSEventModifierFlags::Control,
            NSEventModifierFlags::Option,
            NSEventModifierFlags::Function,
        ] {
            assert_eq!(modifier_step(command | other), Step::Other);
            assert_eq!(modifier_step(other), Step::Other);
        }
    }
}

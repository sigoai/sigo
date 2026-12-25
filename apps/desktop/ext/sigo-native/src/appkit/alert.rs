//! An alert before the app runs, when no window can say what is wrong.

use objc2_core_foundation::{CFString, CFUserNotification};

/// Shows the alert and returns when the person closes it.
pub(crate) fn show(title: &str, message: &str, button: &str) {
    let mut response = 0;
    // SAFETY: the strings outlive the call, every optional argument may be null, and `response`
    // points to a writable flag set for the whole call.
    unsafe {
        CFUserNotification::display_alert(
            0.0,
            0,
            None,
            None,
            None,
            Some(&CFString::from_str(title)),
            Some(&CFString::from_str(message)),
            Some(&CFString::from_str(button)),
            None,
            None,
            &raw mut response,
        );
    }
}

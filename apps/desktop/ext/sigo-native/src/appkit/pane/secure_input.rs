//! macOS Secure Keyboard Entry via Carbon HIToolbox (`EnableSecureEventInput` /
//! `DisableSecureEventInput`, SIGO-1068, NT-10).
//!
//! Tracks balanced activation counts so focus loss, manual toggle off, or app exit always calls
//! `DisableSecureEventInput` cleanly.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn EnableSecureEventInput() -> i32;
    fn DisableSecureEventInput() -> i32;
    fn IsSecureEventInputEnabled() -> u8;
}

static ACTIVE_ENABLED: AtomicBool = AtomicBool::new(false);
static ENABLE_CALLS: AtomicU32 = AtomicU32::new(0);
static DISABLE_CALLS: AtomicU32 = AtomicU32::new(0);

/// Synchronizes OS Secure Keyboard Entry state with the desired `active` flag.
///
/// Calls `EnableSecureEventInput` only on `false -> true` transitions and `DisableSecureEventInput`
/// only on `true -> false` transitions so Carbon's per-process refcount stays balanced.
pub(crate) fn set_secure_event_input(active: bool) -> bool {
    let prev = ACTIVE_ENABLED.swap(active, Ordering::AcqRel);
    if prev == active {
        return active;
    }
    if active {
        // SAFETY: Standard macOS Carbon HIToolbox function with no pointer arguments.
        let status = unsafe { EnableSecureEventInput() };
        if status == 0 {
            ENABLE_CALLS.fetch_add(1, Ordering::Relaxed);
            true
        } else {
            ACTIVE_ENABLED.store(false, Ordering::Release);
            tracing::warn!(status, "EnableSecureEventInput returned non-zero OSStatus");
            false
        }
    } else {
        // SAFETY: Balanced with the preceding `EnableSecureEventInput` call above.
        let _ = unsafe { DisableSecureEventInput() };
        DISABLE_CALLS.fetch_add(1, Ordering::Relaxed);
        false
    }
}

/// Disables Secure Keyboard Entry if currently active (invoked on focus loss and app shutdown).
pub(crate) fn disable_if_active() {
    let _ = set_secure_event_input(false);
}

/// Returns whether Sigo currently holds macOS Secure Keyboard Entry active.
#[must_use]
pub(crate) fn is_active() -> bool {
    ACTIVE_ENABLED.load(Ordering::Acquire)
}

/// Queries the OS `IsSecureEventInputEnabled()` status directly.
#[must_use]
pub(crate) fn os_is_enabled() -> bool {
    // SAFETY: Standard read-only Carbon HIToolbox status query.
    unsafe { IsSecureEventInputEnabled() != 0 }
}

/// Telemetry counters for verifying balanced Enable/Disable transitions in tests.
#[must_use]
pub(crate) fn transition_counts() -> (u32, u32) {
    (
        ENABLE_CALLS.load(Ordering::Relaxed),
        DISABLE_CALLS.load(Ordering::Relaxed),
    )
}

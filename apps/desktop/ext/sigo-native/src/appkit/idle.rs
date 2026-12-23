//! System idle time, shared by Desktop Handoff presence and silent updates (SIGO-1194, SIGO-1195).

use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};

/// `kCGAnyInputEventType`: every keyboard, pointer and tablet event.
const ANY_INPUT: CGEventType = CGEventType(u32::MAX);

/// Test-only file holding the idle time in seconds. The sampler reads it on every call.
#[cfg(feature = "automation")]
const TEST_IDLE_SECONDS_FILE_ENV: &str = "SIGO_TEST_IDLE_SECONDS_FILE";

/// Seconds since the last user input in this login session. Callable from any thread.
pub(crate) fn system_idle_seconds() -> f64 {
    #[cfg(feature = "automation")]
    if let Some(seconds) = scripted_idle_seconds() {
        return seconds;
    }
    CGEventSource::seconds_since_last_event_type(
        CGEventSourceStateID::CombinedSessionState,
        ANY_INPUT,
    )
}

/// The idle time a test scripts, or `None` when the test file is not configured. A missing or
/// partly written file reads as active.
#[cfg(feature = "automation")]
pub(crate) fn scripted_idle_seconds() -> Option<f64> {
    let path = std::env::var_os(TEST_IDLE_SECONDS_FILE_ENV).filter(|path| !path.is_empty())?;
    Some(
        std::fs::read_to_string(path)
            .ok()
            .and_then(|text| text.trim().parse().ok())
            .unwrap_or(0.0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_idle_time_is_a_finite_duration() {
        let seconds = system_idle_seconds();
        assert!(seconds.is_finite() && seconds >= 0.0, "{seconds}");
    }
}

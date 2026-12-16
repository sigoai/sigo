//! Canonical `YYYY-MM-DDTHH:MM:SSZ` timestamps for signed release manifests.

use sigo_types::time::{Clock, SystemClock, UnixMs, format_rfc3339_secs, parse_rfc3339};

use crate::ReleaseError;

/// Returns the current Unix timestamp in seconds.
pub fn now_unix_secs() -> u64 {
    u64::try_from(SystemClock.now().as_secs()).unwrap_or(0)
}

/// Parses a canonical manifest timestamp (`YYYY-MM-DDTHH:MM:SSZ`, year 1970..=9999) into Unix seconds.
///
/// Other RFC 3339 spellings of the same instant are rejected.
pub fn parse_rfc3339_utc(raw: &str) -> Result<u64, ReleaseError> {
    parse_rfc3339(raw)
        .ok()
        .filter(|time| format_rfc3339_secs(*time) == raw)
        .and_then(|time| u64::try_from(time.as_secs()).ok())
        .ok_or_else(|| ReleaseError::InvalidTimestamp(raw.to_owned()))
}

/// Formats Unix seconds as a canonical manifest timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn format_rfc3339_utc(unix_secs: u64) -> String {
    let secs = i64::try_from(unix_secs).unwrap_or(i64::MAX);
    format_rfc3339_secs(UnixMs::from_secs(secs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_round_trips_epoch_leap_days_and_future_dates() {
        let cases = [
            (0u64, "1970-01-01T00:00:00Z"),
            (951_782_400, "2000-02-29T00:00:00Z"),
            (1_709_251_199, "2024-02-29T23:59:59Z"),
            (1_797_292_800, "2026-12-15T00:00:00Z"),
        ];
        for (secs, text) in cases {
            assert_eq!(format_rfc3339_utc(secs), text);
            assert_eq!(parse_rfc3339_utc(text).unwrap(), secs);
        }
    }

    #[test]
    fn rfc3339_rejects_invalid_dates_and_non_utc_offsets() {
        for bad in [
            "",
            "2026-02-29T00:00:00Z", // 2026 is not a leap year
            "2026-13-01T00:00:00Z",
            "2026-01-00T00:00:00Z",
            "2026-01-01T24:00:00Z",
            "2026-01-01T00:60:00Z",
            "2026-01-01T00:00:00+00:00",
            "1969-12-31T23:59:59Z",
            // Valid RFC 3339, but not the canonical spelling a signed manifest must use.
            "2026-01-01T00:00:00.000Z",
            "2026-01-01t00:00:00z",
            "2026-01-01 00:00:00Z",
            "2026-01-01T00:00:60Z",
        ] {
            assert!(parse_rfc3339_utc(bad).is_err(), "expected {bad:?} to fail");
        }
    }
}

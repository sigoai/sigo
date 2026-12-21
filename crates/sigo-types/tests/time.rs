use std::sync::Arc;
use std::time::Duration;

use sigo_types::time::{
    Clock, FakeClock, SystemClock, UnixMs, format_rfc3339_millis, format_rfc3339_secs,
    parse_rfc3339,
};

#[test]
fn rfc3339_round_trips_known_instants() {
    // Expected values were computed independently with JavaScript `Date`.
    for (ms, text) in [
        (0, "1970-01-01T00:00:00.000Z"),
        (-1, "1969-12-31T23:59:59.999Z"),
        (951_782_400_000, "2000-02-29T00:00:00.000Z"),
        (1_709_251_199_123, "2024-02-29T23:59:59.123Z"),
        (1_797_292_800_000, "2026-12-15T00:00:00.000Z"),
        (253_402_300_799_999, "9999-12-31T23:59:59.999Z"),
        (-62_167_219_200_000, "0000-01-01T00:00:00.000Z"),
    ] {
        assert_eq!(format_rfc3339_millis(UnixMs(ms)), text);
        assert_eq!(parse_rfc3339(text), Ok(UnixMs(ms)));
    }
}

#[test]
fn rfc3339_seconds_format_omits_and_floors_the_fraction() {
    assert_eq!(
        format_rfc3339_secs(UnixMs(1_709_251_199_999)),
        "2024-02-29T23:59:59Z"
    );
    assert_eq!(
        parse_rfc3339("2024-02-29T23:59:59Z"),
        Ok(UnixMs(1_709_251_199_000))
    );
}

#[test]
fn rfc3339_normalizes_offsets_fractions_and_leap_seconds_to_utc() {
    let base = Ok(UnixMs(1_797_292_800_000));
    for text in [
        "2026-12-15T08:00:00+08:00",
        "2026-12-14T18:30:00-05:30",
        "2026-12-15t00:00:00z",
        "2026-12-15 00:00:00Z",
        "2026-12-14T23:59:60Z",
    ] {
        assert_eq!(parse_rfc3339(text), base, "{text}");
    }
    for (text, ms) in [
        ("1970-01-01T00:00:00.5Z", 500),
        ("1970-01-01T00:00:00.123999999Z", 123),
    ] {
        assert_eq!(parse_rfc3339(text), Ok(UnixMs(ms)));
    }
}

#[test]
fn rfc3339_rejects_malformed_and_out_of_range_input() {
    for bad in [
        "",
        "2026-02-29T00:00:00Z",
        "1900-02-29T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-00-01T00:00:00Z",
        "2026-01-00T00:00:00Z",
        "2026-04-31T00:00:00Z",
        "2026-01-01T24:00:00Z",
        "2026-01-01T00:60:00Z",
        "2026-01-01T00:00:61Z",
        "2026-01-01T00:00:00",
        "2026-01-01T00:00:00.Z",
        "2026-01-01T00:00:00+0800",
        "2026-01-01T00:00:00+24:00",
        "2026-01-01T00:00:00+08:60",
        "2026-01-01T00:00:00Zx",
        " 2026-01-01T00:00:00Z",
        "+026-01-01T00:00:00Z",
        "2026-01-01T00:00:\u{4e2d}Z",
        "\u{4e2d}\u{6587}\u{65e5}\u{671f}\u{4e2d}\u{6587}\u{65e5}\u{671f}",
    ] {
        assert!(parse_rfc3339(bad).is_err(), "accepted {bad:?}");
    }
}

#[test]
fn formatting_never_panics_at_the_i64_limits() {
    for ms in [i64::MIN, i64::MAX] {
        assert!(format_rfc3339_millis(UnixMs(ms)).ends_with('Z'));
    }
}

#[test]
fn unix_ms_arithmetic_saturates() {
    let t = UnixMs(1_000);
    assert_eq!(t.saturating_add(Duration::from_millis(5)), UnixMs(1_005));
    assert_eq!(t.saturating_sub(Duration::from_secs(2)), UnixMs(-1_000));
    assert_eq!(
        UnixMs(i64::MAX).saturating_add(Duration::MAX),
        UnixMs(i64::MAX)
    );
    assert_eq!(
        UnixMs(i64::MIN).saturating_sub(Duration::MAX),
        UnixMs(i64::MIN)
    );
    assert_eq!(
        UnixMs(1_500).saturating_duration_since(t),
        Duration::from_millis(500)
    );
    assert_eq!(t.saturating_duration_since(UnixMs(1_500)), Duration::ZERO);
    assert_eq!(UnixMs::from_secs(2), UnixMs(2_000));
    assert_eq!(UnixMs::from_secs(i64::MAX), UnixMs(i64::MAX));
    assert_eq!(UnixMs(-1).as_secs(), -1);
    assert_eq!(serde_json::to_string(&t).unwrap(), "1000");
}

#[test]
fn clocks_are_shareable_and_the_fake_only_moves_when_told() {
    let fake = Arc::new(FakeClock::new(UnixMs(10)));
    let clock: Arc<dyn Clock> = Arc::<FakeClock>::clone(&fake);
    assert_eq!(clock.now(), UnixMs(10));
    std::thread::spawn({
        let fake = Arc::clone(&fake);
        move || fake.advance(Duration::from_millis(5))
    })
    .join()
    .unwrap();
    assert_eq!(clock.now(), UnixMs(15));
    fake.set(UnixMs(3));
    assert_eq!(clock.now(), UnixMs(3));

    // 2025-01-01T00:00:00Z: catches a wrong unit or epoch without depending on the exact time.
    assert!(SystemClock.now() > UnixMs(1_735_689_600_000));
}

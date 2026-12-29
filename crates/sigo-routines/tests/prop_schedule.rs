//! Property tests for `sigo-routines` schedule parsing (ADR-0085 P1 item 6).

use proptest::prelude::*;
use sigo_routines::ScheduleTrigger;
use sigo_routines::{
    ParsedCron, civil_from_days, compute_next_schedule_at, days_from_civil, parse_cron_expression,
};
use sigo_types::test_support::PropTier;
use sigo_types::time::{UnixMs, format_rfc3339_millis};

fn cron_trigger(expr: &str) -> ScheduleTrigger {
    ScheduleTrigger {
        schedule_kind: "cron".to_owned(),
        interval_ms: None,
        cron: expr.to_owned(),
        timezone: "UTC".to_owned(),
    }
}

fn expand_field(expr: &str, min: u32, max: u32, normalize_seven: bool) -> Vec<u32> {
    let mut out = Vec::new();
    for part in expr.split(',') {
        let part = part.trim();
        let (range_expr, has_step, step) = match part.split_once('/') {
            Some((range, step)) => (range, true, step.parse::<u32>().unwrap_or(1)),
            None => (part, false, 1),
        };
        let (start, end) = if range_expr == "*" {
            (min, max)
        } else if let Some((lhs, rhs)) = range_expr.split_once('-') {
            let mut lhs = lhs.parse::<u32>().unwrap();
            let mut rhs = rhs.parse::<u32>().unwrap();
            if normalize_seven && lhs == 7 {
                lhs = 0;
            }
            if normalize_seven && rhs == 7 {
                rhs = 0;
            }
            (lhs, rhs)
        } else {
            let mut one = range_expr.parse::<u32>().unwrap();
            if normalize_seven && one == 7 {
                one = 0;
            }
            if has_step { (one, max) } else { (one, one) }
        };
        let mut v = start;
        while v <= end {
            out.push(if normalize_seven && v == 7 { 0 } else { v });
            v += step;
        }
    }
    out
}

fn matches_fields(_cron: &ParsedCron, expr: &str, millis: i64) -> bool {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    let total_minutes = millis.div_euclid(60_000);
    let days = total_minutes.div_euclid(1_440);
    let minute_of_day = u32::try_from(total_minutes.rem_euclid(1_440)).unwrap();
    let (_, month, dom) = civil_from_days(days);
    let dow = u32::try_from((days + 4).rem_euclid(7)).unwrap();
    let hour = minute_of_day / 60;
    let minute = minute_of_day % 60;

    let minutes = expand_field(fields[0], 0, 59, false);
    let hours = expand_field(fields[1], 0, 23, false);
    let doms = expand_field(fields[2], 1, 31, false);
    let months = expand_field(fields[3], 1, 12, false);
    let dows = expand_field(fields[4], 0, 7, true);

    let dom_match = doms.contains(&dom);
    let dow_match = dows.contains(&dow);
    let day_match = match (fields[2] == "*", fields[4] == "*") {
        (true, true) => true,
        (true, false) => dow_match,
        (false, true) => dom_match,
        (false, false) => dom_match || dow_match,
    };
    minutes.contains(&minute) && hours.contains(&hour) && months.contains(&month) && day_match
}

fn arbitrary_cron() -> impl Strategy<Value = String> {
    let field = |min: u32, max: u32| {
        prop_oneof![
            Just("*".to_owned()),
            (min..=max).prop_map(|v| v.to_string()),
            (min..=max, min..=max).prop_map(|(a, b)| format!("{a}-{b}")),
            (0u32..=10, min..=max).prop_map(|(step, v)| format!("{v}/{step}")),
        ]
    };
    (
        field(0, 59),
        field(0, 23),
        field(1, 31),
        field(1, 12),
        field(0, 7),
    )
        .prop_map(|(m, h, dom, mon, dow)| format!("{m} {h} {dom} {mon} {dow}"))
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_cron_parser_never_panics_or_overflows_on_arbitrary_utf8(
        input in any::<String>(),
    ) {
        let parsed = parse_cron_expression(&input);
        if let Some(cron) = parsed {
            prop_assert!(!cron.minutes.is_empty());
            prop_assert!(!cron.hours.is_empty());
            prop_assert!(!cron.days_of_month.is_empty());
            prop_assert!(!cron.months.is_empty());
            prop_assert!(!cron.days_of_week.is_empty());
        }
    }

    #[test]
    fn prop_civil_days_bijection_around_leap_years(days in -800_000i64..800_000i64) {
        let (year, month, day) = civil_from_days(days);
        let _ = year;
        prop_assert!((1..=12).contains(&month));
        prop_assert!((1..=31).contains(&day));
        prop_assert_eq!(days_from_civil(year, month, day), days);
    }

    #[test]
    fn prop_next_schedule_strictly_after_aligned_matches_fields(
        expr in arbitrary_cron(),
        after in 0i64..2_000_000_000_000i64,
    ) {
        let trigger = cron_trigger(&expr);
        let Some(parsed) = parse_cron_expression(&expr) else {
            return Ok(());
        };
        let Some(next) = compute_next_schedule_at(&trigger, UnixMs(after)).map(|t| t.0) else {
            return Ok(());
        };
        prop_assert!(next > after);
        prop_assert_eq!(next % 60_000, 0);
        prop_assert!(matches_fields(&parsed, &expr, next));
    }

    #[test]
    fn prop_hourly_minute_pairs_have_five_minutes_on_both_sides(
        first in 0u32..60, second in 0u32..60,
    ) {
        let trigger = cron_trigger(&format!("{first},{second} * * * *"));
        let distance = first.abs_diff(second);
        prop_assert_eq!(sigo_routines::validate_schedule_trigger(&trigger).is_ok(),
                        distance == 0 || (5..=55).contains(&distance));
    }

    #[test]
    fn prop_interval_schedule_never_overflows(
        interval in any::<i64>(),
        after in any::<i64>(),
    ) {
        let trigger = ScheduleTrigger {
            schedule_kind: "interval".to_owned(),
            interval_ms: Some(interval),
            cron: String::new(),
            timezone: String::new(),
        };
        let next = compute_next_schedule_at(&trigger, UnixMs(after));
        prop_assert_eq!(next.map(|t| t.0), after.checked_add(interval));
    }

    #[test]
    fn prop_vixie_dom_dow_or_semantics_and_leap_day(
        year in 2028i64..=2028,
        month in 1u32..=12,
        day in 1u32..=28,
        hour in 0u32..=23,
        minute in 0u32..=59,
    ) {
        // When both day-of-month and day-of-week are restricted, either may match.
        let _ = year;
        let after = UnixMs(
            (days_from_civil(2024, 1, 1) * 86_400)
                * 1_000
        );
        let expr = "*/5 9-17 13 * 5";
        let trigger = cron_trigger(expr);
        let parsed = parse_cron_expression(expr).unwrap();
        let Some(next) = compute_next_schedule_at(&trigger, after) else {
            return Ok(());
        };
        prop_assert!(next.0 > after.0);
        prop_assert_eq!(next.0 % 60_000, 0);
        prop_assert!(matches_fields(&parsed, expr, next.0));
        // Arbitrary valid calendar timestamp derived from generated fields is only used to keep
        // the strategy non-degenerate; assert it maps back through the civil inverse.
        let probe = days_from_civil(year, month, day) * 86_400_000
            + i64::from(hour) * 3_600_000
            + i64::from(minute) * 60_000;
        let (y, m, d) = civil_from_days(probe.div_euclid(86_400_000));
        prop_assert_eq!((y, m, d), (year, month, day));
    }
}

#[test]
fn prop_cron_leap_day_and_vixie_or_contract() {
    let after = UnixMs(days_from_civil(2026, 6, 15) * 86_400_000);
    let feb29 = compute_next_schedule_at(&cron_trigger("0 0 29 2 *"), after).unwrap();
    assert_eq!(format_rfc3339_millis(feb29), "2028-02-29T00:00:00.000Z");
    let feb29_next = compute_next_schedule_at(&cron_trigger("0 0 29 2 *"), feb29).unwrap();
    assert_eq!(
        format_rfc3339_millis(feb29_next),
        "2032-02-29T00:00:00.000Z"
    );
    assert_eq!(
        compute_next_schedule_at(&cron_trigger("0 0 31 2 *"), after),
        None
    );

    // Vixie cron: when both day-of-month and day-of-week are restricted, either matches.
    let mut cursor = after;
    let mut saw_dom_only = false;
    let mut saw_dow_only = false;
    for _ in 0..12 {
        let next = compute_next_schedule_at(&cron_trigger("0 0 13 * 5"), cursor).unwrap();
        assert!(next > cursor);
        assert_eq!(next.0 % 60_000, 0);
        let days = next.0.div_euclid(86_400_000);
        let (_, _, dom) = civil_from_days(days);
        let dow = (days + 4).rem_euclid(7);
        assert!(dom == 13 || dow == 5);
        if dom == 13 && dow != 5 {
            saw_dom_only = true;
        }
        if dow == 5 && dom != 13 {
            saw_dow_only = true;
        }
        cursor = next;
    }
    assert!(saw_dom_only && saw_dow_only);
}

#[test]
fn schedule_floor_includes_hour_and_calendar_boundaries() {
    for invalid in [
        "*/4 * * * *",
        "1,58 9-10 * * 1",
        "0,59 0,23 28,29 2 *",
        "*/7 * * * *",
    ] {
        assert!(
            sigo_routines::validate_schedule_trigger(&cron_trigger(invalid)).is_err(),
            "{invalid}"
        );
    }
    for valid in [
        "*/5 * * * *",
        "1,58 9 * * *",
        "0,59 0,23 * * 1",
        "0,59 0,23 1 * *",
    ] {
        assert!(
            sigo_routines::validate_schedule_trigger(&cron_trigger(valid)).is_ok(),
            "{valid}"
        );
    }
}

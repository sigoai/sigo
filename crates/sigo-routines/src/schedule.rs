//! Cron & interval schedule evaluation, deterministic FNV-1a condition stagger, and trigger
//! formatting.

use sigo_types::id::RoutineId;

use std::collections::BTreeSet;

use crate::{ConditionSource, RoutineTrigger, ScheduleTrigger};
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::time::UnixMs;
use thiserror::Error;

/// Default push cooldown between alerts from the same Routine (5 minutes).
pub const DEFAULT_ROUTINE_COOLDOWN_MS: i64 = 5 * 60 * 1000;

/// Maximum queued delivery age before a sealed Webhook delivery expires (5 minutes).
pub const WEBHOOK_DELIVERY_MAX_AGE_MS: i64 = 5 * 60 * 1000;

/// Default polling interval for deterministic Condition checks (60 seconds).
pub const DEFAULT_CONDITION_POLL_INTERVAL_MS: i64 = 60_000;

/// Minimum Condition polling interval accepted at API boundaries (1 second).
pub const MIN_ROUTINE_INTERVAL_MS: i64 = 1_000;

/// Minimum time between two scheduled Bot turns.
pub const MIN_SCHEDULE_INTERVAL_MS: i64 = 300_000;

/// Maximum interval for schedule routines (30 days).
pub const MAX_SCHEDULE_INTERVAL_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// Maximum polling interval for condition routines (24 hours).
pub const MAX_CONDITION_POLL_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

/// Maximum push cooldown duration (7 days).
pub const MAX_ROUTINE_COOLDOWN_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Parsed 5-field Vixie cron expression (`minute hour dom month dow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCron {
    pub minutes: BTreeSet<u32>,
    pub hours: BTreeSet<u32>,
    pub days_of_month: BTreeSet<u32>,
    pub months: BTreeSet<u32>,
    pub days_of_week: BTreeSet<u32>,
    pub dom_wildcard: bool,
    pub dow_wildcard: bool,
}

fn parse_field_part(
    part: &str,
    min: u32,
    max: u32,
    normalize_seven_to_zero: bool,
) -> Option<Vec<u32>> {
    let mut step_split = part.split('/');
    let range_expr = step_split.next()?;
    if range_expr.is_empty() {
        return None;
    }
    let step_str = step_split.next();
    if step_split.next().is_some() {
        return None;
    }
    let step: u32 = match step_str {
        Some(s) => {
            let v = s.parse::<u32>().ok()?;
            if v == 0 {
                return None;
            }
            v
        }
        None => 1,
    };

    let (start, end) = if range_expr == "*" {
        (min, max)
    } else if let Some((lhs, rhs)) = range_expr.split_once('-') {
        if rhs.contains('-') {
            return None;
        }
        let mut s = lhs.parse::<u32>().ok()?;
        let mut e = rhs.parse::<u32>().ok()?;
        if normalize_seven_to_zero && s == 7 {
            s = 0;
        }
        if normalize_seven_to_zero && e == 7 {
            e = 0;
        }
        if s < min || e > max || s > e {
            return None;
        }
        (s, e)
    } else {
        let mut single = range_expr.parse::<u32>().ok()?;
        if normalize_seven_to_zero && single == 7 {
            single = 0;
        }
        if single < min || single > max {
            return None;
        }
        let e = if step_str.is_some() { max } else { single };
        (single, e)
    };

    let mut values = Vec::new();
    let mut v = start;
    while v <= end {
        values.push(if normalize_seven_to_zero && v == 7 {
            0
        } else {
            v
        });
        match v.checked_add(step) {
            Some(next) => v = next,
            None => break,
        }
    }
    (!values.is_empty()).then_some(values)
}

fn parse_field(
    expr: &str,
    min: u32,
    max: u32,
    normalize_seven_to_zero: bool,
) -> Option<BTreeSet<u32>> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut set = BTreeSet::new();
    for part in trimmed.split(',') {
        let values = parse_field_part(part.trim(), min, max, normalize_seven_to_zero)?;
        set.extend(values);
    }
    (!set.is_empty()).then_some(set)
}

/// Parses a standard 5-field cron expression (`minute hour day-of-month month day-of-week`).
pub fn parse_cron_expression(expression: &str) -> Option<ParsedCron> {
    let fields: Vec<&str> = expression.split_whitespace().collect();
    let &[minute, hour, day_of_month, month, day_of_week] = fields.as_slice() else {
        return None;
    };
    let minutes = parse_field(minute, 0, 59, false)?;
    let hours = parse_field(hour, 0, 23, false)?;
    let days_of_month = parse_field(day_of_month, 1, 31, false)?;
    let months = parse_field(month, 1, 12, false)?;
    let days_of_week = parse_field(day_of_week, 0, 7, true)?;

    Some(ParsedCron {
        minutes,
        hours,
        days_of_month,
        months,
        days_of_week,
        dom_wildcard: day_of_month == "*",
        dow_wildcard: day_of_week == "*",
    })
}

/// Reason a `ScheduleTrigger` is rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum ScheduleError {
    #[error("Choose an interval between five minutes and 30 days.")]
    Interval,
    #[error("Cron schedule must be a valid 5-field cron expression (minute hour dom month dow).")]
    Cron,
    #[error("Leave at least five minutes between scheduled times.")]
    TooFrequent,
    #[error("Schedule trigger requires scheduleKind 'interval' or 'cron'.")]
    Kind,
}

impl IntoDomainError for ScheduleError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_SCHEDULE,
            self.to_string(),
        )
    }
}

/// Validates a `ScheduleTrigger` (both interval bounds and 5-field cron syntax).
pub fn validate_schedule_trigger(trigger: &ScheduleTrigger) -> Result<(), ScheduleError> {
    match trigger.schedule_kind.as_str() {
        "interval" => {
            if !trigger.interval_ms.is_some_and(|ms| {
                (MIN_SCHEDULE_INTERVAL_MS..=MAX_SCHEDULE_INTERVAL_MS).contains(&ms)
            }) {
                return Err(ScheduleError::Interval);
            }
            Ok(())
        }
        "cron" => {
            let trimmed = trigger.cron.trim();
            if trimmed.len() < 9 || trimmed.len() > 120 {
                return Err(ScheduleError::Cron);
            }
            let parsed = parse_cron_expression(trimmed).ok_or(ScheduleError::Cron)?;
            if too_frequent(&parsed) {
                return Err(ScheduleError::TooFrequent);
            }
            Ok(())
        }
        _ => Err(ScheduleError::Kind),
    }
}

fn too_frequent(parsed: &ParsedCron) -> bool {
    let minutes = &parsed.minutes;
    if minutes
        .iter()
        .zip(minutes.iter().skip(1))
        .any(|(a, b)| b - a < 5)
    {
        return true;
    }
    let (Some(first), Some(last)) = (minutes.first(), minutes.last()) else {
        return false;
    };
    if 60 + first - last >= 5 {
        return false;
    }
    let hours = &parsed.hours;
    if hours.iter().any(|hour| hours.contains(&(hour + 1))) {
        return true;
    }
    if !hours.contains(&23) || !hours.contains(&0) {
        return false;
    }
    // Only midnight can still violate the floor. A Gregorian cycle covers every
    // combination of month length, leap year and weekday, including its last edge.
    let matches = |days| {
        let (_, month, dom) = civil_from_days(days);
        parsed.months.contains(&month) && matches_day(parsed, dom, dow_from_days(days))
    };
    (0..146_097).any(|day| matches(day) && matches(day + 1))
}

fn matches_day(parsed: &ParsedCron, dom: u32, dow: u32) -> bool {
    let dom_match = parsed.days_of_month.contains(&dom);
    let dow_match = parsed.days_of_week.contains(&dow);
    if parsed.dom_wildcard && parsed.dow_wildcard {
        return true;
    }
    if parsed.dom_wildcard {
        return dow_match;
    }
    if parsed.dow_wildcard {
        return dom_match;
    }
    // Standard Vixie cron semantics: when both dom and dow are restricted, either may match.
    dom_match || dow_match
}

/// Howard Hinnant's algorithm: converts days since 1970-01-01 to `(year, month 1..=12, day 1..=31)`.
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the algorithm yields month 1..=12 and day 1..=31"
    )]
    let (month, day) = (m as u32, d as u32);
    (year, month, day)
}

/// Howard Hinnant's algorithm: converts `(year, month 1..=12, day 1..=31)` to days since 1970-01-01.
pub fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Day of week from days since 1970-01-01 (Thursday = 4), returning `0 = Sunday ..= 6 = Saturday`.
#[expect(clippy::cast_possible_truncation, reason = "rem_euclid(7) is in 0..=6")]
fn dow_from_days(days: i64) -> u32 {
    (days + 4).rem_euclid(7) as u32
}

/// Coalesce downtime without walking every missed occurrence.
pub(crate) fn latest_due_at(trigger: &ScheduleTrigger, first: i64, now: i64) -> i64 {
    if let Some(interval) = trigger.interval_ms.filter(|&ms| ms > 0)
        && trigger.schedule_kind == "interval"
    {
        return now - now.saturating_sub(first) % interval;
    }
    let Some(parsed) = parse_cron_expression(&trigger.cron) else {
        return first;
    };
    let today = now.div_euclid(86_400_000);
    for days in (first.div_euclid(86_400_000)..=today).rev() {
        let (_, month, dom) = civil_from_days(days);
        if !parsed.months.contains(&month) || !matches_day(&parsed, dom, dow_from_days(days)) {
            continue;
        }
        for &hour in parsed.hours.iter().rev() {
            for &minute in parsed.minutes.iter().rev() {
                let at = days * 1_440 + i64::from(hour * 60 + minute);
                if at <= now.div_euclid(60_000) {
                    return first.max(at.saturating_mul(60_000));
                }
            }
        }
    }
    first
}

/// Computes the next UTC epoch millisecond strictly after `after_ms` when `trigger` should fire.
/// Returns `None` if a cron expression has no matching calendar date within 4 years.
pub fn compute_next_schedule_at(trigger: &ScheduleTrigger, after_ms: UnixMs) -> Option<UnixMs> {
    if trigger.schedule_kind == "interval" {
        let interval = trigger.interval_ms.unwrap_or(60_000);
        return after_ms.0.checked_add(interval).map(UnixMs);
    }
    let parsed = parse_cron_expression(&trigger.cron)?;

    // Start at the next whole UTC minute strictly after `after_ms`.
    let start_minute_ms = after_ms
        .0
        .div_euclid(60_000)
        .checked_mul(60_000)?
        .checked_add(60_000)?;
    let mut total_minutes = start_minute_ms.div_euclid(60_000);
    let (start_year, _, _) = civil_from_days(total_minutes.div_euclid(1_440));
    let max_year = start_year + 4;

    loop {
        let days = total_minutes.div_euclid(1_440);
        #[expect(
            clippy::cast_possible_truncation,
            reason = "rem_euclid(1_440) is in 0..1440"
        )]
        let minute_of_day = total_minutes.rem_euclid(1_440) as u32;
        let (year, month, dom) = civil_from_days(days);
        if year > max_year {
            return None;
        }
        if !parsed.months.contains(&month) {
            let (next_year, next_month) = if month == 12 {
                (year + 1, 1)
            } else {
                (year, month + 1)
            };
            total_minutes = days_from_civil(next_year, next_month, 1) * 1_440;
            continue;
        }

        let dow = dow_from_days(days);
        if !matches_day(&parsed, dom, dow) {
            total_minutes = (days + 1) * 1_440;
            continue;
        }

        let hour = minute_of_day / 60;
        if !parsed.hours.contains(&hour) {
            total_minutes = days * 1_440 + i64::from(hour + 1) * 60;
            continue;
        }

        let minute = minute_of_day % 60;
        if !parsed.minutes.contains(&minute) {
            total_minutes += 1;
            continue;
        }

        return total_minutes.checked_mul(60_000).map(UnixMs);
    }
}

/// Computes a deterministic FNV-1a stagger offset in milliseconds matching TS `computeStaggerOffsetMs`.
pub fn compute_stagger_offset_ms(routine_id: &RoutineId, poll_interval_ms: i64) -> i64 {
    let mut hash: u32 = 2_166_136_261;
    for unit in routine_id.as_str().encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16_777_619);
    }
    let max_window = poll_interval_ms.div_euclid(4);
    let max_window = max_window.min(15_000);
    if max_window <= 0 {
        return 0;
    }
    i64::from(hash) % max_window
}

/// Computes the initial `next_run_at` when a Routine is created, updated, or toggled.
pub fn initial_next_run_at(
    routine_id: &RoutineId,
    trigger: &RoutineTrigger,
    enabled: bool,
    now_ms: UnixMs,
) -> Option<UnixMs> {
    if !enabled {
        return None;
    }
    match trigger {
        RoutineTrigger::Schedule(sched) => compute_next_schedule_at(sched, now_ms),
        RoutineTrigger::Condition(cond) => {
            initial_condition_wake(routine_id, cond.poll_interval_ms, now_ms)
        }
        RoutineTrigger::Webhook(_) => None,
    }
}

pub(crate) fn initial_condition_wake(
    routine_id: &RoutineId,
    poll_interval_ms: i64,
    now: UnixMs,
) -> Option<UnixMs> {
    let poll = if poll_interval_ms >= MIN_ROUTINE_INTERVAL_MS {
        poll_interval_ms
    } else {
        DEFAULT_CONDITION_POLL_INTERVAL_MS
    };
    now.0
        .checked_add(compute_stagger_offset_ms(routine_id, poll))
        .map(UnixMs)
}

/// A permanent greeting uses UTC. The Routine row and proposal card show the same
/// trigger in the viewer's local time.
pub fn bot_proposal_label(trigger: &RoutineTrigger) -> String {
    if let RoutineTrigger::Schedule(schedule) = trigger
        && let Some(cron) = parse_cron_expression(&schedule.cron)
        && cron.dom_wildcard
        && cron.months.len() == 12
        && cron.minutes.len() == 1
        && cron.hours.len() == 1
        && let (Some(hour), Some(minute)) = (cron.hours.first(), cron.minutes.first())
    {
        let days = match cron.days_of_week.len() {
            7 => Some("Every day"),
            5 if cron.days_of_week.iter().copied().eq(1..=5) => Some("Weekdays"),
            1 if cron.days_of_week.contains(&1) => Some("Mondays"),
            _ => None,
        };
        if let Some(days) = days {
            return format!("{days} at {hour:02}:{minute:02} UTC");
        }
    }
    format_trigger_summary(trigger)
}

/// Formats a concise human-readable summary of a Routine trigger matching TS `formatTriggerSummary`.
pub fn format_trigger_summary(trigger: &RoutineTrigger) -> String {
    match trigger {
        RoutineTrigger::Schedule(sched) => {
            if sched.schedule_kind == "cron" && !sched.cron.is_empty() {
                let tz = if !sched.timezone.is_empty() && sched.timezone != "UTC" {
                    format!(" ({})", sched.timezone)
                } else {
                    " (UTC)".to_owned()
                };
                return format!("Cron {}{tz}", sched.cron);
            }
            let ms = sched.interval_ms.unwrap_or(3_600_000);
            if ms >= 86_400_000 && ms % 86_400_000 == 0 {
                let days = ms / 86_400_000;
                return if days == 1 {
                    "Every day".to_owned()
                } else {
                    format!("Every {days} days")
                };
            }
            if ms >= 3_600_000 && ms % 3_600_000 == 0 {
                let hours = ms / 3_600_000;
                return if hours == 1 {
                    "Every hour".to_owned()
                } else {
                    format!("Every {hours} hours")
                };
            }
            if ms >= 60_000 && ms % 60_000 == 0 {
                let minutes = ms / 60_000;
                return if minutes == 1 {
                    "Every minute".to_owned()
                } else {
                    format!("Every {minutes} min")
                };
            }
            // Whole seconds, rounding half up.
            let secs = (ms.saturating_add(500) / 1000).max(1);
            format!("Every {secs}s")
        }
        RoutineTrigger::Condition(cond) => {
            let op_label = match cond.operator.as_str() {
                "gt" => ">",
                "gte" => ">=",
                "lt" => "<",
                "lte" => "<=",
                "increased" => "+=",
                _ => "changed",
            };
            let source_label = match &cond.source {
                ConditionSource::Repository { metric, .. } => format!("repo {metric}"),
                ConditionSource::Removed => "condition".to_owned(),
            };
            if cond.operator == "changed" {
                format!("{source_label} changes")
            } else {
                let threshold = cond.threshold.unwrap_or_default();
                format!("{source_label} {op_label} {threshold}")
            }
        }
        RoutineTrigger::Webhook(wh) => {
            let hmac_note = if wh.has_hmac_secret {
                " · HMAC verified"
            } else {
                ""
            };
            let preview = if wh.masked_url.is_empty() {
                "Sealed inbound URL"
            } else {
                wh.masked_url.as_str()
            };
            format!("{preview}{hmac_note}")
        }
    }
}

#[cfg(test)]
mod tests {
    use sigo_types::time::{UnixMs, format_rfc3339_millis};

    use super::*;

    fn cron_trigger(expr: &str) -> ScheduleTrigger {
        ScheduleTrigger {
            schedule_kind: "cron".to_owned(),
            interval_ms: None,
            cron: expr.to_owned(),
            timezone: "UTC".to_owned(),
        }
    }

    #[test]
    fn parses_standard_cron_and_rejects_malformed_expressions() {
        let parsed = parse_cron_expression("*/15 9-17 * * 1-5").unwrap();
        assert_eq!(parsed.minutes, BTreeSet::from([0, 15, 30, 45]));
        assert_eq!(parsed.hours, (9..=17).collect());
        assert_eq!(parsed.days_of_week, BTreeSet::from([1, 2, 3, 4, 5]));
        assert!(parsed.dom_wildcard);
        assert!(!parsed.dow_wildcard);

        // Sunday = 7 normalizes to 0.
        let sun = parse_cron_expression("0 8 * * 7").unwrap();
        assert_eq!(sun.days_of_week, BTreeSet::from([0]));

        assert!(parse_cron_expression("0 8 * *").is_none());
        assert!(parse_cron_expression("60 * * * *").is_none());
        assert!(parse_cron_expression("*/0 * * * *").is_none());
        assert!(parse_cron_expression("10-5 * * * *").is_none());
    }

    #[test]
    fn computes_next_cron_utc_timestamps_including_leap_day() {
        // 2026-06-15T10:00:00Z = 1781517600000 ms (Monday, dow = 1).
        let after = UnixMs(days_from_civil(2026, 6, 15) * 86_400_000 + 10 * 3_600_000);
        let next = compute_next_schedule_at(&cron_trigger("30 10 * * *"), after).unwrap();
        assert_eq!(next, UnixMs(after.0 + 30 * 60_000));
        assert_eq!(format_rfc3339_millis(next), "2026-06-15T10:30:00.000Z");

        // Feb 29 rolls forward to leap year 2028-02-29T00:00:00Z.
        let feb29 = compute_next_schedule_at(&cron_trigger("0 0 29 2 *"), after).unwrap();
        assert_eq!(format_rfc3339_millis(feb29), "2028-02-29T00:00:00.000Z");

        // Invalid date Feb 31 never matches within 4 years.
        assert_eq!(
            compute_next_schedule_at(&cron_trigger("0 0 31 2 *"), after),
            None
        );
    }

    #[test]
    fn interval_schedule_and_stagger_offset_match_contract() {
        let sched = ScheduleTrigger {
            schedule_kind: "interval".to_owned(),
            interval_ms: Some(300_000),
            cron: String::new(),
            timezone: String::new(),
        };
        assert!(validate_schedule_trigger(&sched).is_ok());
        assert_eq!(
            compute_next_schedule_at(&sched, UnixMs(10_000)),
            Some(UnixMs(310_000))
        );

        let stagger = compute_stagger_offset_ms(&"rtn_abcdef012345".parse().unwrap(), 60_000);
        assert!((0..15_000).contains(&stagger));
        assert_eq!(
            stagger,
            compute_stagger_offset_ms(&"rtn_abcdef012345".parse().unwrap(), 60_000)
        );
    }
}

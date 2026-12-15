//! Strict RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`) timestamp parsing and formatting without extra crates.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::ReleaseError;

/// Returns the current Unix timestamp in seconds.
pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Parses a strict RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`, year 1970..=9999) into Unix seconds.
pub fn parse_rfc3339_utc(raw: &str) -> Result<u64, ReleaseError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'Z'
    {
        return Err(ReleaseError::InvalidTimestamp(raw.to_owned()));
    }

    let year = parse_digits(&bytes[0..4], raw)? as i64;
    let month = parse_digits(&bytes[5..7], raw)?;
    let day = parse_digits(&bytes[8..10], raw)?;
    let hour = parse_digits(&bytes[11..13], raw)? as u64;
    let minute = parse_digits(&bytes[14..16], raw)? as u64;
    let second = parse_digits(&bytes[17..19], raw)? as u64;

    if year < 1970
        || !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return Err(ReleaseError::InvalidTimestamp(raw.to_owned()));
    }

    let days = days_from_civil(year, month, day);
    if days < 0 {
        return Err(ReleaseError::InvalidTimestamp(raw.to_owned()));
    }
    Ok((days as u64) * 86_400 + hour * 3_600 + minute * 60 + second)
}

/// Formats Unix seconds as a strict RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn format_rfc3339_utc(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn parse_digits(slice: &[u8], full: &str) -> Result<u32, ReleaseError> {
    let mut value = 0u32;
    for &b in slice {
        if !b.is_ascii_digit() {
            return Err(ReleaseError::InvalidTimestamp(full.to_owned()));
        }
        value = value * 10 + u32::from(b - b'0');
    }
    Ok(value)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

// Howard Hinnant's civil calendar conversion relative to 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u64;
    let m = u64::from(month);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + u64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    (year, m as u32, d as u32)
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
        ] {
            assert!(parse_rfc3339_utc(bad).is_err(), "expected {bad:?} to fail");
        }
    }
}

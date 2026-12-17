//! RFC 3339 timestamp helpers shared by transcript and bridge parsers.

use sigo_types::time::{Clock, SystemClock, format_rfc3339_millis};

pub(crate) fn now_iso_utc() -> String {
    format_rfc3339_millis(SystemClock.now())
}

pub(crate) fn parse_iso_unix_ms(iso: &str) -> Option<i64> {
    // Parse RFC 3339 / ISO 8601 timestamps like `2026-12-15T10:20:30.123Z` or `...+08:00`.
    let bytes = iso.as_bytes();
    if bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b't')
    {
        return None;
    }
    let year: i64 = iso.get(0..4)?.parse().ok()?;
    let month: u32 = iso.get(5..7)?.parse().ok()?;
    let day: u32 = iso.get(8..10)?.parse().ok()?;
    let hour: i64 = iso.get(11..13)?.parse().ok()?;
    let minute: i64 = iso.get(14..16)?.parse().ok()?;
    let second: i64 = iso.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let rest = &iso[19..];
    let (frac_ms, tz_part) = if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        let digits = &after_dot[..digits_len];
        let mut ms_str = String::with_capacity(3);
        for ch in digits.chars().take(3) {
            ms_str.push(ch);
        }
        while ms_str.len() < 3 {
            ms_str.push('0');
        }
        let ms: i64 = ms_str.parse().ok()?;
        (ms, &after_dot[digits_len..])
    } else {
        (0, rest)
    };
    let tz_offset_secs: i64 = if tz_part == "Z" || tz_part == "z" {
        0
    } else if tz_part.len() == 6 && (tz_part.starts_with('+') || tz_part.starts_with('-')) {
        let sign = if tz_part.starts_with('+') { 1 } else { -1 };
        let th: i64 = tz_part.get(1..3)?.parse().ok()?;
        let tm: i64 = tz_part.get(4..6)?.parse().ok()?;
        sign * (th * 3600 + tm * 60)
    } else {
        return None;
    };
    // Howard Hinnant days_from_civil.
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = u64::from(month);
    let d = u64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;
    let total_secs = days * 86_400 + hour * 3600 + minute * 60 + second - tz_offset_secs;
    Some(total_secs * 1000 + frac_ms)
}

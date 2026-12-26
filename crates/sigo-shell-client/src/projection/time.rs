/// Parses `AccountEnvironment.last_seen_at` (which Service may serialize as Unix milliseconds
/// integer, numeric string, or ISO-8601 string) into Unix milliseconds when representable.
#[must_use]
pub fn parse_last_seen_at_ms(value: Option<&serde_json::Value>) -> Option<i64> {
    let val = value?;
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(n) = val.as_u64() {
        return i64::try_from(n).ok();
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if let Ok(parsed) = trimmed.parse::<i64>() {
            return Some(parsed);
        }
        return parse_iso8601_utc_ms(trimmed);
    }
    None
}

/// Minimal dependency-free RFC-3339 UTC parser (`YYYY-MM-DDTHH:MM:SS[.sss]Z`) returning Unix ms.
fn parse_iso8601_utc_ms(raw: &str) -> Option<i64> {
    let stripped = raw.strip_suffix('Z')?;
    let (date_part, time_part) = stripped.split_once('T')?;
    let mut date_iter = date_part.split('-');
    let year: i64 = date_iter.next()?.parse().ok()?;
    let month: u32 = date_iter.next()?.parse().ok()?;
    let day: u32 = date_iter.next()?.parse().ok()?;
    if date_iter.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (hms, frac) = match time_part.split_once('.') {
        Some((h, f)) => (h, Some(f)),
        None => (time_part, None),
    };
    let mut time_iter = hms.split(':');
    let hour: i64 = time_iter.next()?.parse().ok()?;
    let minute: i64 = time_iter.next()?.parse().ok()?;
    let second: i64 = time_iter.next()?.parse().ok()?;
    if time_iter.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    let millis: i64 = match frac {
        None | Some("") => 0,
        Some(f) => {
            let digits: String = f.chars().take(3).collect();
            let mut val: i64 = digits.parse().ok()?;
            for _ in digits.len()..3 {
                val *= 10;
            }
            val
        }
    };

    // Howard Hinnant's civil-from-days inverse algorithm for days since 1970-01-01.
    let adjusted_year = if month <= 2 { year - 1 } else { year };
    let era = adjusted_year.div_euclid(400);
    let yoe = adjusted_year - era * 400;
    let m_adj = i64::from(if month > 2 { month - 3 } else { month + 9 });
    let doy = (153 * m_adj + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hour * 3_600 + minute * 60 + second;
    secs.checked_mul(1_000)?.checked_add(millis)
}

//! Wall-clock timestamps, a replaceable clock, and the workspace's only RFC 3339 codec.
//!
//! Measure elapsed time with `std::time::Instant` or `tokio::time::Instant` instead.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(feature = "test-support")]
use std::sync::atomic::{AtomicI64, Ordering};

const MS_PER_SEC: i64 = 1_000;
const SECS_PER_DAY: i64 = 86_400;

/// A core that is back within this time was never missed: no client says a word about it.
pub const CORE_GONE_GRACE: Duration = Duration::from_secs(3);

/// Milliseconds since the Unix epoch, as stored in SQLite and exchanged over Protobuf and JSON.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(transparent)
)]
pub struct UnixMs(pub i64);

impl UnixMs {
    pub const fn from_secs(secs: i64) -> Self {
        Self(secs.saturating_mul(MS_PER_SEC))
    }

    /// Whole seconds since the epoch, rounded down.
    pub const fn as_secs(self) -> i64 {
        self.0.div_euclid(MS_PER_SEC)
    }

    #[must_use]
    pub fn saturating_add(self, duration: Duration) -> Self {
        // `Duration` can exceed `i64` milliseconds, so clamp after adding in `i128`.
        let ms = i128::from(self.0).saturating_add_unsigned(duration.as_millis());
        Self(i64::try_from(ms).unwrap_or(i64::MAX))
    }

    #[must_use]
    pub fn saturating_sub(self, duration: Duration) -> Self {
        let ms = i128::from(self.0).saturating_sub_unsigned(duration.as_millis());
        Self(i64::try_from(ms).unwrap_or(i64::MIN))
    }

    /// Time elapsed since `earlier`, or zero if `earlier` is later.
    pub fn saturating_duration_since(self, earlier: Self) -> Duration {
        if self <= earlier {
            return Duration::ZERO;
        }
        Duration::from_millis(self.0.abs_diff(earlier.0))
    }
}

fn duration_ms(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

/// Source of wall-clock time. Inject it wherever a decision depends on the current time.
pub trait Clock: Send + Sync {
    fn now(&self) -> UnixMs;
}

/// The operating system's wall clock.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> UnixMs {
        match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(since_epoch) => UnixMs(duration_ms(since_epoch)),
            Err(before_epoch) => UnixMs(-duration_ms(before_epoch.duration())),
        }
    }
}

/// Lock-free clock that moves only when a test tells it to.
#[cfg(feature = "test-support")]
#[derive(Debug)]
pub struct FakeClock(AtomicI64);

#[cfg(feature = "test-support")]
impl FakeClock {
    pub const fn new(now: UnixMs) -> Self {
        Self(AtomicI64::new(now.0))
    }

    pub fn set(&self, now: UnixMs) {
        self.0.store(now.0, Ordering::SeqCst);
    }

    /// Moves the clock forward, wrapping past `i64::MAX` milliseconds.
    pub fn advance(&self, duration: Duration) {
        self.0.fetch_add(duration_ms(duration), Ordering::SeqCst);
    }
}

#[cfg(feature = "test-support")]
impl Clock for FakeClock {
    fn now(&self) -> UnixMs {
        UnixMs(self.0.load(Ordering::SeqCst))
    }
}

/// The input is not a valid RFC 3339 timestamp.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("invalid RFC 3339 timestamp")]
pub struct Rfc3339Error;

/// Formats as `YYYY-MM-DDTHH:MM:SS.mmmZ`, matching JavaScript's `Date.prototype.toISOString`.
///
/// RFC 3339 covers years 0000 to 9999. Other years still format, but do not parse back.
pub fn format_rfc3339_millis(time: UnixMs) -> String {
    let millis = time.0.rem_euclid(MS_PER_SEC);
    format!("{}.{millis:03}Z", format_date_time(time))
}

/// Formats as `YYYY-MM-DDTHH:MM:SSZ`, dropping the fraction of a second.
pub fn format_rfc3339_secs(time: UnixMs) -> String {
    format!("{}Z", format_date_time(time))
}

fn format_date_time(time: UnixMs) -> String {
    let secs = time.as_secs();
    let (year, month, day) = civil_from_days(secs.div_euclid(SECS_PER_DAY));
    let sec_of_day = secs.rem_euclid(SECS_PER_DAY);
    let (hour, minute, second) = (sec_of_day / 3_600, sec_of_day % 3_600 / 60, sec_of_day % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}")
}

/// Parses an RFC 3339 timestamp and normalizes it to UTC.
///
/// Digits past the millisecond are dropped, and a leap second (`:60`) maps to the next second.
/// Callers that require one canonical spelling should compare the input with the formatted result.
pub fn parse_rfc3339(input: &str) -> Result<UnixMs, Rfc3339Error> {
    parse_bytes(input.as_bytes()).ok_or(Rfc3339Error)
}

fn parse_bytes(input: &[u8]) -> Option<UnixMs> {
    let (date_time, rest) = input.split_first_chunk::<19>()?;
    let &[
        y0,
        y1,
        y2,
        y3,
        b'-',
        mo0,
        mo1,
        b'-',
        d0,
        d1,
        b'T' | b't' | b' ',
        h0,
        h1,
        b':',
        mi0,
        mi1,
        b':',
        s0,
        s1,
    ] = date_time
    else {
        return None;
    };
    let year = digits(&[y0, y1, y2, y3])?;
    let month = digits(&[mo0, mo1])?;
    let day = digits(&[d0, d1])?;
    let hour = digits(&[h0, h1])?;
    let minute = digits(&[mi0, mi1])?;
    let second = digits(&[s0, s1])?;
    if !(1..=12).contains(&month)
        || !(1..=days_in_month(year, month)).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    let (millis, zone) = match rest.strip_prefix(b".") {
        Some(fraction) => split_fraction(fraction)?,
        None => (0, rest),
    };
    let secs =
        days_from_civil(year, month, day) * SECS_PER_DAY + hour * 3_600 + minute * 60 + second
            - offset_secs(zone)?;
    Some(UnixMs(secs * MS_PER_SEC + millis))
}

/// Splits the digits after the decimal point into milliseconds and the remaining zone.
fn split_fraction(fraction: &[u8]) -> Option<(i64, &[u8])> {
    let len = fraction.iter().take_while(|b| b.is_ascii_digit()).count();
    if len == 0 {
        return None;
    }
    let (fraction, zone) = fraction.split_at(len);
    let millis = (0..3).fold(0, |ms, index| {
        ms * 10 + fraction.get(index).map_or(0, |b| i64::from(b - b'0'))
    });
    Some((millis, zone))
}

fn offset_secs(zone: &[u8]) -> Option<i64> {
    let (sign, hour, minute) = match zone {
        b"Z" | b"z" => return Some(0),
        [b'+', h1, h2, b':', m1, m2] => (1, digits(&[*h1, *h2])?, digits(&[*m1, *m2])?),
        [b'-', h1, h2, b':', m1, m2] => (-1, digits(&[*h1, *h2])?, digits(&[*m1, *m2])?),
        _ => return None,
    };
    (hour <= 23 && minute <= 59).then_some(sign * (hour * 3_600 + minute * 60))
}

fn digits(bytes: &[u8]) -> Option<i64> {
    bytes.iter().try_fold(0, |value, b| {
        b.is_ascii_digit().then(|| value * 10 + i64::from(b - b'0'))
    })
}

fn days_in_month(year: i64, month: i64) -> i64 {
    let is_leap_year = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    match month {
        2 if is_leap_year => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// Howard Hinnant's proleptic Gregorian conversions, relative to 1970-01-01.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = (shifted_month + 2) % 12 + 1;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

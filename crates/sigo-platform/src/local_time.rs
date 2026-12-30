//! Calendar days in the machine's time zone.

use std::mem::MaybeUninit;

use sigo_types::time::UnixMs;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalDate {
    pub year: i32,
    /// 1 to 12.
    pub month: i32,
    /// 1 to 31.
    pub day: i32,
}

/// `None` when the platform cannot represent `time`.
pub fn local_date(time: UnixMs) -> Option<LocalDate> {
    let local = local_fields(time)?;
    Some(LocalDate {
        year: local.tm_year.checked_add(1900)?,
        month: local.tm_mon + 1,
        day: local.tm_mday,
    })
}

/// Start of the local day after the one that contains `time`. `None` when the platform cannot
/// represent it.
pub fn next_local_midnight(time: UnixMs) -> Option<UnixMs> {
    let mut local = local_fields(time)?;
    local.tm_mday += 1;
    local.tm_hour = 0;
    local.tm_min = 0;
    local.tm_sec = 0;
    // The next day may have a different UTC offset.
    local.tm_isdst = -1;
    // SAFETY: `local` is an initialized `tm`; `mktime` normalizes a day past the end of the month.
    let seconds = unsafe { libc::mktime(&raw mut local) };
    let midnight = UnixMs::from_secs(seconds);
    // `mktime` reports failure as -1.
    (midnight > time).then_some(midnight)
}

fn local_fields(time: UnixMs) -> Option<libc::tm> {
    let seconds = time.as_secs();
    let mut local = MaybeUninit::<libc::tm>::zeroed();
    // SAFETY: `seconds` is readable and `local` is writable.
    let result = unsafe { libc::localtime_r(&raw const seconds, local.as_mut_ptr()) };
    if result.is_null() {
        return None;
    }
    // SAFETY: `localtime_r` succeeded, so it filled `local`.
    Some(unsafe { local.assume_init() })
}

/// Local calendar and wall time including the instant's offset, even across DST changes.
pub fn local_timestamp(time: UnixMs) -> Option<String> {
    let t = local_fields(time)?;
    let offset = t.tm_gmtoff;
    let minutes = offset.unsigned_abs() / 60;
    Some(format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02} UTC{}{:02}:{:02}",
        t.tm_year.checked_add(1900)?,
        t.tm_mon + 1,
        t.tm_mday,
        t.tm_hour,
        t.tm_min,
        t.tm_sec,
        if offset < 0 { "-" } else { "+" },
        minutes / 60,
        minutes % 60
    ))
}

#![cfg(unix)]

use std::env;
use std::process::Command;

use sigo_platform::local_time::{LocalDate, local_date, next_local_midnight};
use sigo_types::time::UnixMs;

const CHILD: &str = "SIGO_PLATFORM_TEST_LOCAL_TIME";

/// Child-process half of [`days_follow_the_time_zone`], which sets the zone to New York.
#[test]
fn new_york_days() {
    if env::var_os(CHILD).is_none() {
        return;
    }
    let date = |year, month, day| Some(LocalDate { year, month, day });

    // 2026-03-08T04:30:00Z is still March 7 in New York (UTC-5).
    let evening = UnixMs::from_secs(1_772_944_200);
    assert_eq!(local_date(evening), date(2026, 3, 7));
    let spring_forward = UnixMs::from_secs(1_772_946_000); // 2026-03-08T05:00:00Z
    assert_eq!(next_local_midnight(evening), Some(spring_forward));
    assert_eq!(local_date(spring_forward), date(2026, 3, 8));

    // That day has 23 hours, and the next midnight is at UTC-4: 2026-03-09T04:00:00Z.
    assert_eq!(
        next_local_midnight(spring_forward),
        Some(UnixMs::from_secs(1_773_028_800))
    );

    // December 31 rolls over to the next year: 2026-12-31T17:00:00Z to 2027-01-01T05:00:00Z.
    assert_eq!(
        next_local_midnight(UnixMs::from_secs(1_798_736_400)),
        Some(UnixMs::from_secs(1_798_779_600))
    );
}

#[test]
fn days_follow_the_time_zone() {
    let output = Command::new(env::current_exe().unwrap())
        .args(["--exact", "new_york_days"])
        // The New York rules spelled out, because a minimal system has no time zone database.
        .env("TZ", "EST5EDT,M3.2.0,M11.1.0")
        .env(CHILD, "1")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
}

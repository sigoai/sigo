//! ADR-0068 startup health record, classified exit codes, exponential backoff, and monotonic versions.

use sigo_types::time::{Clock, SystemClock};
use std::cmp::Ordering;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::Duration;
use tokio::sync::watch;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Owner-only JSON record of the managed Host daemon's latest startup outcome (ADR-0068).
pub const STARTUP_HEALTH_FILE: &str = "daemon-health.json";

/// Default first retry interval matching launchd's throttle (10 s).
pub const DEFAULT_FIRST_RETRY_MS: u64 = 10_000;

/// Default maximum retry interval (5 min).
pub const DEFAULT_MAX_RETRY_MS: u64 = 300_000;

/// Startup health record persisted at `<state_dir>/daemon-health.json` with mode `0600`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum StartupHealth {
    Serving {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        version: String,
        since: i64,
    },
    Failed {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        version: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        message: String,
        #[serde(rename = "consecutiveFailures")]
        consecutive_failures: u32,
        #[serde(rename = "firstFailureAt")]
        first_failure_at: i64,
        #[serde(rename = "lastFailureAt")]
        last_failure_at: i64,
    },
}

/// Classified daemon lifecycle exit categories (ADR-0068).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonExitClass {
    /// Clean stop (`SIGTERM`/`SIGINT`): exit code `0` so launchd/systemd do NOT restart.
    CleanShutdown,
    /// Restartable startup/runtime failure: exit code `1` after backoff in managed mode.
    RestartableFailure,
    /// Another daemon already holds the single-instance lock: exit code `1`, health file untouched.
    AlreadyRunning,
    /// Invalid configuration or CLI usage: exit code `2`, health file untouched.
    UsageError,
}

impl DaemonExitClass {
    pub const fn exit_code(self) -> i32 {
        match self {
            Self::CleanShutdown => 0,
            Self::RestartableFailure | Self::AlreadyRunning => 1,
            Self::UsageError => 2,
        }
    }
}

/// Reads `<state_dir>/daemon-health.json`, returning `Ok(None)` if absent or malformed.
pub fn read_startup_health(state_dir: &Path) -> std::io::Result<Option<StartupHealth>> {
    let path = state_dir.join(STARTUP_HEALTH_FILE);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    match serde_json::from_str::<StartupHealth>(&raw) {
        Ok(health) => {
            let valid = match &health {
                StartupHealth::Serving {
                    schema_version,
                    version,
                    since,
                } => *schema_version == 1 && version.len() <= 64 && *since >= 0,
                StartupHealth::Failed {
                    schema_version,
                    version,
                    message,
                    consecutive_failures,
                    first_failure_at,
                    last_failure_at,
                    ..
                } => {
                    *schema_version == 1
                        && version.len() <= 64
                        && message.len() <= 2_000
                        && *consecutive_failures >= 1
                        && *first_failure_at >= 0
                        && *last_failure_at >= 0
                }
            };
            Ok(valid.then_some(health))
        }
        Err(_) => Ok(None),
    }
}

fn write_startup_health(state_dir: &Path, health: &StartupHealth) -> std::io::Result<()> {
    let target = state_dir.join(STARTUP_HEALTH_FILE);
    let staged = state_dir.join(format!("{STARTUP_HEALTH_FILE}.{}.tmp", Uuid::new_v4()));
    let encoded = serde_json::to_string(health)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let write_result = (|| -> std::io::Result<()> {
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&staged, &target)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    write_result
}

/// Records that the managed Host daemon is serving, clearing any prior failure streak.
pub fn record_startup_serving(state_dir: &Path, version: &str, now_ms: i64) -> std::io::Result<()> {
    let health = StartupHealth::Serving {
        schema_version: 1,
        version: truncate_chars(version, 64),
        since: now_ms.max(0),
    };
    write_startup_health(state_dir, &health)
}

/// Records a managed startup failure, incrementing the consecutive failure streak.
pub fn record_startup_failure(
    state_dir: &Path,
    version: &str,
    code: Option<&str>,
    message: &str,
    now_ms: i64,
) -> std::io::Result<StartupHealth> {
    let previous = read_startup_health(state_dir).ok().flatten();
    let (prev_count, first_at) = match previous {
        Some(StartupHealth::Failed {
            consecutive_failures,
            first_failure_at,
            ..
        }) => (consecutive_failures, first_failure_at),
        _ => (0, now_ms.max(0)),
    };
    let failure = StartupHealth::Failed {
        schema_version: 1,
        version: truncate_chars(version, 64),
        code: code.map(|c| truncate_chars(c, 64)),
        message: truncate_chars(message, 2_000),
        consecutive_failures: prev_count.saturating_add(1),
        first_failure_at: first_at,
        last_failure_at: now_ms.max(0),
    };
    write_startup_health(state_dir, &failure)?;
    Ok(failure)
}

/// Computes the extra backoff delay a managed daemon sleeps before exiting on consecutive failures.
///
/// The first failure exits immediately (`0 ms`), allowing the service manager's fixed throttle
/// to retry promptly; subsequent failures grow exponentially from `base_ms` (default 10 s)
/// up to `max_ms` (default 5 min).
pub fn startup_retry_delay_ms_with_bounds(
    consecutive_failures: u32,
    base_ms: u64,
    max_ms: u64,
) -> u64 {
    if consecutive_failures <= 1 || base_ms == 0 || max_ms <= base_ms {
        return 0;
    }
    let exponent = (consecutive_failures - 1).min(16);
    let scaled = base_ms.saturating_mul(1u64 << exponent);
    scaled.min(max_ms).saturating_sub(base_ms)
}

/// Computes backoff delay using defaults (10 s .. 5 min), honoring optional operational overrides
/// `SIGO_DAEMON_RETRY_BASE_MS` and `SIGO_DAEMON_RETRY_MAX_MS`.
pub fn startup_retry_delay_ms(consecutive_failures: u32) -> u64 {
    let base = std::env::var("SIGO_DAEMON_RETRY_BASE_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_FIRST_RETRY_MS);
    let max = std::env::var("SIGO_DAEMON_RETRY_MAX_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v >= base)
        .unwrap_or(DEFAULT_MAX_RETRY_MS.max(base));
    startup_retry_delay_ms_with_bounds(consecutive_failures, base, max)
}

/// Records a managed startup failure and waits the ADR-0068 exponential backoff delay
/// (interruptible immediately by `shutdown`).
pub async fn record_failure_and_backoff(
    state_dir: &Path,
    version: &str,
    code: &str,
    message: &str,
    mut shutdown: watch::Receiver<bool>,
    on_backoff: impl FnOnce(u32, u64),
) {
    let Ok(StartupHealth::Failed {
        consecutive_failures,
        ..
    }) = record_startup_failure(state_dir, version, Some(code), message, SystemClock.now().0)
    else {
        return;
    };
    let wait_ms = startup_retry_delay_ms(consecutive_failures);
    if wait_ms == 0 {
        return;
    }
    on_backoff(consecutive_failures, wait_ms);
    let _ = tokio::time::timeout(Duration::from_millis(wait_ms), shutdown.wait_for(|&v| v)).await;
}

/// Strictly validated semantic version (`major.minor.patch`) for monotonic runtime convergence (ADR-0068).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RuntimeVersion {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl RuntimeVersion {
    pub fn parse(raw: &str) -> Option<Self> {
        let mut parts = raw.split('.');
        let major = parse_component(parts.next()?)?;
        let minor = parse_component(parts.next()?)?;
        let patch = parse_component(parts.next()?)?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            patch,
        })
    }

    /// Returns `true` if `candidate` is strictly older than `current` (a forbidden downgrade).
    pub fn is_downgrade(candidate: Self, current: Self) -> bool {
        candidate < current
    }
}

impl Ord for RuntimeVersion {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch))
    }
}

impl PartialOrd for RuntimeVersion {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_component(part: &str) -> Option<u32> {
    if part.is_empty() || part.len() > 9 {
        return None;
    }
    if part.len() > 1 && part.starts_with('0') {
        return None;
    }
    if !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    part.parse::<u32>().ok()
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn health_file_tracks_failure_streak_and_resets_on_serving() {
        let dir = temp_dir("sigo-health");

        assert_eq!(read_startup_health(&dir).unwrap(), None);

        let f1 =
            record_startup_failure(&dir, "0.1.0", Some("store_corrupt"), "corrupt", 1000).unwrap();
        assert!(matches!(
            f1,
            StartupHealth::Failed {
                consecutive_failures: 1,
                first_failure_at: 1000,
                last_failure_at: 1000,
                ..
            }
        ));

        let f2 =
            record_startup_failure(&dir, "0.1.0", Some("store_corrupt"), "corrupt", 5000).unwrap();
        assert!(matches!(
            f2,
            StartupHealth::Failed {
                consecutive_failures: 2,
                first_failure_at: 1000,
                last_failure_at: 5000,
                ..
            }
        ));

        #[cfg(unix)]
        {
            let mode = fs::metadata(dir.join(STARTUP_HEALTH_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        record_startup_serving(&dir, "0.1.0", 9000).unwrap();
        assert!(matches!(
            read_startup_health(&dir).unwrap(),
            Some(StartupHealth::Serving { since: 9000, .. })
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exponential_backoff_matches_adr_0068() {
        assert_eq!(
            startup_retry_delay_ms_with_bounds(1, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            0
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(2, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            10_000
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(3, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            30_000
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(4, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            70_000
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(5, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            150_000
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(6, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            290_000
        );
        assert_eq!(
            startup_retry_delay_ms_with_bounds(20, DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS),
            290_000
        );
    }

    #[test]
    fn runtime_version_monotonic_comparison_rejects_downgrades() {
        let v1 = RuntimeVersion::parse("0.1.7").unwrap();
        let v2 = RuntimeVersion::parse("0.1.10").unwrap();
        let v3 = RuntimeVersion::parse("1.0.0").unwrap();
        assert!(v1 < v2);
        assert!(v2 < v3);
        assert!(RuntimeVersion::is_downgrade(v1, v2));
        assert!(!RuntimeVersion::is_downgrade(v2, v2));
        assert!(!RuntimeVersion::is_downgrade(v3, v2));

        assert!(RuntimeVersion::parse("01.0.0").is_none());
        assert!(RuntimeVersion::parse("1.2").is_none());
        assert!(RuntimeVersion::parse("1.2.3-rc1").is_none());
    }
}

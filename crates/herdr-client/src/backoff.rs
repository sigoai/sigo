//! Exponential reconnect backoff with bounded jitter matching `packages/hc-rpc/src/backoff.ts`.

use std::time::Duration;

pub const DEFAULT_RECONNECT_BASE_DELAY: Duration = Duration::from_secs(1);
pub const DEFAULT_RECONNECT_MAX_DELAY: Duration = Duration::from_secs(30);
pub const DEFAULT_RECONNECT_JITTER_RATIO: f64 = 0.25;

/// Exponential backoff configuration for reconnecting to `herdr-core`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReconnectBackoff {
    pub base_delay: Duration,
    pub max_delay: Duration,
    /// Jitter ratio in `0.0..=1.0`; resulting delay falls in `[capped * (1 - ratio), capped]`.
    pub jitter_ratio: f64,
}

impl Default for ReconnectBackoff {
    fn default() -> Self {
        Self {
            base_delay: DEFAULT_RECONNECT_BASE_DELAY,
            max_delay: DEFAULT_RECONNECT_MAX_DELAY,
            jitter_ratio: DEFAULT_RECONNECT_JITTER_RATIO,
        }
    }
}

impl ReconnectBackoff {
    /// Compute the delay for 0-indexed `attempt` using an injectable `sample` in `0.0..=1.0`.
    pub fn delay_with_sample(&self, attempt: u32, sample: f64) -> Duration {
        let base_ms = f64::from(saturating_ms(self.base_delay).max(1));
        let max_ms = f64::from(saturating_ms(self.max_delay)).max(base_ms);
        let ratio = self.jitter_ratio.clamp(0.0, 1.0);
        let exp = attempt.min(30);
        let capped = (base_ms * f64::from(1u32 << exp)).min(max_ms);
        if ratio == 0.0 {
            return Duration::from_millis(clamped_whole_ms(capped, max_ms));
        }
        // A NaN sample takes the undelayed upper bound rather than the 1 ms floor.
        let s = if sample.is_nan() {
            1.0
        } else {
            sample.clamp(0.0, 1.0)
        };
        let lower = capped * (1.0 - ratio);
        Duration::from_millis(clamped_whole_ms(lower + s * (capped - lower), max_ms))
    }

    /// Compute the delay for 0-indexed `attempt` using a lightweight pseudo-random jitter sample
    /// derived from monotonic clock nanoseconds (no extra RNG crate required).
    pub fn delay(&self, attempt: u32) -> Duration {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.subsec_nanos());
        // Mix nanoseconds with attempt index so rapid consecutive calls spread across [0, 1].
        let mixed = nanos
            .wrapping_mul(2_654_435_761)
            .wrapping_add(attempt.wrapping_mul(1_013_904_223));
        let sample = f64::from(mixed) / f64::from(u32::MAX);
        self.delay_with_sample(attempt, sample)
    }
}

/// Whole milliseconds of `delay`, saturating at `u32::MAX` (about 49 days, far above any backoff cap)
/// so the value converts to `f64` without loss.
fn saturating_ms(delay: Duration) -> u32 {
    u32::try_from(delay.as_millis()).unwrap_or(u32::MAX)
}

/// Rounds `ms` to whole milliseconds inside `1..=max_ms`; NaN reads as the 1 ms floor.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is non-NaN and clamped to 1..=max_ms, and max_ms comes from a u32, so it is a positive integer that fits u64"
)]
fn clamped_whole_ms(ms: f64, max_ms: f64) -> u64 {
    if ms.is_nan() {
        return 1;
    }
    ms.round().clamp(1.0, max_ms.max(1.0)) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exponential_growth_caps_at_max_and_respects_jitter_bounds() {
        let backoff = ReconnectBackoff::default();
        // sample = 1.0 gives upper bound (capped)
        assert_eq!(
            backoff.delay_with_sample(0, 1.0),
            Duration::from_millis(1_000)
        );
        assert_eq!(
            backoff.delay_with_sample(1, 1.0),
            Duration::from_millis(2_000)
        );
        assert_eq!(
            backoff.delay_with_sample(2, 1.0),
            Duration::from_millis(4_000)
        );
        assert_eq!(
            backoff.delay_with_sample(5, 1.0),
            Duration::from_millis(30_000)
        );
        assert_eq!(
            backoff.delay_with_sample(20, 1.0),
            Duration::from_millis(30_000)
        );

        // sample = 0.0 gives lower bound (capped * 0.75)
        assert_eq!(
            backoff.delay_with_sample(0, 0.0),
            Duration::from_millis(750)
        );
        assert_eq!(
            backoff.delay_with_sample(5, 0.0),
            Duration::from_millis(22_500)
        );

        // sample = 0.5 gives midpoint
        assert_eq!(
            backoff.delay_with_sample(0, 0.5),
            Duration::from_millis(875)
        );
    }

    #[test]
    fn oversized_delays_saturate_instead_of_wrapping() {
        let backoff = ReconnectBackoff {
            base_delay: Duration::MAX,
            max_delay: Duration::MAX,
            jitter_ratio: 0.0,
        };
        assert_eq!(
            backoff.delay_with_sample(30, 1.0),
            Duration::from_millis(u64::from(u32::MAX))
        );
    }

    #[test]
    fn nan_sample_uses_the_capped_delay() {
        let backoff = ReconnectBackoff::default();
        assert_eq!(
            backoff.delay_with_sample(0, f64::NAN),
            Duration::from_millis(1_000)
        );
    }
}

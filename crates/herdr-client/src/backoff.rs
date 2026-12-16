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
        let base_ms = self.base_delay.as_millis().max(1) as f64;
        let max_ms = (self.max_delay.as_millis() as f64).max(base_ms);
        let ratio = self.jitter_ratio.clamp(0.0, 1.0);
        let exp = attempt.min(30);
        let capped = (base_ms * (1u64 << exp) as f64).min(max_ms);
        if ratio == 0.0 {
            return Duration::from_millis(capped.round().max(1.0) as u64);
        }
        let s = sample.clamp(0.0, 1.0);
        let lower = capped * (1.0 - ratio);
        let ms = (lower + s * (capped - lower)).round().clamp(1.0, max_ms) as u64;
        Duration::from_millis(ms)
    }

    /// Compute the delay for 0-indexed `attempt` using a lightweight pseudo-random jitter sample
    /// derived from monotonic clock nanoseconds (no extra RNG crate required).
    pub fn delay(&self, attempt: u32) -> Duration {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(0);
        // Mix nanoseconds with attempt index so rapid consecutive calls spread across [0, 1].
        let mixed = nanos
            .wrapping_mul(2_654_435_761)
            .wrapping_add(attempt.wrapping_mul(1_013_904_223));
        let sample = f64::from(mixed) / f64::from(u32::MAX);
        self.delay_with_sample(attempt, sample)
    }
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
}

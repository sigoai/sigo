//! Named lossy numeric conversions for pixel and scrollback math.
//!
//! Float-to-integer `as` casts saturate at the target bounds and map NaN to 0, which is the
//! clamp these UI paths want; each helper names that intent so call sites stay cast-free.

/// `value` as `f64`; scrollback row counts stay far below 2^53, where `f64` is still exact.
#[expect(
    clippy::cast_precision_loss,
    reason = "row counts stay below 2^53; above that only sub-row precision of a scroll position is lost"
)]
pub(crate) fn lossy_f64(value: u64) -> f64 {
    value as f64
}

/// `value` narrowed to `f32` for pixel geometry.
#[expect(
    clippy::cast_possible_truncation,
    reason = "callers pass pixel offsets and ratios well inside f32 range; out-of-range values become infinity"
)]
pub(crate) fn narrow_f32(value: f64) -> f32 {
    value as f32
}

/// `value` as `u16`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_u16(value: f32) -> u16 {
    value as u16
}

/// `value` as `u32`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_u32(value: f32) -> u32 {
    value as u32
}

/// `value` as `u64`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_u64(value: f64) -> u64 {
    value as u64
}

/// `value` as `isize`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_isize(value: f32) -> isize {
    value as isize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn float_to_int_conversions_saturate_and_zero_nan() {
        assert_eq!(saturating_u16(13.0), 13);
        assert_eq!(saturating_u16(1.0e9), u16::MAX);
        assert_eq!(saturating_u16(-4.0), 0);
        assert_eq!(saturating_u16(f32::NAN), 0);
        assert_eq!(saturating_u32(f32::INFINITY), u32::MAX);
        assert_eq!(saturating_u64(-1.0), 0);
        assert_eq!(saturating_u64(f64::MAX), u64::MAX);
        assert_eq!(saturating_isize(-1.0e30), isize::MIN);
        assert_eq!(saturating_isize(f32::NAN), 0);
    }

    #[test]
    fn lossy_float_conversions_keep_small_values_exact() {
        assert!((lossy_f64(1 << 52) - 4_503_599_627_370_496.0).abs() < f64::EPSILON);
        assert!((narrow_f32(0.5) - 0.5).abs() < f32::EPSILON);
        assert!(narrow_f32(f64::MAX).is_infinite());
    }
}

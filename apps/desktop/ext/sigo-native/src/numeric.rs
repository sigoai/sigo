//! Named lossy numeric conversions for AppKit geometry, pixel and scrollbar math.
//!
//! Point, pixel, cell and row values stay far below 2^24, where `f32` is exact, so the
//! integer-to-float helpers only round for values no window can show. Float-to-integer `as`
//! casts saturate at the target bounds and map NaN to 0, which is the clamp these UI paths want.

#[cfg_attr(
    all(not(target_os = "macos"), not(test), not(feature = "automation")),
    expect(
        dead_code,
        reason = "only AppKit and automation code call it; its unit test runs on every platform"
    )
)]
/// `value` (an AppKit `CGFloat` point or scale) narrowed to `f32`.
#[expect(
    clippy::cast_possible_truncation,
    reason = "AppKit points, deltas and scale factors sit well inside f32 range; only sub-pixel precision rounds"
)]
pub(crate) fn narrow_f32(value: f64) -> f32 {
    value as f32
}

#[cfg_attr(
    all(not(target_os = "macos"), not(test)),
    expect(
        dead_code,
        reason = "only the AppKit modules call it; its unit test runs on every platform"
    )
)]
/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "pixel sizes stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_u32(value: u32) -> f32 {
    value as f32
}

#[cfg_attr(
    all(not(target_os = "macos"), not(test)),
    expect(
        dead_code,
        reason = "only the AppKit modules call it; its unit test runs on every platform"
    )
)]
/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "glyph bitmap sizes stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_usize(value: usize) -> f32 {
    value as f32
}

#[cfg_attr(
    all(not(target_os = "macos"), not(test)),
    expect(
        dead_code,
        reason = "only the AppKit modules call it; its unit test runs on every platform"
    )
)]
/// `value` as `f32` for scrollbar ratios.
#[expect(
    clippy::cast_precision_loss,
    reason = "a ratio of two row counts only feeds a scrollbar position; rounding beyond 2^24 rows is invisible"
)]
pub(crate) fn f32_from_u64(value: u64) -> f32 {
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

#[cfg_attr(
    all(not(target_os = "macos"), not(test)),
    expect(
        dead_code,
        reason = "only the AppKit modules call it; its unit test runs on every platform"
    )
)]
/// `value` as `u32`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_u32(value: f64) -> u32 {
    value as u32
}

/// `value` as `f64` screenshot pixel geometry.
#[cfg(all(feature = "automation", target_os = "macos"))]
#[expect(
    clippy::cast_precision_loss,
    reason = "screenshot pixel sizes stay far below 2^53, where f64 is exact"
)]
pub(crate) fn f64_from_usize(value: usize) -> f64 {
    value as f64
}

/// `value` as `usize`, saturating at the bounds; NaN becomes 0.
#[cfg(all(feature = "automation", target_os = "macos"))]
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_usize(value: f64) -> usize {
    value as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn float_to_int_conversions_saturate_and_zero_nan() {
        assert_eq!(saturating_u16(14.0), 14);
        assert_eq!(saturating_u16(1.0e9), u16::MAX);
        assert_eq!(saturating_u16(-3.0), 0);
        assert_eq!(saturating_u16(f32::NAN), 0);
        assert_eq!(saturating_u32(-1.0), 0);
        assert_eq!(saturating_u32(f64::INFINITY), u32::MAX);
        assert_eq!(saturating_u32(f64::NAN), 0);
    }

    #[test]
    fn lossy_float_conversions_keep_small_values_exact() {
        assert!((narrow_f32(0.5) - 0.5).abs() < f32::EPSILON);
        assert!(narrow_f32(f64::MAX).is_infinite());
        assert!((f32_from_u32(1 << 24) - 16_777_216.0).abs() < f32::EPSILON);
        assert!((f32_from_u64(4096) - 4096.0).abs() < f32::EPSILON);
        assert!((f32_from_usize(17) - 17.0).abs() < f32::EPSILON);
    }
}

//! Named lossy numeric conversions for pixel geometry and color math.
//!
//! Pixel, cell, glyph and font-unit values stay far below 2^24, where `f32` is exact, so the
//! integer-to-float helpers only round for values no surface can show. Float-to-integer `as`
//! casts saturate at the target bounds and map NaN to 0, which is the clamp the renderer wants.

/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "geometry values stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_i32(value: i32) -> f32 {
    value as f32
}

/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "geometry values stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_u32(value: u32) -> f32 {
    value as f32
}

/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "geometry values stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_i64(value: i64) -> f32 {
    value as f32
}

/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "geometry values stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_usize(value: usize) -> f32 {
    value as f32
}

/// `value` as `u8`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_u8(value: f32) -> u8 {
    value as u8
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

/// `value` as `i32`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_i32(value: f32) -> i32 {
    value as i32
}

/// `value` as `i64`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    reason = "float-to-int `as` saturates and maps NaN to 0, the intended clamp"
)]
pub(crate) fn saturating_i64(value: f32) -> i64 {
    value as i64
}

/// `len` as a `u32` GPU draw index, saturating at `u32::MAX`; instance buffers never come close.
pub(crate) fn draw_index(len: usize) -> u32 {
    u32::try_from(len).unwrap_or(u32::MAX)
}

/// `value` as a slice index, with negative values clamped to 0.
pub(crate) fn clamp_to_index(value: i32) -> usize {
    usize::try_from(value).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn float_to_int_conversions_saturate_and_zero_nan() {
        assert_eq!(saturating_u8(254.6), 254);
        assert_eq!(saturating_u8(300.0), u8::MAX);
        assert_eq!(saturating_u8(-1.0), 0);
        assert_eq!(saturating_u8(f32::NAN), 0);
        assert_eq!(saturating_u16(1.0e9), u16::MAX);
        assert_eq!(saturating_u32(f32::INFINITY), u32::MAX);
        assert_eq!(saturating_i32(-1.0e12), i32::MIN);
        assert_eq!(saturating_i32(f32::NAN), 0);
        assert_eq!(saturating_i64(f32::NEG_INFINITY), i64::MIN);
    }

    #[test]
    fn integer_to_float_conversions_are_exact_below_2_pow_24() {
        assert_eq!(f32_from_u32(1 << 24).to_bits(), 16_777_216.0_f32.to_bits());
        assert_eq!(f32_from_i32(-3).to_bits(), (-3.0_f32).to_bits());
        assert_eq!(f32_from_i64(42).to_bits(), 42.0_f32.to_bits());
        assert_eq!(f32_from_usize(7).to_bits(), 7.0_f32.to_bits());
    }

    #[test]
    fn negative_indices_clamp_to_zero() {
        assert_eq!(clamp_to_index(-5), 0);
        assert_eq!(clamp_to_index(12), 12);
    }
}

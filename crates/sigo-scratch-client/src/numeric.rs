//! Named lossy numeric conversions for AppKit geometry, pixel and scrollbar math.
//!
//! Point, pixel, cell and row values stay far below 2^24, where `f32` is exact, so the
//! integer-to-float helpers only round for values no window can show. Float-to-integer `as`
//! casts saturate at the target bounds and map NaN to 0, which is the clamp these UI paths want.

/// `value` (an AppKit `CGFloat` point or scale) narrowed to `f32`.
#[expect(
    clippy::cast_possible_truncation,
    reason = "AppKit points, deltas and scale factors sit well inside f32 range; only sub-pixel precision rounds"
)]
pub(crate) fn narrow_f32(value: f64) -> f32 {
    value as f32
}

/// `value` as `f32` pixel geometry.
#[expect(
    clippy::cast_precision_loss,
    reason = "pixel sizes stay below 2^24, where f32 is exact; larger ones only lose sub-pixel precision"
)]
pub(crate) fn f32_from_u32(value: u32) -> f32 {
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
pub(crate) fn saturating_u32(value: f64) -> u32 {
    value as u32
}

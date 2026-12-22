//! Test-only macOS AppKit window sizing and PNG screenshot seam (`sigo.automation.v1`, SIGO-1115).
//!
//! Compiled strictly behind `#[cfg(feature = "automation")]` so release builds never include
//! window-capture or forced-resize code.

use serde::{Deserialize, Serialize};

use crate::numeric::{f64_from_usize, saturating_usize};

#[cfg(target_os = "macos")]
use std::time::Duration;

#[cfg(target_os = "macos")]
use dispatch2::DispatchQueue;
#[cfg(target_os = "macos")]
use nsh_platform_macos::objc2::rc::Retained;
#[cfg(target_os = "macos")]
use nsh_platform_macos::objc2::runtime::{AnyObject, Bool};
#[cfg(target_os = "macos")]
use nsh_platform_macos::objc2::{AnyThread, msg_send};
#[cfg(target_os = "macos")]
use nsh_platform_macos::objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey,
};
#[cfg(target_os = "macos")]
use nsh_platform_macos::objc2_foundation::{NSArray, NSDictionary, NSPoint, NSRect, NSSize};
#[cfg(target_os = "macos")]
use objc2_core_foundation::{CFArray, CFRetained, CGPoint, CGRect, CGSize};
#[cfg(target_os = "macos")]
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGImage,
    CGImageAlphaInfo, CGImageByteOrderInfo,
};
#[cfg(target_os = "macos")]
use objc2_quartz_core::CATransaction;
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;

/// Default desktop visual-conformance capture width in logical points (`1440x900 @2x`).
pub(crate) const DEFAULT_CAPTURE_WIDTH: f64 = 1440.0;
/// Default desktop visual-conformance capture height in logical points (`1440x900 @2x`).
pub(crate) const DEFAULT_CAPTURE_HEIGHT: f64 = 900.0;

const MIN_WINDOW_DIM: f64 = 64.0;
const MAX_WINDOW_DIM: f64 = 8192.0;
const MIN_CAPTURE_SCALE: f64 = 0.5;
const MAX_CAPTURE_SCALE: f64 = 4.0;

/// Logical-point sub-rectangle inside the window's content view (top-left origin).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CaptureRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Resolved pixel crop rectangle (top-left origin) inside a captured bitmap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PixelRect {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

/// Result of `window.setSize` on the automation seam.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowSizeSnapshot {
    pub visible: bool,
    pub content_width: f64,
    pub content_height: f64,
    pub frame_width: f64,
    pub frame_height: f64,
    pub backing_scale_factor: f64,
    pub pixel_width: u32,
    pub pixel_height: u32,
}

/// Capture backend that produced a screenshot PNG.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CaptureMethod {
    Composited,
    Drawn,
}

/// In-memory PNG screenshot produced by `capture_main_window_png`.
#[derive(Debug, Clone)]
pub(crate) struct CapturedWindowPng {
    pub png_bytes: Vec<u8>,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub scale: f64,
    pub method: CaptureMethod,
}

/// Typed error returned by window sizing and screenshot capture operations.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub(crate) struct ScreenshotError(String);

impl ScreenshotError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

/// Validates a requested logical window content size.
pub(crate) fn validate_window_size(width: f64, height: f64) -> Result<(f64, f64), ScreenshotError> {
    if !width.is_finite() || !height.is_finite() {
        return Err(ScreenshotError::new(
            "window width and height must be finite numbers",
        ));
    }
    if !(MIN_WINDOW_DIM..=MAX_WINDOW_DIM).contains(&width)
        || !(MIN_WINDOW_DIM..=MAX_WINDOW_DIM).contains(&height)
    {
        return Err(ScreenshotError::new(format!(
            "window size must be within {MIN_WINDOW_DIM}..={MAX_WINDOW_DIM} points, got {width}x{height}"
        )));
    }
    Ok((width.round(), height.round()))
}

/// Validates a requested pixel scale factor.
pub(crate) fn validate_scale(scale: f64) -> Result<f64, ScreenshotError> {
    if !scale.is_finite() || !(MIN_CAPTURE_SCALE..=MAX_CAPTURE_SCALE).contains(&scale) {
        return Err(ScreenshotError::new(format!(
            "capture scale must be within {MIN_CAPTURE_SCALE}..={MAX_CAPTURE_SCALE}, got {scale}"
        )));
    }
    Ok(scale)
}

/// Resolves a logical-point capture region (top-left origin) into pixel coordinates clamped to the
/// captured image bounds.
pub(crate) fn resolve_pixel_crop(
    region: CaptureRegion,
    content_width: f64,
    content_height: f64,
    image_pixel_width: usize,
    image_pixel_height: usize,
) -> Result<PixelRect, ScreenshotError> {
    if !region.x.is_finite()
        || !region.y.is_finite()
        || !region.width.is_finite()
        || !region.height.is_finite()
    {
        return Err(ScreenshotError::new(
            "region coordinates must be finite numbers",
        ));
    }
    if region.x < 0.0 || region.y < 0.0 || region.width <= 0.0 || region.height <= 0.0 {
        return Err(ScreenshotError::new(format!(
            "region must have x>=0, y>=0, width>0, height>0, got ({}, {}, {}, {})",
            region.x, region.y, region.width, region.height
        )));
    }
    if content_width <= 0.0
        || content_height <= 0.0
        || image_pixel_width == 0
        || image_pixel_height == 0
    {
        return Err(ScreenshotError::new("window content bounds are empty"));
    }
    if region.x >= content_width || region.y >= content_height {
        return Err(ScreenshotError::new(format!(
            "region origin ({}, {}) lies outside content bounds ({content_width}x{content_height})",
            region.x, region.y
        )));
    }

    let image_width = f64_from_usize(image_pixel_width);
    let image_height = f64_from_usize(image_pixel_height);
    let scale_x = image_width / content_width;
    let scale_y = image_height / content_height;

    let left = saturating_usize((region.x * scale_x).floor().max(0.0));
    let top = saturating_usize((region.y * scale_y).floor().max(0.0));
    let right = saturating_usize(
        ((region.x + region.width) * scale_x)
            .round()
            .clamp(0.0, image_width),
    );
    let bottom = saturating_usize(
        ((region.y + region.height) * scale_y)
            .round()
            .clamp(0.0, image_height),
    );

    let width = right.saturating_sub(left);
    let height = bottom.saturating_sub(top);
    if width == 0 || height == 0 {
        return Err(ScreenshotError::new("region cropped to zero pixels"));
    }
    Ok(PixelRect {
        x: left,
        y: top,
        width,
        height,
    })
}

/// Computes target pixel dimensions for a logical size at a requested pixel scale.
pub(crate) fn target_pixel_dimensions(
    logical_width: f64,
    logical_height: f64,
    scale: f64,
) -> (usize, usize) {
    let w = saturating_usize((logical_width * scale).round().max(1.0));
    let h = saturating_usize((logical_height * scale).round().max(1.0));
    (w, h)
}

#[cfg(target_os = "macos")]
type CreateImageFromArray = unsafe extern "C" fn(CGRect, *const CFArray, u32) -> *mut CGImage;

#[cfg(target_os = "macos")]
const IMAGE_BEST_RESOLUTION: u32 = 1 << 3;

#[cfg(target_os = "macos")]
const PRESENT_DELAY: Duration = Duration::from_millis(40);

/// Resizes the primary workbench window's content area to `width x height` logical points and
/// orders it front so subsequent captures reflect the exact dimensions.
#[cfg(target_os = "macos")]
pub(crate) async fn set_main_window_size(
    width: f64,
    height: f64,
    target_scale: Option<f64>,
) -> Result<WindowSizeSnapshot, ScreenshotError> {
    let (width, height) = validate_window_size(width, height)?;
    if let Some(scale) = target_scale {
        let _ = validate_scale(scale)?;
    }

    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // SAFETY: Executing on `DispatchQueue::main()`.
        let result = unsafe { set_main_window_size_on_main(width, height, target_scale) };
        let _ = tx.send(result);
    });
    let snap = rx
        .await
        .map_err(|_| ScreenshotError::new("main thread dropped window.setSize reply"))??;
    tokio::time::sleep(PRESENT_DELAY).await;
    Ok(snap)
}

#[cfg(target_os = "macos")]
unsafe fn set_main_window_size_on_main(
    width: f64,
    height: f64,
    target_scale: Option<f64>,
) -> Result<WindowSizeSnapshot, ScreenshotError> {
    // SAFETY: Caller guarantees main thread.
    let window = unsafe { super::window_placement::find_main_window_on_main() }
        .ok_or_else(|| ScreenshotError::new("primary workbench window not found"))?;

    // SAFETY (every `msg_send!` below): the caller guarantees the main thread, and each selector is
    // a standard `NSWindow`/`NSScreen`/`NSView` method called with its documented argument types.
    // SAFETY: see above; `frame` returns an `NSRect`.
    let old_frame: NSRect = unsafe { msg_send![&*window, frame] };
    let content_rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height));
    // SAFETY: see above; `frameRectForContentRect:` takes and returns an `NSRect`.
    let target_frame_size: NSRect =
        unsafe { msg_send![&*window, frameRectForContentRect: content_rect] };
    let mut frame = NSRect::new(
        NSPoint::new(
            old_frame.origin.x,
            old_frame.origin.y + old_frame.size.height - target_frame_size.size.height,
        ),
        target_frame_size.size,
    );

    // SAFETY: see above; `screen` returns a nullable `NSScreen`.
    let screen: Option<Retained<AnyObject>> = unsafe { msg_send![&*window, screen] };
    if let Some(screen) = screen {
        // SAFETY: see above; `visibleFrame` returns an `NSRect`.
        let visible: NSRect = unsafe { msg_send![&*screen, visibleFrame] };
        if frame.size.width <= visible.size.width {
            frame.origin.x = frame.origin.x.clamp(
                visible.origin.x,
                visible.origin.x + visible.size.width - frame.size.width,
            );
        } else {
            frame.origin.x = visible.origin.x;
        }
        if frame.size.height <= visible.size.height {
            frame.origin.y = frame.origin.y.clamp(
                visible.origin.y,
                visible.origin.y + visible.size.height - frame.size.height,
            );
        } else {
            frame.origin.y = visible.origin.y;
        }
    }

    // SAFETY: see above; `setFrame:display:` takes an `NSRect` and a `BOOL`.
    let _: () = unsafe { msg_send![&*window, setFrame: frame, display: Bool::YES] };
    // SAFETY: see above; `makeKeyAndOrderFront:` accepts a nil sender.
    let _: () = unsafe { msg_send![&*window, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()] };
    CATransaction::flush();

    // SAFETY: see above; `frame` returns an `NSRect`.
    let actual_frame: NSRect = unsafe { msg_send![&*window, frame] };
    // SAFETY: see above; `contentView` returns a nullable `NSView`.
    let content_view: Option<Retained<AnyObject>> = unsafe { msg_send![&*window, contentView] };
    let content_bounds: NSRect = match content_view {
        // SAFETY: see above; `bounds` returns an `NSRect`.
        Some(view) => unsafe { msg_send![&*view, bounds] },
        None => NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height)),
    };
    // SAFETY: see above; `isVisible` returns a `BOOL`.
    let visible: Bool = unsafe { msg_send![&*window, isVisible] };
    // SAFETY: see above; `backingScaleFactor` returns a `CGFloat`.
    let backing_scale: f64 = unsafe { msg_send![&*window, backingScaleFactor] };
    let effective_scale = target_scale.unwrap_or(backing_scale);
    let (pixel_w, pixel_h) = target_pixel_dimensions(
        content_bounds.size.width,
        content_bounds.size.height,
        effective_scale,
    );

    Ok(WindowSizeSnapshot {
        visible: visible.as_bool(),
        content_width: content_bounds.size.width,
        content_height: content_bounds.size.height,
        frame_width: actual_frame.size.width,
        frame_height: actual_frame.size.height,
        backing_scale_factor: backing_scale,
        pixel_width: u32::try_from(pixel_w).unwrap_or(u32::MAX),
        pixel_height: u32::try_from(pixel_h).unwrap_or(u32::MAX),
    })
}

/// Captures the primary workbench window's content area (or a logical-point `region` inside it)
/// as a PNG byte buffer.
#[cfg(target_os = "macos")]
pub(crate) async fn capture_main_window_png(
    region: Option<CaptureRegion>,
    target_scale: Option<f64>,
) -> Result<CapturedWindowPng, ScreenshotError> {
    if let Some(scale) = target_scale {
        let _ = validate_scale(scale)?;
    }

    // Flush CoreAnimation commits and wait briefly so the window server presents the latest frame.
    let (flush_tx, flush_rx) = oneshot::channel::<()>();
    DispatchQueue::main().exec_async(move || {
        CATransaction::flush();
        let _ = flush_tx.send(());
    });
    let _ = flush_rx.await;
    tokio::time::sleep(PRESENT_DELAY).await;

    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // SAFETY: Executing on `DispatchQueue::main()`.
        let result = unsafe { capture_main_window_png_on_main(region, target_scale) };
        let _ = tx.send(result);
    });
    rx.await
        .map_err(|_| ScreenshotError::new("main thread dropped window.screenshot reply"))?
}

#[cfg(target_os = "macos")]
unsafe fn collect_window_numbers_front_to_back(window: &AnyObject, ids: &mut Vec<u32>) {
    // SAFETY: main thread (caller); `attachedSheet` returns a nullable `NSWindow`.
    let sheet: Option<Retained<AnyObject>> = unsafe { msg_send![window, attachedSheet] };
    if let Some(sheet) = sheet {
        // SAFETY: main thread (caller); `sheet` is a live `NSWindow`.
        unsafe { collect_window_numbers_front_to_back(&sheet, ids) };
    }
    // SAFETY: main thread (caller); `childWindows` returns a nullable `NSArray<NSWindow>`.
    let children: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![window, childWindows] };
    if let Some(children) = children {
        for child in children.to_vec().into_iter().rev() {
            // SAFETY: main thread (caller); `isVisible` returns a `BOOL`.
            let visible: Bool = unsafe { msg_send![&*child, isVisible] };
            if visible.as_bool() {
                // SAFETY: main thread (caller); `child` is a live `NSWindow`.
                unsafe { collect_window_numbers_front_to_back(&child, ids) };
            }
        }
    }
    // SAFETY: main thread (caller); `windowNumber` returns an `NSInteger`.
    let win_num: isize = unsafe { msg_send![window, windowNumber] };
    // A `CGWindowID` is a positive `u32`; other window numbers have no on-screen window.
    if let Ok(id) = u32::try_from(win_num)
        && id > 0
        && !ids.contains(&id)
    {
        ids.push(id);
    }
}

#[cfg(target_os = "macos")]
unsafe fn capture_composited_cgimage(
    window: &AnyObject,
    content_view: &AnyObject,
) -> Result<CFRetained<CGImage>, ScreenshotError> {
    // SAFETY: `dlsym` only looks up the exported CoreGraphics symbol.
    let symbol = unsafe {
        libc::dlsym(
            libc::RTLD_DEFAULT,
            c"CGWindowListCreateImageFromArray".as_ptr(),
        )
    };
    if symbol.is_null() {
        return Err(ScreenshotError::new(
            "CGWindowListCreateImageFromArray symbol unavailable",
        ));
    }
    // SAFETY: CoreGraphics symbol signature matches `CreateImageFromArray`.
    let create: CreateImageFromArray = unsafe { std::mem::transmute(symbol) };

    // SAFETY: main thread (caller); `+[NSScreen screens]` returns a nullable `NSArray<NSScreen>`.
    let screens: Option<Retained<NSArray<AnyObject>>> =
        unsafe { msg_send![nsh_platform_macos::objc2::class!(NSScreen), screens] };
    let primary_screen = screens
        .and_then(|arr| arr.iter().next())
        .ok_or_else(|| ScreenshotError::new("no NSScreen available"))?;
    // SAFETY: main thread (caller); `frame` returns an `NSRect`.
    let primary_frame: NSRect = unsafe { msg_send![&*primary_screen, frame] };
    // SAFETY: main thread (caller); `bounds` returns an `NSRect`.
    let bounds: NSRect = unsafe { msg_send![content_view, bounds] };
    // SAFETY: main thread (caller); a nil `toView:` converts to window coordinates.
    let in_window: NSRect = unsafe {
        msg_send![content_view, convertRect: bounds, toView: std::ptr::null::<AnyObject>()]
    };
    // SAFETY: main thread (caller); `convertRectToScreen:` takes and returns an `NSRect`.
    let on_screen: NSRect = unsafe { msg_send![window, convertRectToScreen: in_window] };
    let rect = CGRect::new(
        CGPoint::new(
            on_screen.origin.x,
            primary_frame.size.height - on_screen.origin.y - on_screen.size.height,
        ),
        CGSize::new(on_screen.size.width, on_screen.size.height),
    );

    let mut ids = Vec::new();
    // SAFETY: Main thread (caller).
    unsafe { collect_window_numbers_front_to_back(window, &mut ids) };
    if ids.is_empty() {
        return Err(ScreenshotError::new("window has no windowNumber"));
    }
    let mut values: Vec<*const std::ffi::c_void> = ids
        .iter()
        .map(|&id| id as usize as *const std::ffi::c_void)
        .collect();
    let count = isize::try_from(values.len())
        .map_err(|_| ScreenshotError::new("too many window numbers for a CFArray"))?;
    // SAFETY: `values` holds `count` window numbers and outlives `CFArray::new`.
    let array = unsafe { CFArray::new(None, values.as_mut_ptr(), count, std::ptr::null()) }
        .ok_or_else(|| ScreenshotError::new("failed to construct CFArray of window numbers"))?;

    // SAFETY: Returns a +1 retained `CGImage` or null.
    let raw_image = unsafe { create(rect, &raw const *array, IMAGE_BEST_RESOLUTION) };
    let non_null = std::ptr::NonNull::new(raw_image)
        .ok_or_else(|| ScreenshotError::new("window server returned no composited image"))?;
    // SAFETY: Caller owns the +1 retained `CGImage`.
    let image = unsafe { CFRetained::from_raw(non_null) };
    if CGImage::width(Some(&image)) == 0 || CGImage::height(Some(&image)) == 0 {
        return Err(ScreenshotError::new(
            "window server returned an empty image",
        ));
    }
    Ok(image)
}

#[cfg(target_os = "macos")]
unsafe fn capture_drawn_cgimage(
    content_view: &AnyObject,
) -> Result<CFRetained<CGImage>, ScreenshotError> {
    // SAFETY: main thread (caller); `bounds` returns an `NSRect`.
    let bounds: NSRect = unsafe { msg_send![content_view, bounds] };
    // SAFETY: main thread (caller); returns a nullable `NSBitmapImageRep` for `bounds`.
    let rep: Option<Retained<NSBitmapImageRep>> =
        unsafe { msg_send![content_view, bitmapImageRepForCachingDisplayInRect: bounds] };
    let rep = rep.ok_or_else(|| ScreenshotError::new("failed to allocate NSBitmapImageRep"))?;
    // SAFETY: main thread (caller); `rep` was allocated for `bounds` by the same view.
    let _: () =
        unsafe { msg_send![content_view, cacheDisplayInRect: bounds, toBitmapImageRep: &*rep] };
    // SAFETY: `-[NSBitmapImageRep CGImage]` returns a nullable `CGImageRef`.
    let cg_ptr: *mut CGImage = unsafe { msg_send![&*rep, CGImage] };
    let non_null = std::ptr::NonNull::new(cg_ptr)
        .ok_or_else(|| ScreenshotError::new("NSBitmapImageRep produced null CGImage"))?;
    // `-[NSBitmapImageRep CGImage]` returns an unowned (autoreleased/interior) pointer, so
    // retain it before wrapping in `CFRetained`.
    // SAFETY: `non_null` is a valid `CGImage` kept alive by `rep` during this call.
    unsafe { CFRetained::retain(non_null) }.pipe_ok()
}

#[cfg(target_os = "macos")]
trait PipeOk: Sized {
    fn pipe_ok<E>(self) -> Result<Self, E> {
        Ok(self)
    }
}

#[cfg(target_os = "macos")]
impl<T> PipeOk for T {}

#[cfg(target_os = "macos")]
fn resample_cgimage(
    image: &CGImage,
    target_width: usize,
    target_height: usize,
) -> Result<CFRetained<CGImage>, ScreenshotError> {
    let color_space = CGColorSpace::new_device_rgb()
        .ok_or_else(|| ScreenshotError::new("failed to create RGB color space"))?;
    let bytes_per_row = target_width
        .checked_mul(4)
        .ok_or_else(|| ScreenshotError::new("image row byte overflow"))?;
    let total_bytes = bytes_per_row
        .checked_mul(target_height)
        .ok_or_else(|| ScreenshotError::new("image buffer size overflow"))?;
    let mut buffer = vec![0u8; total_bytes];
    // SAFETY: `buffer` stays alive while `context` draws and creates the output `CGImage`.
    let context = unsafe {
        CGBitmapContextCreate(
            buffer.as_mut_ptr().cast(),
            target_width,
            target_height,
            8,
            bytes_per_row,
            Some(&color_space),
            CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0,
        )
    }
    .ok_or_else(|| ScreenshotError::new("failed to create CGBitmapContext for scaling"))?;
    let dest = CGRect::new(
        CGPoint::ZERO,
        CGSize::new(f64_from_usize(target_width), f64_from_usize(target_height)),
    );
    CGContext::draw_image(Some(&context), dest, Some(image));
    CGBitmapContextCreateImage(Some(&context))
        .ok_or_else(|| ScreenshotError::new("failed to create scaled CGImage"))
}

#[cfg(target_os = "macos")]
fn encode_cgimage_png(image: &CGImage) -> Result<Vec<u8>, ScreenshotError> {
    let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), image);
    let properties = NSDictionary::<NSBitmapImageRepPropertyKey, AnyObject>::new();
    // SAFETY: Empty property dictionary is valid for PNG encoding.
    let data =
        unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties) };
    Ok(data
        .ok_or_else(|| ScreenshotError::new("failed to encode PNG from NSBitmapImageRep"))?
        .to_vec())
}

#[cfg(target_os = "macos")]
unsafe fn capture_main_window_png_on_main(
    region: Option<CaptureRegion>,
    target_scale: Option<f64>,
) -> Result<CapturedWindowPng, ScreenshotError> {
    // SAFETY: Caller guarantees main thread.
    let window = unsafe { super::window_placement::find_main_window_on_main() }
        .ok_or_else(|| ScreenshotError::new("primary workbench window not found"))?;
    // SAFETY: main thread (caller); `isVisible` returns a `BOOL`.
    let visible: Bool = unsafe { msg_send![&*window, isVisible] };
    // SAFETY: main thread (caller); `contentView` returns a nullable `NSView`.
    let content_view: Option<Retained<AnyObject>> = unsafe { msg_send![&*window, contentView] };
    let content_view = content_view
        .ok_or_else(|| ScreenshotError::new("primary workbench window has no contentView"))?;
    // SAFETY: main thread (caller); `bounds` returns an `NSRect`.
    let content_bounds: NSRect = unsafe { msg_send![&*content_view, bounds] };
    // SAFETY: main thread (caller); `backingScaleFactor` returns a `CGFloat`.
    let backing_scale: f64 = unsafe { msg_send![&*window, backingScaleFactor] };
    if !visible.as_bool() {
        return Err(ScreenshotError::new(
            "primary workbench window is not visible",
        ));
    }

    // SAFETY: Main thread.
    let (mut image, method) = match unsafe { capture_composited_cgimage(&window, &content_view) } {
        Ok(img) => (img, CaptureMethod::Composited),
        Err(_) => (
            // SAFETY: Main thread (caller).
            unsafe { capture_drawn_cgimage(&content_view) }?,
            CaptureMethod::Drawn,
        ),
    };

    let logical_w = content_bounds.size.width;
    let logical_h = content_bounds.size.height;

    let (effective_logical_w, effective_logical_h) = if let Some(region) = region {
        let img_w = CGImage::width(Some(&image));
        let img_h = CGImage::height(Some(&image));
        let crop = resolve_pixel_crop(region, logical_w, logical_h, img_w, img_h)?;
        let crop_rect = CGRect::new(
            CGPoint::new(f64_from_usize(crop.x), f64_from_usize(crop.y)),
            CGSize::new(f64_from_usize(crop.width), f64_from_usize(crop.height)),
        );
        image = CGImage::with_image_in_rect(Some(&image), crop_rect)
            .ok_or_else(|| ScreenshotError::new("CGImage::with_image_in_rect returned null"))?;
        (
            region.width.min(logical_w - region.x),
            region.height.min(logical_h - region.y),
        )
    } else {
        (logical_w, logical_h)
    };

    let effective_scale = target_scale.unwrap_or(backing_scale);
    if let Some(scale) = target_scale {
        let (want_w, want_h) =
            target_pixel_dimensions(effective_logical_w, effective_logical_h, scale);
        if CGImage::width(Some(&image)) != want_w || CGImage::height(Some(&image)) != want_h {
            image = resample_cgimage(&image, want_w, want_h)?;
        }
    }

    let pixel_width = u32::try_from(CGImage::width(Some(&image))).unwrap_or(u32::MAX);
    let pixel_height = u32::try_from(CGImage::height(Some(&image))).unwrap_or(u32::MAX);
    let png_bytes = encode_cgimage_png(&image)?;

    Ok(CapturedWindowPng {
        png_bytes,
        pixel_width,
        pixel_height,
        scale: effective_scale,
        method,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_window_size_and_scale() {
        assert_eq!(validate_window_size(1440.0, 900.0), Ok((1440.0, 900.0)));
        assert_eq!(validate_window_size(1440.4, 899.6), Ok((1440.0, 900.0)));
        assert!(validate_window_size(0.0, 900.0).is_err());
        assert!(validate_window_size(f64::NAN, 900.0).is_err());
        assert!(validate_window_size(10000.0, 900.0).is_err());

        assert_eq!(validate_scale(2.0), Ok(2.0));
        assert!(validate_scale(0.0).is_err());
        assert!(validate_scale(5.0).is_err());
        assert!(validate_scale(f64::INFINITY).is_err());
    }

    #[test]
    fn resolves_pixel_crop_for_retina_and_clamps_to_image_bounds() {
        // 1440x900 @2x => 2880x1800 image.
        let crop = resolve_pixel_crop(
            CaptureRegion {
                x: 264.0,
                y: 44.0,
                width: 600.0,
                height: 400.0,
            },
            1440.0,
            900.0,
            2880,
            1800,
        )
        .expect("valid crop");
        assert_eq!(
            crop,
            PixelRect {
                x: 528,
                y: 88,
                width: 1200,
                height: 800,
            }
        );

        // Region extending slightly past right/bottom edge clamps cleanly.
        let clamped = resolve_pixel_crop(
            CaptureRegion {
                x: 1200.0,
                y: 800.0,
                width: 400.0,
                height: 200.0,
            },
            1440.0,
            900.0,
            2880,
            1800,
        )
        .expect("clamped crop");
        assert_eq!(
            clamped,
            PixelRect {
                x: 2400,
                y: 1600,
                width: 480,
                height: 200,
            }
        );
    }

    #[test]
    fn rejects_invalid_or_out_of_bounds_capture_regions() {
        assert!(
            resolve_pixel_crop(
                CaptureRegion {
                    x: -1.0,
                    y: 0.0,
                    width: 100.0,
                    height: 100.0,
                },
                1440.0,
                900.0,
                2880,
                1800,
            )
            .is_err()
        );
        assert!(
            resolve_pixel_crop(
                CaptureRegion {
                    x: 1440.0,
                    y: 0.0,
                    width: 100.0,
                    height: 100.0,
                },
                1440.0,
                900.0,
                2880,
                1800,
            )
            .is_err()
        );
        assert!(
            resolve_pixel_crop(
                CaptureRegion {
                    x: 10.0,
                    y: 10.0,
                    width: 0.0,
                    height: 100.0,
                },
                1440.0,
                900.0,
                2880,
                1800,
            )
            .is_err()
        );
    }

    #[test]
    fn computes_target_pixel_dimensions_at_2x() {
        assert_eq!(target_pixel_dimensions(1440.0, 900.0, 2.0), (2880, 1800));
        assert_eq!(target_pixel_dimensions(264.0, 44.0, 2.0), (528, 88));
    }
}

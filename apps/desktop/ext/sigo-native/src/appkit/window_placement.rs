//! macOS AppKit window lookup and automation placement helpers (`DP-130`, SIGO-1104).
//!
//! Normal window launch placement, persistence, and Dock reopen are owned by NSH
//! (`<Window restoreBounds defaultSize defaultPosition="center">` and `Application.on("reopen")`).
//! This module retains only the AppKit window lookup (`find_main_window_on_main`) and
//! `automation`-gated placement probes/helpers (`placement_snapshot`, `close_main_window`,
//! `activate_and_center_main_window`).

#[cfg(feature = "automation")]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(feature = "automation")]
use dispatch2::DispatchQueue;
#[cfg(feature = "automation")]
use nsh_platform_macos::objc2::rc::Retained;
#[cfg(feature = "automation")]
use nsh_platform_macos::objc2::runtime::{AnyObject, Bool};
#[cfg(feature = "automation")]
use nsh_platform_macos::objc2::{class, msg_send};
#[cfg(feature = "automation")]
use nsh_platform_macos::objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString};
use serde::{Deserialize, Serialize};
#[cfg(feature = "automation")]
use tokio::sync::oneshot;

const DEFAULT_MAX_WIDTH: f64 = 1280.0;
const DEFAULT_MAX_HEIGHT: f64 = 900.0;
/// `NSWindowStyleMaskTitled` (`1 << 0`): distinguishes real titled windows from NSH's unshown
/// borderless host window (`NSWindowStyleMaskBorderless == 0`).
const NS_WINDOW_STYLE_MASK_TITLED: usize = 1 << 0;

#[cfg(feature = "automation")]
static WINDOW_CLOSED_BY_USER: AtomicBool = AtomicBool::new(false);

/// Screen or window rectangle in macOS display points.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Cursor point in macOS display points.
#[cfg(feature = "automation")]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScreenPoint {
    pub x: f64,
    pub y: f64,
}

/// Live window placement snapshot exposed to the `automation` seam (`DP-130`).
#[cfg(feature = "automation")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowPlacementSnapshot {
    pub visible: bool,
    pub bounds: Option<ScreenRect>,
    pub cursor: ScreenPoint,
    pub work_area: ScreenRect,
}

#[cfg(feature = "automation")]
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsWindowButtons {
    pub closable: bool,
    pub minimizable: bool,
    pub maximizable: bool,
}

/// AppKit window identity, focus and frame for native Settings acceptance.
#[cfg(feature = "automation")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsWindowSnapshot {
    pub window_number: isize,
    pub visible: bool,
    pub focused: bool,
    pub bounds: ScreenRect,
    pub content_bounds: ScreenRect,
    #[serde(flatten)]
    pub buttons: SettingsWindowButtons,
    pub movable: bool,
}

/// Computes centered window bounds (`min(1280, w) x min(900, h)`) inside `work_area` with
/// left/right and top/bottom margin deltas `<= 1 px`.
#[must_use]
pub(crate) fn compute_centered_bounds(work_area: ScreenRect) -> ScreenRect {
    let width = DEFAULT_MAX_WIDTH.min(work_area.width).floor().max(1.0);
    let height = DEFAULT_MAX_HEIGHT.min(work_area.height).floor().max(1.0);
    let x = work_area.x + ((work_area.width - width) / 2.0).floor();
    let y = work_area.y + ((work_area.height - height) / 2.0).floor();
    ScreenRect {
        x,
        y,
        width,
        height,
    }
}

#[cfg(feature = "automation")]
fn nsrect_to_screen_rect(rect: NSRect) -> ScreenRect {
    ScreenRect {
        x: rect.origin.x,
        y: rect.origin.y,
        width: rect.size.width,
        height: rect.size.height,
    }
}

#[cfg(feature = "automation")]
fn screen_rect_to_nsrect(rect: ScreenRect) -> NSRect {
    NSRect::new(
        NSPoint::new(rect.x, rect.y),
        NSSize::new(rect.width, rect.height),
    )
}

#[cfg(feature = "automation")]
fn point_in_rect(point: ScreenPoint, rect: NSRect) -> bool {
    point.x >= rect.origin.x
        && point.x <= rect.origin.x + rect.size.width
        && point.y >= rect.origin.y
        && point.y <= rect.origin.y + rect.size.height
}

/// Reads `[NSEvent mouseLocation]` and the `visibleFrame` (`workArea`) of the `NSScreen`
/// containing the cursor (falling back to `[NSScreen mainScreen]`).
///
/// # Safety
/// Must be called on the AppKit main thread.
#[cfg(feature = "automation")]
unsafe fn cursor_and_work_area_on_main() -> (ScreenPoint, ScreenRect) {
    // SAFETY: `+[NSEvent mouseLocation]` is a thread-safe / main-thread AppKit class method.
    let mouse: NSPoint = unsafe { msg_send![class!(NSEvent), mouseLocation] };
    let cursor = ScreenPoint {
        x: mouse.x,
        y: mouse.y,
    };

    // SAFETY: `+[NSScreen screens]` returns an `NSArray<NSScreen>`.
    let screens: Option<Retained<NSArray<AnyObject>>> =
        unsafe { msg_send![class!(NSScreen), screens] };
    if let Some(screens) = screens {
        for screen in &screens {
            // SAFETY: `frame` and `visibleFrame` are standard `NSScreen` properties.
            let frame: NSRect = unsafe { msg_send![&*screen, frame] };
            if point_in_rect(cursor, frame) {
                // SAFETY: `visibleFrame` is a standard `NSScreen` property.
                let visible: NSRect = unsafe { msg_send![&*screen, visibleFrame] };
                return (cursor, nsrect_to_screen_rect(visible));
            }
        }
    }

    // SAFETY: Fallback to `+[NSScreen mainScreen]`.
    let main_screen: Option<Retained<AnyObject>> =
        unsafe { msg_send![class!(NSScreen), mainScreen] };
    if let Some(screen) = main_screen {
        // SAFETY: `visibleFrame` is a standard `NSScreen` property.
        let visible: NSRect = unsafe { msg_send![&*screen, visibleFrame] };
        return (cursor, nsrect_to_screen_rect(visible));
    }

    (
        cursor,
        ScreenRect {
            x: 0.0,
            y: 0.0,
            width: DEFAULT_MAX_WIDTH,
            height: DEFAULT_MAX_HEIGHT,
        },
    )
}

/// Returns `true` when an AppKit window's properties match Sigo's primary workbench window.
///
/// Filters out:
/// - non-normal window levels (status bar items, floating overlays, popups),
/// - NSH's unshown borderless host window (`style_mask == 0`, created when `<Window id="main">`
///   owns the visible app window), and
/// - AppKit internal glass/backdrop helper windows that cannot become key (`can_become_key == false`).
#[must_use]
fn is_primary_workbench_window(level: isize, style_mask: usize, can_become_key: bool) -> bool {
    level == 0 && (style_mask & NS_WINDOW_STYLE_MASK_TITLED) != 0 && can_become_key
}

/// Returns the primary workbench `NSWindow` owned by `NSApp`, if created.
///
/// # Safety
/// Must be called on the AppKit main thread.
#[cfg(feature = "automation")]
pub(super) unsafe fn find_main_window_on_main() -> Option<Retained<AnyObject>> {
    // SAFETY: Caller guarantees main thread.
    unsafe { find_window_on_main(false) }
}

#[cfg(feature = "automation")]
unsafe fn find_window_on_main(settings: bool) -> Option<Retained<AnyObject>> {
    // SAFETY: `+[NSApplication sharedApplication]` returns the process singleton.
    let app: Option<Retained<AnyObject>> =
        unsafe { msg_send![class!(NSApplication), sharedApplication] };
    let app = app?;
    // SAFETY: `-[NSApplication windows]` returns `NSArray<NSWindow>`.
    let windows: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![&*app, windows] };
    let windows = windows?;
    // AppKit can list a closed window for a while next to its reopened one, so a visible one wins.
    let mut hidden = None;
    for window in &windows {
        // SAFETY: `level` is a standard `NSWindow` integer getter (`NSNormalWindowLevel == 0`).
        let level: isize = unsafe { msg_send![&*window, level] };
        let level = nsh_platform_apple::headless::shown_level(level);
        // SAFETY: `styleMask` is a standard `NSWindow` bitmask getter.
        let style_mask: usize = unsafe { msg_send![&*window, styleMask] };
        // SAFETY: `canBecomeKeyWindow` is a standard `NSWindow` boolean getter.
        let can_become_key: Bool = unsafe { msg_send![&*window, canBecomeKeyWindow] };
        // SAFETY: `title` is a standard `NSWindow` getter returning a non-null `NSString`.
        let title: Retained<NSString> = unsafe { msg_send![&*window, title] };
        // A Space or tab can also be named "Settings", but the workbench can always be minimized.
        // SAFETY: `standardWindowButton:` is a standard `NSWindow` getter (1 is the minimize button).
        let minimize: Option<Retained<AnyObject>> =
            unsafe { msg_send![&*window, standardWindowButton: 1_usize] };
        let can_minimize = minimize.is_some_and(|button| {
            // SAFETY: `isEnabled` is a standard `NSControl` boolean getter.
            let enabled: Bool = unsafe { msg_send![&*button, isEnabled] };
            enabled.as_bool()
        });
        let is_settings = title.to_string() == "Settings" && !can_minimize;
        if is_primary_workbench_window(level, style_mask, can_become_key.as_bool())
            && is_settings == settings
        {
            // SAFETY: `isVisible` is a standard `NSWindow` boolean getter.
            let visible: Bool = unsafe { msg_send![&*window, isVisible] };
            if visible.as_bool() {
                return Some(window);
            }
            hidden.get_or_insert(window);
        }
    }
    hidden
}

/// Reads the real Settings NSWindow on the AppKit main thread.
#[cfg(feature = "automation")]
pub(crate) async fn settings_snapshot() -> Option<SettingsWindowSnapshot> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // Every AppKit read below runs on the main queue.
        // SAFETY: Executing on `DispatchQueue::main()`.
        let snapshot = unsafe { find_window_on_main(true) }.map(|window| {
            // SAFETY: main queue; `frame` returns an `NSRect`.
            let frame: NSRect = unsafe { msg_send![&*window, frame] };
            // SAFETY: main queue; `contentRectForFrameRect:` takes and returns an `NSRect`.
            let content: NSRect = unsafe { msg_send![&*window, contentRectForFrameRect: frame] };
            // SAFETY: main queue; `isVisible` returns a `BOOL`.
            let visible: Bool = unsafe { msg_send![&*window, isVisible] };
            // SAFETY: main queue; `isKeyWindow` returns a `BOOL`.
            let focused: Bool = unsafe { msg_send![&*window, isKeyWindow] };
            // SAFETY: main queue; `isMovable` returns a `BOOL`.
            let movable: Bool = unsafe { msg_send![&*window, isMovable] };
            // SAFETY: main queue; `windowNumber` returns an `NSInteger`.
            let window_number: isize = unsafe { msg_send![&*window, windowNumber] };
            let enabled = |button: usize| {
                // SAFETY: main queue; `standardWindowButton:` takes an `NSWindowButton` and
                // returns a nullable `NSButton`.
                let control: Option<Retained<AnyObject>> =
                    unsafe { msg_send![&*window, standardWindowButton: button] };
                control.is_some_and(|control| {
                    // SAFETY: main queue; `isEnabled` returns a `BOOL`.
                    let enabled: Bool = unsafe { msg_send![&*control, isEnabled] };
                    enabled.as_bool()
                })
            };
            SettingsWindowSnapshot {
                window_number,
                visible: visible.as_bool(),
                focused: focused.as_bool(),
                bounds: nsrect_to_screen_rect(frame),
                content_bounds: nsrect_to_screen_rect(content),
                buttons: SettingsWindowButtons {
                    closable: enabled(0),
                    minimizable: enabled(1),
                    maximizable: enabled(2),
                },
                movable: movable.as_bool(),
            }
        });
        let _ = tx.send(snapshot);
    });
    rx.await.unwrap_or(None)
}

/// Centers the primary `NSWindow` on the cursor display's `visibleFrame` and ensures it is visible.
///
/// # Safety
/// Must be called on the AppKit main thread.
#[cfg(feature = "automation")]
unsafe fn apply_center_on_main(show: bool) -> Option<WindowPlacementSnapshot> {
    // SAFETY: Caller guarantees main thread.
    let (cursor, work_area) = unsafe { cursor_and_work_area_on_main() };
    // SAFETY: Caller guarantees main thread.
    let window = unsafe { find_main_window_on_main() }?;
    let target = compute_centered_bounds(work_area);
    let ns_target = screen_rect_to_nsrect(target);
    // SAFETY: main thread (caller); `setFrame:display:` takes an `NSRect` and a `BOOL`.
    let _: () = unsafe { msg_send![&*window, setFrame: ns_target, display: Bool::YES] };
    if show {
        // SAFETY: main thread (caller); `makeKeyAndOrderFront:` accepts a nil sender.
        let _: () =
            unsafe { msg_send![&*window, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()] };
    }
    // SAFETY: main thread (caller); `frame` returns an `NSRect`.
    let actual: NSRect = unsafe { msg_send![&*window, frame] };
    // SAFETY: main thread (caller); `isVisible` returns a `BOOL`.
    let visible: Bool = unsafe { msg_send![&*window, isVisible] };
    Some(WindowPlacementSnapshot {
        visible: visible.as_bool(),
        bounds: Some(nsrect_to_screen_rect(actual)),
        cursor,
        work_area,
    })
}

/// Returns the live `NSWindow` frame, cursor location, and cursor-screen `workArea` (`DP-130`).
#[cfg(feature = "automation")]
pub(crate) async fn placement_snapshot() -> WindowPlacementSnapshot {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // SAFETY: Executing on `DispatchQueue::main()`.
        let (cursor, work_area) = unsafe { cursor_and_work_area_on_main() };
        // SAFETY: Executing on `DispatchQueue::main()`.
        let snap = match unsafe { find_main_window_on_main() } {
            Some(window) => {
                // SAFETY: main queue; `isVisible` returns a `BOOL`.
                let visible: Bool = unsafe { msg_send![&*window, isVisible] };
                // SAFETY: main queue; `frame` returns an `NSRect`.
                let frame: NSRect = unsafe { msg_send![&*window, frame] };
                let is_visible =
                    visible.as_bool() && !WINDOW_CLOSED_BY_USER.load(Ordering::Acquire);
                WindowPlacementSnapshot {
                    visible: is_visible,
                    bounds: is_visible.then(|| nsrect_to_screen_rect(frame)),
                    cursor,
                    work_area,
                }
            }
            None => WindowPlacementSnapshot {
                visible: false,
                bounds: None,
                cursor,
                work_area,
            },
        };
        let _ = tx.send(snap);
    });
    rx.await.unwrap_or(WindowPlacementSnapshot {
        visible: false,
        bounds: None,
        cursor: ScreenPoint { x: 0.0, y: 0.0 },
        work_area: ScreenRect {
            x: 0.0,
            y: 0.0,
            width: DEFAULT_MAX_WIDTH,
            height: DEFAULT_MAX_HEIGHT,
        },
    })
}

/// Hides/closes the main workbench window without quitting the app (simulating closing the window
/// on macOS before a Dock `activate` reopen, `DP-130`).
#[cfg(feature = "automation")]
pub(crate) async fn close_main_window() -> WindowPlacementSnapshot {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        WINDOW_CLOSED_BY_USER.store(true, Ordering::Release);
        // SAFETY: Executing on `DispatchQueue::main()`.
        let (cursor, work_area) = unsafe { cursor_and_work_area_on_main() };
        // SAFETY: Executing on `DispatchQueue::main()`.
        if let Some(window) = unsafe { find_main_window_on_main() } {
            // SAFETY: main queue; `orderOut:` accepts a nil sender.
            let _: () = unsafe { msg_send![&*window, orderOut: std::ptr::null::<AnyObject>()] };
        }
        let _ = tx.send(WindowPlacementSnapshot {
            visible: false,
            bounds: None,
            cursor,
            work_area,
        });
    });
    rx.await.unwrap_or(WindowPlacementSnapshot {
        visible: false,
        bounds: None,
        cursor: ScreenPoint { x: 0.0, y: 0.0 },
        work_area: ScreenRect {
            x: 0.0,
            y: 0.0,
            width: DEFAULT_MAX_WIDTH,
            height: DEFAULT_MAX_HEIGHT,
        },
    })
}

/// Handles Dock `activate` / reopen: centers the main window on the display containing the cursor
/// and brings it to front (`DP-130`).
#[cfg(feature = "automation")]
pub(crate) async fn activate_and_center_main_window() -> WindowPlacementSnapshot {
    WINDOW_CLOSED_BY_USER.store(false, Ordering::Release);
    // A window closed through the controlled `<Window open>` signal is recreated asynchronously
    // by NSH; wait briefly for the new main window before centering it.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let (tx, rx) = oneshot::channel();
        DispatchQueue::main().exec_async(move || {
            // SAFETY: Executing on `DispatchQueue::main()`.
            let (cursor, work_area) = unsafe { cursor_and_work_area_on_main() };
            // SAFETY: Executing on `DispatchQueue::main()`.
            let snap = unsafe {
                if let Some(applied) = apply_center_on_main(true) {
                    applied
                } else {
                    WindowPlacementSnapshot {
                        visible: false,
                        bounds: None,
                        cursor,
                        work_area,
                    }
                }
            };
            let _ = tx.send(snap);
        });
        let snap = rx.await.unwrap_or(WindowPlacementSnapshot {
            visible: false,
            bounds: None,
            cursor: ScreenPoint { x: 0.0, y: 0.0 },
            work_area: ScreenRect {
                x: 0.0,
                y: 0.0,
                width: DEFAULT_MAX_WIDTH,
                height: DEFAULT_MAX_HEIGHT,
            },
        });
        if snap.visible || tokio::time::Instant::now() >= deadline {
            return snap;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// Minimizes the main workbench window (`SIGO-1146` occluded/minimized render gate verification).
#[cfg(feature = "automation")]
pub(crate) async fn minimize_main_window() -> WindowPlacementSnapshot {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // SAFETY: Executing on `DispatchQueue::main()`.
        if let Some(window) = unsafe { find_main_window_on_main() } {
            // SAFETY: main queue; `miniaturize:` accepts a nil sender.
            let _: () = unsafe { msg_send![&*window, miniaturize: std::ptr::null::<AnyObject>()] };
        }
        let _ = tx.send(());
    });
    let _ = rx.await;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        let snap = placement_snapshot().await;
        if !snap.visible || tokio::time::Instant::now() >= deadline {
            return snap;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// Restores the minimized main workbench window.
#[cfg(feature = "automation")]
pub(crate) async fn restore_main_window() -> WindowPlacementSnapshot {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        // SAFETY: Executing on `DispatchQueue::main()`.
        if let Some(window) = unsafe { find_main_window_on_main() } {
            // SAFETY: main queue; `deminiaturize:` accepts a nil sender.
            let _: () =
                unsafe { msg_send![&*window, deminiaturize: std::ptr::null::<AnyObject>()] };
            // SAFETY: main queue; `makeKeyAndOrderFront:` accepts a nil sender.
            let _: () =
                unsafe { msg_send![&*window, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()] };
        }
        let _ = tx.send(());
    });
    let _ = rx.await;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        let snap = placement_snapshot().await;
        if snap.visible || tokio::time::Instant::now() >= deadline {
            return snap;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_window_inside_large_and_small_work_areas_within_one_pixel() {
        let large = ScreenRect {
            x: 100.0,
            y: 40.0,
            width: 1728.0,
            height: 1079.0,
        };
        let b = compute_centered_bounds(large);
        assert_eq!(b.width, 1280.0);
        assert_eq!(b.height, 900.0);
        let left = b.x - large.x;
        let right = (large.x + large.width) - (b.x + b.width);
        let top = b.y - large.y;
        let bottom = (large.y + large.height) - (b.y + b.height);
        assert!((left - right).abs() <= 1.0);
        assert!((top - bottom).abs() <= 1.0);

        let small = ScreenRect {
            x: 0.0,
            y: 25.0,
            width: 1024.0,
            height: 700.0,
        };
        let sb = compute_centered_bounds(small);
        assert_eq!(sb.width, 1024.0);
        assert_eq!(sb.height, 700.0);
        assert_eq!(sb.x, 0.0);
        assert_eq!(sb.y, 25.0);
    }

    #[test]
    fn skips_borderless_nsh_host_and_non_key_helper_windows() {
        // NSH unshown borderless host window: level 0, styleMask 0.
        assert!(!is_primary_workbench_window(0, 0, true));
        assert!(!is_primary_workbench_window(0, 0, false));
        // AppKit internal `_NSGlassEffectWindow`: level 0, cannot become key.
        assert!(!is_primary_workbench_window(
            0,
            NS_WINDOW_STYLE_MASK_TITLED,
            false
        ));
        // Floating panel or status bar window: non-zero level.
        assert!(!is_primary_workbench_window(
            3,
            NS_WINDOW_STYLE_MASK_TITLED,
            true
        ));
        // Real `<Window id="main">` standard titled window.
        let standard_mask = NS_WINDOW_STYLE_MASK_TITLED | (1 << 1) | (1 << 2) | (1 << 3);
        assert!(is_primary_workbench_window(0, standard_mask, true));
    }
}

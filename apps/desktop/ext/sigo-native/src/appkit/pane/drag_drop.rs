//! Native macOS `NSDraggingDestination` file drop helpers for `SigoPaneInputView`
//! (SIGO-1068, NT-09, DP-098, DP-099).

use std::path::PathBuf;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{class, msg_send};
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::NSString;

use crate::appkit::pane::clipboard::read_pasteboard_file_urls;

/// `NSDragOperationCopy` bitmask value (`1`).
pub(crate) const NS_DRAG_OPERATION_COPY: usize = 1;
/// `NSDragOperationNone` bitmask value (`0`).
pub(crate) const NS_DRAG_OPERATION_NONE: usize = 0;

/// Registers `public.file-url` dragged types on `view` so macOS Finder and screenshots can be
/// dropped straight onto the native terminal pane.
pub(crate) fn register_file_drag_types(view: &NSView) {
    let file_url_type = NSString::from_str("public.file-url");
    // SAFETY: `+[NSArray arrayWithObject:]` takes a live object and returns a retained array.
    let types: Retained<AnyObject> =
        unsafe { msg_send![class!(NSArray), arrayWithObject: &*file_url_type] };
    // SAFETY: `registerForDraggedTypes:` accepts an `NSArray<NSPasteboardType>` on `NSView`.
    let _: () = unsafe { msg_send![view, registerForDraggedTypes: &*types] };
}

/// Extracts local file paths from an `id<NSDraggingInfo>` passed to `draggingEntered:` or
/// `performDragOperation:`.
pub(crate) fn dropped_paths_from_dragging_info(sender: &AnyObject) -> Vec<PathBuf> {
    // SAFETY: `draggingPasteboard` is a required method on `NSDraggingInfo`.
    let pb: Option<Retained<AnyObject>> = unsafe { msg_send![sender, draggingPasteboard] };
    let Some(pb) = pb else {
        return Vec::new();
    };
    read_pasteboard_file_urls(&pb)
}

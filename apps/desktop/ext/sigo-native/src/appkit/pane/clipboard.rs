//! Native macOS `NSPasteboard` reader/writer for terminal copy & paste (SIGO-1068, NT-02, NT-03,
//! DP-092..097, DP-100).
//!
//! Uses `objc2::msg_send!` directly against `NSPasteboard` so UTF-8 text, PNG/TIFF bitmap images,
//! and Finder file URLs are read in Rust without crossing QuickJS.

use std::path::PathBuf;

use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{class, msg_send};
use nsh_platform_macos::objc2_foundation::{NSArray, NSData, NSString, NSURL};

/// Native pasteboard content inspected during `Cmd+V` / Edit -> Paste.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum NativePasteboardContent {
    /// Copied Finder file URLs (e.g. image files or documents).
    Files(Vec<PathBuf>),
    /// Bitmap image bytes (PNG preferred, or TIFF converted/detected).
    ImagePng(Vec<u8>),
    /// Plain UTF-8 text.
    Text(String),
    /// Empty clipboard.
    Empty,
}

/// Writes UTF-8 `text` to macOS `NSPasteboard.generalPasteboard`.
pub(crate) fn write_general_pasteboard_text(text: &str) -> bool {
    let pb_class = class!(NSPasteboard);
    // SAFETY: `+[NSPasteboard generalPasteboard]` returns the shared AppKit pasteboard.
    let pb: Option<Retained<AnyObject>> = unsafe { msg_send![pb_class, generalPasteboard] };
    let Some(pb) = pb else {
        return false;
    };
    let ns_type = NSString::from_str("public.utf8-plain-text");
    let ns_text = NSString::from_str(text);
    // SAFETY: `clearContents` is a standard `NSPasteboard` method returning the change count.
    let _: isize = unsafe { msg_send![&*pb, clearContents] };
    // SAFETY: `setString:forType:` takes two NSStrings and returns a BOOL.
    let ok: bool = unsafe { msg_send![&*pb, setString: &*ns_text, forType: &*ns_type] };
    ok
}

/// Reads macOS `NSPasteboard.generalPasteboard` prioritizing Finder file URLs, then PNG image
/// data, then UTF-8 text (`DP-097`, `DP-100`).
pub(crate) fn read_general_pasteboard() -> NativePasteboardContent {
    let pb_class = class!(NSPasteboard);
    // SAFETY: `+[NSPasteboard generalPasteboard]` returns the shared AppKit pasteboard.
    let pb: Option<Retained<AnyObject>> = unsafe { msg_send![pb_class, generalPasteboard] };
    let Some(pb) = pb else {
        return NativePasteboardContent::Empty;
    };

    // 1. Check copied Finder file URLs first so pasting a copied image file inserts/uploads its
    //    file path rather than only a bitmap thumbnail (`DP-097`, `DP-100`).
    let file_urls = read_pasteboard_file_urls(&pb);
    if !file_urls.is_empty() {
        return NativePasteboardContent::Files(file_urls);
    }

    // 2. Check PNG image data (`public.png`).
    let png_type = NSString::from_str("public.png");
    // SAFETY: `dataForType:` returns `NSData?` for the given UTI string.
    let png_data: Option<Retained<NSData>> = unsafe { msg_send![&*pb, dataForType: &*png_type] };
    if let Some(data) = png_data {
        let bytes = data.to_vec();
        if !bytes.is_empty() {
            return NativePasteboardContent::ImagePng(bytes);
        }
    }

    // 3. Fall back to plain UTF-8 text (`public.utf8-plain-text` / `NSStringPboardType`).
    let utf8_type = NSString::from_str("public.utf8-plain-text");
    // SAFETY: `stringForType:` returns `NSString?` for the given UTI string.
    let text: Option<Retained<NSString>> = unsafe { msg_send![&*pb, stringForType: &*utf8_type] };
    if let Some(s) = text {
        let owned = s.to_string();
        if !owned.is_empty() {
            return NativePasteboardContent::Text(owned);
        }
    }

    NativePasteboardContent::Empty
}

/// Extracts local file paths from an `NSPasteboard` (used for both pasteboard & drag-and-drop).
pub(crate) fn read_pasteboard_file_urls(pb: &AnyObject) -> Vec<PathBuf> {
    let url_class = class!(NSURL);
    // SAFETY: Creates a 1-element `NSArray` holding `[NSURL class]`.
    let classes: Retained<AnyObject> =
        unsafe { msg_send![class!(NSArray), arrayWithObject: url_class] };
    // SAFETY: `-[NSPasteboard readObjectsForClasses:options:]` takes an NSArray of classes and a
    // nil options dictionary and returns a nullable NSArray of the requested class.
    let objects: Option<Retained<NSArray<NSURL>>> = unsafe {
        msg_send![pb, readObjectsForClasses: &*classes, options: std::ptr::null::<AnyObject>()]
    };
    let Some(urls) = objects else {
        return Vec::new();
    };
    let mut paths = Vec::new();
    for url in &urls {
        // SAFETY: `isFileURL` and `path` are standard `NSURL` properties.
        let is_file: bool = unsafe { msg_send![&*url, isFileURL] };
        if !is_file {
            continue;
        }
        // SAFETY: `path` is a standard `NSURL` property returning an optional `NSString`.
        let path: Option<Retained<NSString>> = unsafe { msg_send![&*url, path] };
        if let Some(p) = path {
            let s = p.to_string();
            if !s.is_empty() {
                paths.push(PathBuf::from(s));
            }
        }
    }
    paths
}

//! Files the Web surface saves (SIGO-1381): a save panel names the place, and what arrives is marked
//! as downloaded, because its bytes come from other people.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt as _;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject};
use nsh_platform_macos::objc2_foundation::{NSString, NSURL};

/// `WKNavigationActionPolicy.download`.
pub(super) const POLICY_DOWNLOAD: isize = 2;

/// Where a file goes: the place the person chose, or nowhere. `automation` has no panel and names a
/// directory in `SIGO_AUTOMATION_DOWNLOADS`.
pub(super) fn destination(suggested: &str, automation: bool) -> Option<PathBuf> {
    let name = file_name(suggested);
    let path = if automation {
        PathBuf::from(std::env::var_os("SIGO_AUTOMATION_DOWNLOADS")?).join(name)
    } else {
        ask(name)?
    };
    // WebKit does not write over a file. The panel has asked about it.
    if let Err(error) = std::fs::remove_file(&path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, "the file at the chosen place could not be replaced");
        return None;
    }
    Some(path)
}

/// The last part of a name that a page suggests, which must not lead out of a directory.
fn file_name(suggested: &str) -> &str {
    Path::new(suggested)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file")
}

/// Runs `NSSavePanel` on the main thread. `None` when the person cancels.
fn ask(name: &str) -> Option<PathBuf> {
    let _main = crate::appkit::require_main_thread();
    let panel_cls = AnyClass::get(c"NSSavePanel")?;
    // SAFETY: `+[NSSavePanel savePanel]` returns a retained panel.
    let panel: Retained<AnyObject> = unsafe { msg_send![panel_cls, savePanel] };
    // SAFETY: `setNameFieldStringValue:` takes an NSString and returns void.
    let _: () = unsafe { msg_send![&panel, setNameFieldStringValue: &*NSString::from_str(name)] };
    // NSModalResponseOK = 1.
    // SAFETY: `runModal` returns an NSModalResponse (NSInteger).
    let response: isize = unsafe { msg_send![&panel, runModal] };
    if response != 1 {
        return None;
    }
    // SAFETY: `URL` returns the nullable retained URL of the chosen place.
    let url: Option<Retained<NSURL>> = unsafe { msg_send![&panel, URL] };
    url?.path().map(|path| PathBuf::from(path.to_string()))
}

/// Marks a file as downloaded, so that macOS checks it before it runs, as it does for a browser.
pub(super) fn mark_downloaded(path: &Path) {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    // Flags of a file from a browser that nobody has approved yet.
    let value = format!("0083;{seconds:x};Sigo;");
    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return;
    };
    // SAFETY: both names are NUL-terminated, and `value` is read for exactly its length.
    let result = unsafe {
        libc::setxattr(
            c_path.as_ptr(),
            c"com.apple.quarantine".as_ptr(),
            value.as_ptr().cast(),
            value.len(),
            0,
            0,
        )
    };
    if result != 0 {
        tracing::warn!(error = %std::io::Error::last_os_error(), "a saved file is not marked as downloaded");
    }
}

#[cfg(test)]
mod tests {
    use super::file_name;

    #[test]
    fn a_suggested_name_stays_in_the_directory() {
        assert_eq!(file_name("trace.zip"), "trace.zip");
        assert_eq!(file_name("../../.zshrc"), ".zshrc");
        assert_eq!(file_name("/etc/hosts"), "hosts");
        assert_eq!(file_name(".."), "file");
        assert_eq!(file_name(""), "file");
    }
}

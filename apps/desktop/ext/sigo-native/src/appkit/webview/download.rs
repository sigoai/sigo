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
    if automation {
        Some(PathBuf::from(std::env::var_os("SIGO_AUTOMATION_DOWNLOADS")?).join(name))
    } else {
        ask(name)
    }
}

/// A file that is being saved. It arrives in a directory of its own and takes its place once it is
/// whole, so a download that fails leaves the file that was there before.
pub(super) struct Download {
    pub(super) place: PathBuf,
    directory: PathBuf,
}

impl Download {
    pub(super) fn begin(place: PathBuf) -> std::io::Result<Self> {
        let directory = replacement_directory(&place)?;
        Ok(Self { place, directory })
    }

    /// Where `WebKit` writes. Nothing is there yet, which it requires.
    pub(super) fn arriving(&self) -> PathBuf {
        self.directory.join("download")
    }

    /// Puts the whole file in its place, over the one that the save panel has asked about.
    pub(super) fn finish(&self) -> std::io::Result<()> {
        let arrived = self.arriving();
        mark_downloaded(&arrived);
        std::fs::rename(arrived, &self.place)
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.directory) {
            tracing::warn!(%error, "the directory of a download is still there");
        }
    }
}

/// What a person reads when a file was not saved.
pub(super) fn not_saved_message(place: &Path) -> String {
    let name = place.file_name().unwrap_or_default().to_string_lossy();
    format!(
        "\u{201c}{name}\u{201d} was not saved. Check your connection and the free space on this Mac, then download it again."
    )
}

/// A new directory on the volume of `place`, from which a file can move there in one step.
fn replacement_directory(place: &Path) -> std::io::Result<PathBuf> {
    const NS_ITEM_REPLACEMENT_DIRECTORY: usize = 99;
    const NS_USER_DOMAIN_MASK: usize = 1;
    let unavailable = || std::io::Error::other("there is no directory for the download");
    let manager_cls = AnyClass::get(c"NSFileManager").ok_or_else(unavailable)?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(&place.to_string_lossy()));
    // SAFETY: `+[NSFileManager defaultManager]` returns the shared retained manager.
    let manager: Retained<AnyObject> = unsafe { msg_send![manager_cls, defaultManager] };
    // SAFETY: the selector takes two NSUInteger values, a live NSURL, a BOOL and an error pointer
    // that may be null, and returns a nullable retained NSURL.
    let directory: Option<Retained<NSURL>> = unsafe {
        msg_send![
            &manager,
            URLForDirectory: NS_ITEM_REPLACEMENT_DIRECTORY,
            inDomain: NS_USER_DOMAIN_MASK,
            appropriateForURL: &*url,
            create: true,
            error: std::ptr::null_mut::<*mut AnyObject>(),
        ]
    };
    directory
        .and_then(|url| url.path())
        .map(|path| PathBuf::from(path.to_string()))
        .ok_or_else(unavailable)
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
fn mark_downloaded(path: &Path) {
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
    use super::{Download, file_name, not_saved_message};

    #[test]
    fn a_file_takes_its_place_only_when_it_is_whole() {
        let home = std::env::temp_dir().join(format!("sigo-download-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let place = home.join("trace.zip");
        std::fs::write(&place, "before").unwrap();

        let failed = Download::begin(place.clone()).unwrap();
        let arriving = failed.arriving();
        assert!(!arriving.exists());
        std::fs::write(&arriving, "ha").unwrap();
        drop(failed);
        assert!(!arriving.exists());
        assert_eq!(std::fs::read_to_string(&place).unwrap(), "before");

        let done = Download::begin(place.clone()).unwrap();
        std::fs::write(done.arriving(), "after").unwrap();
        done.finish().unwrap();
        assert_eq!(std::fs::read_to_string(&place).unwrap(), "after");
        std::fs::remove_dir_all(&home).unwrap();
        assert!(not_saved_message(&place).starts_with("\u{201c}trace.zip\u{201d} was not saved."));
    }

    #[test]
    fn a_suggested_name_stays_in_the_directory() {
        assert_eq!(file_name("trace.zip"), "trace.zip");
        assert_eq!(file_name("../../.zshrc"), ".zshrc");
        assert_eq!(file_name("/etc/hosts"), "hosts");
        assert_eq!(file_name(".."), "file");
        assert_eq!(file_name(""), "file");
    }
}

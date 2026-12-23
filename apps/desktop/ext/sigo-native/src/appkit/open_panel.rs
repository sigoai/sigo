//! The system file picker, for the few places that need the path of a file and not its bytes.

use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
use nsh_platform_macos::objc2_foundation::{NSArray, NSURL};
use tokio::sync::oneshot;

/// Runs `NSOpenPanel` on the main thread. `None` when the person cancels.
pub(crate) fn run(directories: bool, multiple: bool) -> Option<Retained<NSArray<NSURL>>> {
    let _main = super::require_main_thread();
    let panel_cls = AnyClass::get(c"NSOpenPanel")?;
    // SAFETY: `+[NSOpenPanel openPanel]` returns a retained panel.
    let panel: Retained<AnyObject> = unsafe { msg_send![panel_cls, openPanel] };
    // SAFETY: `setCanChooseFiles:` takes a BOOL and returns void.
    let _: () = unsafe { msg_send![&panel, setCanChooseFiles: Bool::YES] };
    // SAFETY: `setCanChooseDirectories:` takes a BOOL and returns void.
    let _: () = unsafe { msg_send![&panel, setCanChooseDirectories: Bool::new(directories)] };
    // SAFETY: `setAllowsMultipleSelection:` takes a BOOL and returns void.
    let _: () = unsafe { msg_send![&panel, setAllowsMultipleSelection: Bool::new(multiple)] };
    // NSModalResponseOK = 1.
    // SAFETY: `runModal` returns an NSModalResponse (NSInteger).
    let response: isize = unsafe { msg_send![&panel, runModal] };
    if response != 1 {
        return None;
    }
    // SAFETY: `URLs` returns the retained array of chosen file URLs.
    Some(unsafe { msg_send![&panel, URLs] })
}

/// Asks for files and folders and returns their paths, empty when the person cancels.
pub(crate) async fn choose_paths() -> Vec<String> {
    choose(true, true).await
}

/// Asks for one file, `None` when the person cancels.
#[cfg(not(feature = "automation"))]
pub(crate) async fn choose_file() -> Option<std::path::PathBuf> {
    choose(false, false).await.pop().map(Into::into)
}

async fn choose(directories: bool, multiple: bool) -> Vec<String> {
    let (tx, rx) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let paths = run(directories, multiple)
            .map(|urls| {
                urls.iter()
                    .filter_map(|url| url.path().map(|path| path.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let _ = tx.send(paths);
    });
    rx.await.unwrap_or_default()
}

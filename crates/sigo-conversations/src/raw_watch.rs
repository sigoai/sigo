//! Minimal recursive OS directory watcher for agent transcripts (ADR-0086).

use std::io;
use std::path::Path;
use std::sync::Arc;

use sigo_platform::fs_watch::{FsEvent, FsWatch, FsWatcherBackend, SystemFsWatcher, WatchScope};
use tokio::sync::mpsc;

#[derive(Debug, Clone, Copy)]
pub struct RawFsEvent;

pub struct RawDirectoryWatcher {
    _watch: FsWatch,
}

impl RawDirectoryWatcher {
    pub fn start(root_path: &Path) -> io::Result<(Self, mpsc::UnboundedReceiver<RawFsEvent>)> {
        let canonical =
            std::fs::canonicalize(root_path).unwrap_or_else(|_| root_path.to_path_buf());
        let (tx, rx) = mpsc::unbounded_channel();
        let sink = Arc::new(move |_event: FsEvent| {
            let _ = tx.send(RawFsEvent);
        });
        let watch = SystemFsWatcher.watch(
            &WatchScope {
                root: canonical,
                excluded: Vec::new(),
            },
            sink,
        )?;
        Ok((Self { _watch: watch }, rx))
    }
}

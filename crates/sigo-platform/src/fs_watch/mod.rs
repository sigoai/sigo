//! Recursive change notifications for one directory tree.

use std::collections::HashSet;
use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FsChange {
    Create,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsEvent {
    Changed {
        path: PathBuf,
        change: FsChange,
    },
    /// The kernel dropped events, so the whole tree may have changed.
    Overflow,
}

/// Receives events on a thread of the backend. It must not block.
pub type FsEventSink = Arc<dyn Fn(FsEvent) + Send + Sync>;

/// Directory tree to watch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchScope {
    /// Canonical path, so it is a prefix of the reported paths.
    pub root: PathBuf,
    /// Directories below `root` whose contents are not reported, most active first: macOS stops
    /// only the first few inside the kernel service.
    pub excluded: Vec<PathBuf>,
}

/// Running subscription. Dropping it stops the events and releases every OS resource.
pub struct FsWatch(#[expect(dead_code, reason = "held only for its Drop")] Box<dyn Send + Sync>);

impl FsWatch {
    /// Wraps the resources whose drop ends the subscription.
    pub fn new(subscription: impl Send + Sync + 'static) -> Self {
        Self(Box::new(subscription))
    }
}

impl fmt::Debug for FsWatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("FsWatch")
    }
}

pub trait FsWatcherBackend: Send + Sync {
    fn watch(&self, scope: &WatchScope, sink: FsEventSink) -> io::Result<FsWatch>;
}

/// FSEvents on macOS, inotify on Linux. Neither wakes the process while the tree is unchanged.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemFsWatcher;

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl FsWatcherBackend for SystemFsWatcher {
    fn watch(&self, scope: &WatchScope, sink: FsEventSink) -> io::Result<FsWatch> {
        platform::watch(scope, sink).map(FsWatch::new)
    }
}

/// Fast test for paths inside excluded directories.
#[cfg_attr(
    not(any(target_os = "linux", target_os = "macos")),
    expect(dead_code, reason = "only the system backends filter")
)]
struct Exclusions {
    root: PathBuf,
    directories: HashSet<PathBuf>,
}

impl Exclusions {
    fn new(scope: &WatchScope) -> Self {
        Self {
            root: scope.root.clone(),
            directories: scope.excluded.iter().cloned().collect(),
        }
    }

    /// Reports whether `path` is an excluded directory or inside one.
    fn contains(&self, path: &Path) -> bool {
        path.ancestors()
            .take_while(|ancestor| *ancestor != self.root)
            .any(|ancestor| self.directories.contains(ancestor))
    }
}

/// Watcher whose events a test sends.
#[cfg(feature = "test-support")]
#[derive(Clone, Default)]
pub struct FakeFsWatcher(Arc<std::sync::Mutex<Vec<(WatchScope, FsEventSink)>>>);

#[cfg(feature = "test-support")]
impl FakeFsWatcher {
    /// Sends `event` to the active watch of `root`. Returns whether there is one.
    pub fn emit(&self, root: &Path, event: FsEvent) -> bool {
        use sigo_types::sync::MutexExt;
        let sink = self
            .0
            .lock_unpoisoned()
            .iter()
            .find(|(scope, _)| scope.root == root)
            .map(|(_, sink)| Arc::clone(sink));
        sink.is_some_and(|sink| {
            sink(event);
            true
        })
    }

    pub fn active_scopes(&self) -> Vec<WatchScope> {
        use sigo_types::sync::MutexExt;
        let active = self.0.lock_unpoisoned();
        active.iter().map(|(scope, _)| scope.clone()).collect()
    }
}

#[cfg(feature = "test-support")]
impl FsWatcherBackend for FakeFsWatcher {
    fn watch(&self, scope: &WatchScope, sink: FsEventSink) -> io::Result<FsWatch> {
        use sigo_types::sync::MutexExt;

        struct Subscription(FakeFsWatcher, FsEventSink);
        impl Drop for Subscription {
            fn drop(&mut self) {
                let mut active = self.0.0.lock_unpoisoned();
                active.retain(|(_, sink)| !Arc::ptr_eq(sink, &self.1));
            }
        }

        let entry = (scope.clone(), Arc::clone(&sink));
        self.0.lock_unpoisoned().push(entry);
        Ok(FsWatch::new(Subscription(self.clone(), sink)))
    }
}

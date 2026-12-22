#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use sigo_platform::fs_watch::{
    FakeFsWatcher, FsChange, FsEvent, FsEventSink, FsWatcherBackend, SystemFsWatcher, WatchScope,
};

const DEADLINE: Duration = Duration::from_secs(20);

struct TempTree(PathBuf);

impl TempTree {
    fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!("sigo-fs-watch-{}-{id}", std::process::id());
        let path = std::env::temp_dir().join(name);
        fs::create_dir_all(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
}

impl Drop for TempTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn event_channel() -> (FsEventSink, Receiver<FsEvent>) {
    let (sender, receiver) = channel();
    let sink = move |event| {
        let _ = sender.send(event);
    };
    (Arc::new(sink), receiver)
}

/// Waits for `change` of `path` and returns the other paths reported before it.
fn wait_for(events: &Receiver<FsEvent>, path: &Path, change: FsChange) -> Vec<PathBuf> {
    let deadline = Instant::now() + DEADLINE;
    let mut others = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match events.recv_timeout(left) {
            Ok(FsEvent::Changed {
                path: changed,
                change: kind,
            }) => {
                if changed == path && kind == change {
                    return others;
                }
                others.push(changed);
            }
            Ok(FsEvent::Overflow) => {}
            Err(error) => panic!(
                "no {change:?} of {}: {error}; saw {others:?}",
                path.display()
            ),
        }
    }
}

#[test]
fn reports_changes_below_the_root_but_not_in_excluded_directories() {
    let tree = TempTree::new();
    let root = &tree.0;
    fs::create_dir_all(root.join("ignored/deep")).unwrap();
    fs::create_dir(root.join("ignored-not")).unwrap();
    let scope = WatchScope {
        root: root.clone(),
        excluded: vec![root.join("ignored")],
    };
    let (sink, events) = event_channel();
    let watch = SystemFsWatcher.watch(&scope, sink).unwrap();

    fs::write(root.join("ignored/deep/noise.txt"), "x").unwrap();
    let file = root.join("ignored-not/file.txt");
    fs::write(&file, "x").unwrap();
    let mut seen = wait_for(&events, &file, FsChange::Update);
    fs::remove_file(&file).unwrap();
    seen.extend(wait_for(&events, &file, FsChange::Delete));
    let inside = |path: &PathBuf| path.starts_with(root.join("ignored"));
    assert!(!seen.iter().any(inside), "{seen:?}");

    drop(watch);
    // The backend released the sink, and with it the only sender.
    let end = std::iter::from_fn(|| Some(events.recv_timeout(DEADLINE))).find_map(Result::err);
    assert_eq!(end, Some(RecvTimeoutError::Disconnected));
}

#[test]
fn follows_directories_created_after_the_start() {
    let tree = TempTree::new();
    let scope = WatchScope {
        root: tree.0.clone(),
        excluded: Vec::new(),
    };
    let (sink, events) = event_channel();
    let _watch = SystemFsWatcher.watch(&scope, sink).unwrap();

    let directory = tree.0.join("new");
    fs::create_dir(&directory).unwrap();
    wait_for(&events, &directory, FsChange::Create);
    let file = directory.join("file.txt");
    fs::write(&file, "x").unwrap();
    wait_for(&events, &file, FsChange::Update);
}

#[test]
fn a_missing_root_does_not_report_events() {
    let tree = TempTree::new();
    let scope = WatchScope {
        root: tree.0.join("missing"),
        excluded: Vec::new(),
    };
    let (sink, events) = event_channel();
    let watch = SystemFsWatcher.watch(&scope, sink);
    drop(watch);
    assert!(events.recv_timeout(DEADLINE).is_err());
}

#[test]
fn fake_delivers_events_until_the_watch_is_dropped() {
    let root = PathBuf::from("/fake");
    let scope = WatchScope {
        root: root.clone(),
        excluded: vec![root.join("target")],
    };
    let fake = FakeFsWatcher::default();
    let (sink, events) = event_channel();
    let watch = fake.watch(&scope, sink).unwrap();
    assert_eq!(fake.active_scopes(), [scope]);
    assert!(fake.emit(&root, FsEvent::Overflow));
    assert_eq!(events.recv().unwrap(), FsEvent::Overflow);

    drop(watch);
    assert!(!fake.emit(&root, FsEvent::Overflow));
    assert_eq!(fake.active_scopes(), Vec::<WatchScope>::new());
}

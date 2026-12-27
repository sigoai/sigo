use super::Command;
use sigo_environment_client::resolve_local_socket_endpoint;
use sigo_platform::fs_watch::{FsEvent, FsWatch, FsWatcherBackend, SystemFsWatcher, WatchScope};
use std::{path::Path, sync::Arc};
use tokio::sync::mpsc;

// A full mailbox already contains work. File notifications only prompt an observation;
// the connection retry and failure paths independently check the service.
pub(super) fn spawn_state_directory_watch(
    state_dir: &Path,
    tx: mpsc::Sender<Command>,
) -> Option<FsWatch> {
    let socket_path = resolve_local_socket_endpoint(state_dir)
        .ok()
        .map(|endpoint| endpoint.path);
    let temp_root = std::env::temp_dir();
    let is_temp_or_private = |path: &Path| {
        path.starts_with("/tmp") || path.starts_with("/private/tmp") || path.starts_with(&temp_root)
    };
    let root = if state_dir.exists() {
        Some(state_dir.to_path_buf())
    } else if let Some(parent) = state_dir.parent()
        && parent.exists()
        && is_temp_or_private(parent)
    {
        Some(parent.to_path_buf())
    } else if let Some(socket_parent) = socket_path.as_ref().and_then(|path| path.parent())
        && socket_parent.exists()
        && is_temp_or_private(socket_parent)
    {
        Some(socket_parent.to_path_buf())
    } else {
        None
    }?;
    let root = std::fs::canonicalize(&root).unwrap_or(root);
    let watch_dir = state_dir.to_path_buf();
    let watch_socket = socket_path;
    let sink = Arc::new(move |event: FsEvent| {
        let relevant = match event {
            FsEvent::Overflow => true,
            FsEvent::Changed { path, .. } => {
                watch_socket.as_ref().is_some_and(|socket| path == *socket)
                    || path == watch_dir
                    || path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name == "daemon.sock" || name == "daemon-health.json")
            }
        };
        if relevant {
            let _ = tx.try_send(Command::StateDirChanged);
        }
    });
    SystemFsWatcher
        .watch(
            &WatchScope {
                root,
                excluded: Vec::new(),
            },
            sink,
        )
        .ok()
}

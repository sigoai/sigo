use super::Command;
use sigo_environment_client::resolve_local_socket_endpoint;
use sigo_platform::fs_watch::{FsEvent, FsWatch, FsWatcherBackend, SystemFsWatcher, WatchScope};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::mpsc;

/// A healthy channel already reports its own closure. Listening to the entire
/// daemon state tree then would process every SQLite and log change for nothing.
pub(super) struct DirectoryWatch {
    path: PathBuf,
    subscription: Option<FsWatch>,
}

impl DirectoryWatch {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            subscription: None,
        }
    }

    pub(super) fn follow(&mut self, connected: bool, commands: &mpsc::WeakSender<Command>) {
        if connected {
            self.subscription = None;
        } else if self.subscription.is_none()
            && let Some(tx) = commands.upgrade()
        {
            self.subscription = spawn_state_directory_watch(&self.path, tx);
        }
    }
}

// A full mailbox already contains work. File notifications only prompt an observation;
// the connection retry and failure paths independently check the service.
fn spawn_state_directory_watch(state_dir: &Path, tx: mpsc::Sender<Command>) -> Option<FsWatch> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_disconnected_client_watches_for_daemon_readiness() {
        let path = std::env::temp_dir().join(format!("sigo-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let (tx, mut rx) = mpsc::channel(8);
        let commands = tx.downgrade();
        let mut watch = DirectoryWatch::new(path.clone());
        watch.follow(true, &commands);
        assert!(watch.subscription.is_none());
        for _ in 0..2 {
            watch.follow(false, &commands);
            assert!(watch.subscription.is_some());
            std::fs::write(path.join("daemon-health.json"), "{}").unwrap();
            let event = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv()).await;
            assert!(matches!(event, Ok(Some(Command::StateDirChanged))));
            watch.follow(true, &commands);
            assert!(watch.subscription.is_none());
        }
        std::fs::remove_dir_all(path).unwrap();
    }
}

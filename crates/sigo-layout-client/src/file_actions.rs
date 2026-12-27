//! Keep a file pane or insertion bound to the original target throughout a picker dialog.

use crate::{FilesRootTarget, LayoutClient, LayoutClientError, SplitDirection};
use sigo_environment_client::FilesTarget;
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::path::PathBuf;

pub struct FileOnComputer {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub path: String,
}

#[derive(Debug, thiserror::Error)]
pub enum FileActionError {
    #[error("the file is on another computer than the open panes")]
    DifferentTarget,
    #[error("a file pane needs an absolute path")]
    RelativePath,
    #[error("no focused Pane")]
    NoFocusedPane,
    #[error("Could not insert the file. Select an open terminal and try again.")]
    NoTerminal,
    #[error(
        "Could not insert the file. Check that the file can be read and the terminal is connected, then try again."
    )]
    NotInserted,
    #[error(transparent)]
    Layout(#[from] LayoutClientError),
}

#[derive(Debug, PartialEq, Eq)]
pub struct FileDestination {
    pub pane_id: PaneId,
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

pub trait FileActionPort: Sync {
    fn destination(&self, pane: &PaneId) -> Option<FileDestination>;
    fn choose_file(&self) -> BoxFuture<'_, Option<PathBuf>>;
    fn insert(&self, destination: &FileDestination, path: PathBuf) -> Result<(), FileActionError>;
    fn focus(&self, pane: PaneId) -> BoxFuture<'_, ()>;
}

impl LayoutClient {
    pub async fn open_target_file(
        &self,
        shown: &FilesTarget,
        file: FileOnComputer,
        direction: SplitDirection,
        root: Option<FilesRootTarget>,
    ) -> Result<(), FileActionError> {
        if shown.environment_id() != &file.environment_id
            || shown.core_id() != &file.core_id
            || self.core_id() != &file.core_id
        {
            return Err(FileActionError::DifferentTarget);
        }
        if !file.path.starts_with('/') {
            return Err(FileActionError::RelativePath);
        }
        let scene = self.snapshot();
        let origin = root
            .and_then(|target| {
                let pane = target.origin_pane_id?;
                scene.model.locate_pane(&pane)?;
                Some((target.space_id, target.tab_id?, pane))
            })
            .or_else(|| {
                Some((
                    scene.active_space_id?,
                    scene.active_tab_id?,
                    scene.focused_pane_id?,
                ))
            })
            .ok_or(FileActionError::NoFocusedPane)?;
        self.open_file_pane(origin, file.path, direction).await?;
        Ok(())
    }
}

pub async fn insert_file(
    port: &dyn FileActionPort,
    pane_id: Option<PaneId>,
) -> Result<(), FileActionError> {
    let destination = pane_id
        .and_then(|pane| port.destination(&pane))
        .ok_or(FileActionError::NoTerminal)?;
    let Some(path) = port.choose_file().await else {
        return Ok(());
    };
    if port.destination(&destination.pane_id).as_ref() != Some(&destination) {
        return Err(FileActionError::NoTerminal);
    }
    port.insert(&destination, path)?;
    port.focus(destination.pane_id).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[derive(Default)]
    struct Replaced {
        replaced: AtomicBool,
    }

    impl FileActionPort for Replaced {
        fn destination(&self, pane: &PaneId) -> Option<FileDestination> {
            let terminal = if self.replaced.load(Ordering::Acquire) {
                "next"
            } else {
                "first"
            };
            Some(FileDestination {
                pane_id: pane.clone(),
                environment_id: "env".parse().unwrap(),
                core_id: "core".parse().unwrap(),
                terminal_id: terminal.parse().unwrap(),
            })
        }

        fn choose_file(&self) -> BoxFuture<'_, Option<PathBuf>> {
            Box::pin(async {
                self.replaced.store(true, Ordering::Release);
                Some(PathBuf::from("/file"))
            })
        }

        fn insert(&self, _: &FileDestination, _: PathBuf) -> Result<(), FileActionError> {
            panic!("a replacement terminal must not receive the file")
        }

        fn focus(&self, _: PaneId) -> BoxFuture<'_, ()> {
            panic!("a replacement terminal must not take focus")
        }
    }

    #[tokio::test]
    async fn a_replaced_terminal_cannot_receive_a_file_from_an_open_panel() {
        let port = Replaced::default();
        let result = insert_file(&port, Some("pane".parse().unwrap())).await;
        assert!(matches!(result, Err(FileActionError::NoTerminal)));
    }
}

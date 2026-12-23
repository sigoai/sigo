//! One gate for every action that hands a local path to macOS (SIGO-1211): `Open in Finder`,
//! `Reveal in Finder`, and `Open in editor`.
//!
//! [`LocalFileCommand::resolve`] checks the path for the requested action, and only a resolved
//! command can run. Opening never starts an app: packages are refused, and executable files open as
//! text.

use std::path::{Path, PathBuf};

use thiserror::Error;

use crate::state::ShellStore;

/// What the user asked macOS to do with a local path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalFileAction {
    /// Opens the folder itself in Finder (Decision 0148).
    OpenFolder,
    /// Selects the item in Finder without opening it. A symbolic link is selected itself.
    Reveal,
    /// Opens a file in its default app.
    OpenFile,
}

/// Why a local file action did not happen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum LocalFileError {
    #[error("the path is not absolute or contains control characters")]
    InvalidPath,
    #[error("the file or folder no longer exists or cannot be read")]
    NotFound,
    #[error("the path is not a file")]
    NotFile,
    #[error("the path is not a folder")]
    NotDirectory,
    #[error("the folder is an app or another package")]
    Package,
    #[error("only local files can be opened on this computer")]
    NotLocal,
    #[error("macOS could not open the item")]
    Failed,
}

impl LocalFileError {
    /// Stable code read by TSX (`LocalFileFailure` in `src/files/local-file-actions.ts`).
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidPath => "invalid_path",
            Self::NotFound => "not_found",
            Self::NotFile => "not_file",
            Self::NotDirectory => "not_directory",
            Self::Package => "package",
            Self::NotLocal => "not_local",
            Self::Failed => "failed",
        }
    }
}

/// A checked `open` invocation. Only [`LocalFileCommand::resolve`] builds one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalFileCommand {
    flag: Option<&'static str>,
    path: PathBuf,
}

impl LocalFileCommand {
    /// Checks that `path` is absolute, has no control characters, exists, and fits `action`.
    pub fn resolve(action: LocalFileAction, path: &str) -> Result<Self, LocalFileError> {
        let target = Path::new(path);
        if !target.is_absolute() || path.chars().any(char::is_control) {
            return Err(LocalFileError::InvalidPath);
        }
        let flag = match action {
            // Reads the link itself, so a dangling link can still be selected.
            LocalFileAction::Reveal => {
                std::fs::symlink_metadata(target).map_err(|_| LocalFileError::NotFound)?;
                Some("-R")
            }
            LocalFileAction::OpenFolder => {
                let real = target
                    .canonicalize()
                    .map_err(|_| LocalFileError::NotFound)?;
                if !real.is_dir() {
                    return Err(LocalFileError::NotDirectory);
                }
                if is_package(target) || is_package(&real) {
                    return Err(LocalFileError::Package);
                }
                None
            }
            LocalFileAction::OpenFile => {
                let metadata = std::fs::metadata(target).map_err(|_| LocalFileError::NotFound)?;
                if !metadata.is_file() {
                    return Err(LocalFileError::NotFile);
                }
                // The default app of a `.command` file or a binary is Terminal, which runs it.
                is_executable(&metadata).then_some("-t")
            }
        };
        Ok(Self {
            flag,
            path: target.to_path_buf(),
        })
    }

    /// Arguments passed to `/usr/bin/open`.
    #[must_use]
    pub fn args(&self) -> Vec<String> {
        self.flag
            .map(str::to_owned)
            .into_iter()
            .chain([self.path.to_string_lossy().into_owned()])
            .collect()
    }

    /// Runs `open` and waits for it to accept the item. Test and automation builds record the
    /// arguments instead of launching anything.
    pub fn run(&self, store: &ShellStore) -> Result<(), LocalFileError> {
        let automation = store
            .snapshot()
            .map_err(|_| LocalFileError::Failed)?
            .automation_active;
        if automation || cfg!(test) {
            return store
                .with_hooks_mut(|hooks| hooks.local_file_opens.push(self.args()))
                .map_err(|_| LocalFileError::Failed);
        }
        let status = std::process::Command::new("/usr/bin/open")
            .args(self.args())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        match status {
            Ok(status) if status.success() => Ok(()),
            _ => Err(LocalFileError::Failed),
        }
    }
}

/// Whether Finder treats this folder as one item, such as an app, whose default action is to
/// launch or open it.
fn is_package(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        crate::appkit::is_file_package(path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        path.extension().is_some_and(|ext| ext == "app")
    }
}

fn is_executable(metadata: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        false
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    const ACTIONS: [LocalFileAction; 3] = [
        LocalFileAction::OpenFolder,
        LocalFileAction::Reveal,
        LocalFileAction::OpenFile,
    ];

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("sigo-local-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("folder")).unwrap();
            std::fs::create_dir_all(root.join("Tool.app/Contents")).unwrap();
            std::fs::write(root.join("notes.txt"), "hi").unwrap();
            std::fs::write(root.join("run.command"), "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(
                root.join("run.command"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
            for (target, link) in [
                ("folder", "folder-link"),
                ("Tool.app", "app-link"),
                ("notes.txt", "file-link"),
                ("missing", "dangling-link"),
            ] {
                symlink(root.join(target), root.join(link)).unwrap();
            }
            Self(root)
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().into_owned()
        }

        fn args(&self, action: LocalFileAction, name: &str) -> Result<Vec<String>, LocalFileError> {
            LocalFileCommand::resolve(action, &self.path(name)).map(|command| command.args())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn every_action_refuses_relative_missing_and_control_character_paths() {
        let fixture = Fixture::new();
        let with_newline = fixture.path("folder\n");
        std::fs::create_dir(&with_newline).unwrap();
        for action in ACTIONS {
            for path in [
                "",
                "  ",
                "folder",
                "~/folder",
                "-R",
                "-a/Tool",
                &with_newline,
            ] {
                assert_eq!(
                    LocalFileCommand::resolve(action, path),
                    Err(LocalFileError::InvalidPath),
                    "{action:?} {path:?}"
                );
            }
            assert_eq!(
                fixture.args(action, "missing"),
                Err(LocalFileError::NotFound)
            );
        }
    }

    #[test]
    fn open_folder_takes_folders_and_links_to_them_but_not_files_or_packages() {
        let fixture = Fixture::new();
        let action = LocalFileAction::OpenFolder;
        for name in ["folder", "folder-link"] {
            assert_eq!(fixture.args(action, name), Ok(vec![fixture.path(name)]));
        }
        assert_eq!(
            fixture.args(action, "notes.txt"),
            Err(LocalFileError::NotDirectory)
        );
        for name in ["Tool.app", "app-link"] {
            assert_eq!(fixture.args(action, name), Err(LocalFileError::Package));
        }
    }

    #[test]
    fn reveal_selects_the_item_itself_without_following_links() {
        let fixture = Fixture::new();
        for name in ["notes.txt", "Tool.app", "file-link", "dangling-link"] {
            assert_eq!(
                fixture.args(LocalFileAction::Reveal, name),
                Ok(vec![String::from("-R"), fixture.path(name)])
            );
        }
    }

    #[test]
    fn open_file_takes_files_only_and_never_runs_an_executable() {
        let fixture = Fixture::new();
        let action = LocalFileAction::OpenFile;
        for name in ["notes.txt", "file-link"] {
            assert_eq!(fixture.args(action, name), Ok(vec![fixture.path(name)]));
        }
        for name in ["folder", "Tool.app", "app-link"] {
            assert_eq!(fixture.args(action, name), Err(LocalFileError::NotFile));
        }
        assert_eq!(
            fixture.args(action, "run.command"),
            Ok(vec![String::from("-t"), fixture.path("run.command")])
        );
    }
}

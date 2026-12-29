//! The `sigo` command: a symlink to the runtime that the store selects, so an update reaches it by
//! itself. Every installer of a runtime installs it (ADR-0125).

use std::fs;
use std::io;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use sigo_host_state::runtime_store_dir;
use sigo_types::update_lines::CommandOutcome;
use uuid::Uuid;

use crate::service::installed_runtime_version;
use crate::shell_path;

const NAME: &str = "sigo";

/// How the script starts that Sigo 0.1.35 and older installed in place of the symlink.
const OLD_SCRIPT_START: &str = "#!/bin/sh\n# Installed by Sigo.";

/// What is at the path of the command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandState {
    /// The command that this version installs.
    Installed,
    /// The script of an older Sigo, which an installation replaces.
    Outdated,
    /// A file of someone else. Sigo never changes it.
    Occupied,
    Missing,
}

/// The `sigo` command in one directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SigoCommand {
    path: PathBuf,
    target: PathBuf,
}

impl SigoCommand {
    /// The command in `~/.local/bin`.
    pub fn of_home(home: &Path) -> Self {
        Self::in_directory(home, &home.join(shell_path::COMMAND_DIR))
    }

    pub fn in_directory(home: &Path, directory: &Path) -> Self {
        Self {
            path: directory.join(NAME),
            target: runtime_store_dir(home).join("current").join(NAME),
        }
    }

    pub fn state(&self) -> io::Result<CommandState> {
        let kind = match fs::symlink_metadata(&self.path) {
            Ok(metadata) => metadata.file_type(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(CommandState::Missing);
            }
            Err(error) => return Err(error),
        };
        if kind.is_symlink() {
            return Ok(if fs::read_link(&self.path)? == self.target {
                CommandState::Installed
            } else {
                CommandState::Occupied
            });
        }
        let is_old_script = kind.is_file()
            && fs::read(&self.path)
                .is_ok_and(|contents| contents.starts_with(OLD_SCRIPT_START.as_bytes()));
        Ok(if is_old_script {
            CommandState::Outdated
        } else {
            CommandState::Occupied
        })
    }

    /// Installs the command, unless something else has its name.
    pub fn install(&self) -> CommandOutcome {
        let path = self.path.to_string_lossy().into_owned();
        match self.link() {
            Ok(CommandState::Occupied) => CommandOutcome::Occupied { path },
            Ok(_) => CommandOutcome::Installed { path },
            Err(error) => CommandOutcome::Failed {
                path,
                message: error.to_string(),
            },
        }
    }

    /// Returns what is at the path afterwards.
    fn link(&self) -> io::Result<CommandState> {
        match self.state()? {
            state @ (CommandState::Installed | CommandState::Occupied) => return Ok(state),
            CommandState::Outdated => {
                let staged = self
                    .path
                    .with_file_name(format!(".sigo-{}", Uuid::new_v4().simple()));
                symlink(&self.target, &staged)?;
                fs::rename(&staged, &self.path).inspect_err(|_| {
                    let _ = fs::remove_file(&staged);
                })?;
            }
            CommandState::Missing => {
                if let Some(directory) = self.path.parent() {
                    fs::create_dir_all(directory)?;
                }
                match symlink(&self.target, &self.path) {
                    // Another installer was faster. Only a look tells whose it is.
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                        return self.state();
                    }
                    result => result?,
                }
            }
        }
        Ok(CommandState::Installed)
    }

    /// Removes the command that Sigo installed, and nothing else.
    fn remove(&self) -> io::Result<()> {
        match self.state()? {
            CommandState::Installed | CommandState::Outdated => fs::remove_file(&self.path),
            CommandState::Occupied | CommandState::Missing => Ok(()),
        }
    }
}

/// Installs `~/.local/bin/sigo` and puts that directory on the `PATH` of new terminals. `None`
/// when no runtime is installed that the command could run. It can wait for the login shell.
pub fn install_command(home: &Path) -> Option<CommandOutcome> {
    installed_runtime_version(home)?;
    let outcome = SigoCommand::of_home(home).install();
    let CommandOutcome::Installed { path } = outcome else {
        return Some(outcome);
    };
    Some(match shell_path::configure(home) {
        Ok(()) => CommandOutcome::Installed { path },
        Err(error) => {
            tracing::warn!(%error, "could not put the sigo command on PATH");
            CommandOutcome::NotOnPath { path }
        }
    })
}

/// Undoes [`install_command`].
pub fn remove_command(home: &Path) -> io::Result<()> {
    let removed = SigoCommand::of_home(home).remove();
    shell_path::restore(home).and(removed)
}

#[cfg(test)]
#[path = "command_tests.rs"]
mod tests;

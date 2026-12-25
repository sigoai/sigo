//! The `sigo` command: a script that runs whatever runtime the store selects. Installing it changes
//! neither the runtime store nor the Host daemon service.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use uuid::Uuid;

const COMMAND_SHIM_CONTENTS: &str = r#"#!/bin/sh
# Installed by Sigo. Resolve current once before executing it.
unset CDPATH

unavailable() {
  printf '%s\n' 'The Sigo runtime is unavailable. Restore it with sigo update from a trusted Sigo installer.' >&2
  exit 1
}

if [ -n "${SIGO_RUNTIME_DIR:-}" ]; then
  runtime_root="$SIGO_RUNTIME_DIR"
else
  case "${HOME:-}" in
    /*) runtime_root="$HOME/.sigo-host/runtime" ;;
    *) printf '%s\n' 'Set HOME to an absolute path before starting Sigo.' >&2; exit 1 ;;
  esac
fi

store=$(cd -P -- "$runtime_root" 2>/dev/null && pwd -P) || unavailable
[ -d "$store/versions" ] && [ ! -L "$store/versions" ] && [ -L "$store/current" ] || unavailable
target=$(cd -P -- "$store/current" 2>/dev/null && pwd -P) || unavailable
case "$target" in
  "$store/versions/"*) version=${target#"$store/versions/"} ;;
  *) unavailable ;;
esac
case "$version" in
  ""|[!A-Za-z0-9]*|*[!A-Za-z0-9.+_-]*) unavailable ;;
esac
[ -f "$target/sigo" ] && [ ! -L "$target/sigo" ] && [ -x "$target/sigo" ] || unavailable
exec "$target/sigo" "$@"
"#;

/// A failure to install the `sigo` command into a directory.
#[derive(Debug, thiserror::Error)]
pub enum CommandShimError {
    #[error("Choose an absolute path for the Sigo command.")]
    PathNotAbsolute,
    #[error("A different command already exists at the selected path.")]
    Occupied,
    #[error("Could not create command directory: {0}")]
    CreateDirectory(std::io::Error),
    #[error("Could not inspect target command path: {0}")]
    Inspect(std::io::Error),
    #[error("Could not prepare command installation directory: {0}")]
    Prepare(std::io::Error),
    #[error("Could not write command shim: {0}")]
    Write(std::io::Error),
    #[error("Could not set command shim permissions: {0}")]
    SetPermissions(std::io::Error),
    #[error("Could not sync command shim: {0}")]
    Sync(std::io::Error),
    #[error("Could not publish command shim: {0}")]
    Publish(std::io::Error),
}

impl IntoDomainError for CommandShimError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::PathNotAbsolute => (ErrorKind::InvalidArgument, "command_path_invalid"),
            Self::Occupied => (ErrorKind::AlreadyExists, "command_path_occupied"),
            Self::CreateDirectory(_)
            | Self::Inspect(_)
            | Self::Prepare(_)
            | Self::Write(_)
            | Self::SetPermissions(_)
            | Self::Sync(_)
            | Self::Publish(_) => (ErrorKind::Internal, "command_install_failed"),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

/// Installs the Sigo command shim into `directory` without clobbering any unrelated command.
pub fn install_command_shim(directory: &Path) -> Result<PathBuf, CommandShimError> {
    if !directory.is_absolute() || directory.to_string_lossy().chars().any(char::is_control) {
        return Err(CommandShimError::PathNotAbsolute);
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o755);
    builder
        .create(directory)
        .map_err(CommandShimError::CreateDirectory)?;

    let target = directory.join("sigo");
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            if meta.file_type().is_file()
                && fs::read_to_string(&target).ok().as_deref() == Some(COMMAND_SHIM_CONTENTS)
            {
                return Ok(target);
            }
            return Err(CommandShimError::Occupied);
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(CommandShimError::Inspect(err)),
    }

    let tmp_dir = directory.join(format!(
        ".sigo-install-{}",
        &Uuid::new_v4().simple().to_string()[..12]
    ));
    fs::create_dir(&tmp_dir).map_err(CommandShimError::Prepare)?;
    let staging = tmp_dir.join("sigo");

    let install_res = (|| -> Result<(), CommandShimError> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o755);
        let mut file = opts.open(&staging).map_err(CommandShimError::Write)?;
        file.write_all(COMMAND_SHIM_CONTENTS.as_bytes())
            .map_err(CommandShimError::Write)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o755))
            .map_err(CommandShimError::SetPermissions)?;
        file.sync_all().map_err(CommandShimError::Sync)?;
        drop(file);
        // Publish via hard_link so we never overwrite an entry created concurrently by another installer.
        fs::hard_link(&staging, &target).map_err(|err| {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                CommandShimError::Occupied
            } else {
                CommandShimError::Publish(err)
            }
        })?;
        Ok(())
    })();

    let _ = fs::remove_dir_all(&tmp_dir);
    install_res.map(|()| target)
}

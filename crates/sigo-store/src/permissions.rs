use std::fs;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

use crate::error::StoreError;

/// Ensures `dir` exists as a real, owner-only (`0700`) directory (never a symlink).
pub fn ensure_private_dir(dir: &Path) -> Result<(), StoreError> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            verify_private_dir_meta(dir, &meta)?;
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            builder.mode(0o700);
            builder.create(dir)?;
            let meta = fs::symlink_metadata(dir)?;
            verify_private_dir_meta(dir, &meta)?;
            Ok(())
        }
        Err(err) => Err(StoreError::Io(err)),
    }
}

/// Validates that an existing directory has owner-only permissions (`mode & 0o077 == 0`)
/// and is owned by the current effective UID.
pub fn verify_private_dir_meta(dir: &Path, meta: &fs::Metadata) -> Result<(), StoreError> {
    if !meta.file_type().is_dir() {
        return Err(StoreError::InvalidPermissions {
            path: dir.to_path_buf(),
            reason: "path is not a real directory".to_owned(),
        });
    }
    #[cfg(unix)]
    {
        let euid = current_euid();
        if meta.uid() != euid {
            return Err(StoreError::InvalidPermissions {
                path: dir.to_path_buf(),
                reason: format!("directory owned by uid {}, expected {euid}", meta.uid()),
            });
        }
        let mode = meta.permissions().mode() & 0o777;
        if (mode & 0o077) != 0 {
            return Err(StoreError::InvalidPermissions {
                path: dir.to_path_buf(),
                reason: format!("directory mode {mode:04o} is accessible to group or other"),
            });
        }
    }
    Ok(())
}

/// Restricts an existing file to owner-only read/write (`0600`) on Unix.
pub fn enforce_private_file_mode(path: &Path) -> Result<(), StoreError> {
    #[cfg(unix)]
    {
        if path.exists() {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

#[cfg(unix)]
pub fn current_euid() -> u32 {
    // SAFETY: `geteuid` has no preconditions and always succeeds.
    unsafe { libc::geteuid() }
}

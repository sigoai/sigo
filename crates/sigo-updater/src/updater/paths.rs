use super::UpdateError;
use sigo_platform::host::effective_user_id;
use std::fs::{self, File};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::Path;
pub(super) fn ensure_private_directory(path: &Path) -> Result<(), UpdateError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.file_type().is_dir() {
                return Err(UpdateError::InvalidRuntimeStore(format!(
                    "The Sigo runtime path must be a real directory: {}",
                    path.display()
                )));
            }
            #[cfg(unix)]
            {
                if meta.uid() != effective_user_id() || (meta.permissions().mode() & 0o022) != 0 {
                    return Err(UpdateError::InvalidRuntimeStore(
                        "The Sigo runtime directory must be private to this user.".to_owned(),
                    ));
                }
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => create_private_dir_exact(path),
        Err(err) => Err(UpdateError::Io(err)),
    }
}

pub(super) fn create_private_dir_exact(path: &Path) -> Result<(), UpdateError> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(path)?;
    #[cfg(unix)]
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

pub(super) fn read_symlink_target(path: &Path) -> Result<Option<String>, UpdateError> {
    match fs::read_link(path) {
        Ok(target) => Ok(Some(target.to_string_lossy().into_owned())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(UpdateError::Io(err)),
    }
}

pub(super) fn cleanup_abandoned_scratch(root: &Path) {
    let pending = root.join("pending");
    if let Ok(Some(target)) = read_symlink_target(&pending) {
        let _ = fs::remove_file(&pending);
        if is_scratch_name(&target) {
            let _ = fs::remove_dir_all(root.join(target));
        }
    }
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if let Some(name_str) = name.to_str()
                && is_scratch_name(name_str)
            {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}

fn is_scratch_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(".update-") else {
        return false;
    };
    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub(super) fn is_valid_staged_release_dir(dir: &Path) -> Result<bool, UpdateError> {
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(UpdateError::Io(err)),
    };
    if !meta.file_type().is_dir() {
        return Ok(false);
    }
    #[cfg(unix)]
    if meta.uid() != effective_user_id() || (meta.permissions().mode() & 0o022) != 0 {
        return Err(UpdateError::InvalidRuntimeStore(
            "The staged Sigo runtime directory is invalid.".to_owned(),
        ));
    }
    let exe = dir.join("sigo");
    let exe_meta = match fs::symlink_metadata(&exe) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(UpdateError::Io(err)),
    };
    if !exe_meta.file_type().is_file() {
        return Ok(false);
    }
    #[cfg(unix)]
    if (exe_meta.permissions().mode() & 0o111) == 0 || (exe_meta.permissions().mode() & 0o022) != 0
    {
        return Ok(false);
    }
    Ok(true)
}

pub(super) fn copy_dir_no_symlinks(src: &Path, dst: &Path) -> Result<(), UpdateError> {
    create_private_dir_exact(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path)?;
        let file_type = meta.file_type();
        if file_type.is_symlink() {
            return Err(UpdateError::InvalidRuntimeStore(format!(
                "Refusing to copy symlink in web assets: {}",
                src_path.display()
            )));
        }
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_no_symlinks(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            let mut src_file = File::open(&src_path)?;
            let mut dst_file = File::create(&dst_path)?;
            std::io::copy(&mut src_file, &mut dst_file)?;
            #[cfg(unix)]
            fs::set_permissions(&dst_path, fs::Permissions::from_mode(0o644))?;
        }
    }
    Ok(())
}

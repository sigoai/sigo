use super::{
    MAX_ID_LEN, MAX_PATH_LEN, Path, PathKind, StatusCode, TerminalRef, Trailer, codes, fs,
};

// ---------------------------------------------------------------------------
// Path, validation, and OS helpers
// ---------------------------------------------------------------------------

pub(super) fn local_path_kind(path: &str) -> Result<PathKind, ()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_dir() {
                Ok(PathKind::Directory)
            } else {
                Ok(PathKind::Other)
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(PathKind::Missing),
        Err(_) => Err(()),
    }
}

pub(super) fn canonicalize_path(path: &str) -> std::io::Result<String> {
    Ok(fs::canonicalize(path)?.to_string_lossy().into_owned())
}

pub(super) fn same_root_or_canonical(a: &str, b: &str) -> bool {
    let ta = a.trim_end_matches('/');
    let tb = b.trim_end_matches('/');
    if ta == tb {
        return true;
    }
    let ca = fs::canonicalize(ta).ok();
    let cb = fs::canonicalize(tb).ok();
    ca.is_some() && ca == cb
}

pub(super) fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

pub(super) fn path_basename(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return path.to_owned();
    }
    Path::new(trimmed)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map_or_else(|| trimmed.to_owned(), ToOwned::to_owned)
}

pub(super) fn is_valid_absolute_file_path(file_path: &str) -> bool {
    if file_path.is_empty() || file_path.len() > MAX_PATH_LEN || file_path.contains('\0') {
        return false;
    }
    let bytes = file_path.as_bytes();
    file_path.starts_with('/')
        || matches!(bytes, [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic())
}

pub(super) fn parent_directory_of_file(file_path: &str) -> String {
    Path::new(file_path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/".to_owned())
}

pub(super) fn login_shell() -> String {
    #[cfg(unix)]
    if let Ok(Some(user)) = sigo_platform::host::current_user()
        && let Some(shell) = user.shell.to_str()
        && !shell.is_empty()
    {
        return shell.to_owned();
    }
    if let Ok(shell) = std::env::var("SHELL")
        && !shell.is_empty()
    {
        return shell;
    }
    "/bin/sh".to_owned()
}

pub(super) fn invalid_req(msg: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, msg)
}

pub(super) fn terminal_unavailable() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::TERMINAL_UNAVAILABLE,
        "Terminal unavailable.",
    )
}

pub(super) fn validate_id(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

pub(super) fn validate_path(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_PATH_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

pub(super) fn validate_scratch_ref(
    reference: &TerminalRef,
) -> Result<sigo_types::id::TerminalRef, Trailer> {
    validate_id(&reference.environment_id, "reference.environment_id")?;
    validate_id(&reference.core_id, "reference.core_id")?;
    validate_id(&reference.terminal_id, "reference.terminal_id")?;
    Ok(sigo_types::id::TerminalRef {
        core_id: reference
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?,
        terminal_id: reference
            .terminal_id
            .parse()
            .map_err(|_| invalid_req("Invalid terminal_id."))?,
    })
}

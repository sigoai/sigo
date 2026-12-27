//! Canonical state directory, runtime store, and local Unix socket path helpers (ADR-0062, ADR-0072).

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};

use sigo_platform::digest::sha256_hex;
#[cfg(unix)]
use sigo_platform::host::effective_user_id;

/// New Rust Host daemon default state directory name under `$HOME` (zero migration from legacy `~/.sigo`).
pub const DEFAULT_STATE_DIR_NAME: &str = ".sigo-host";

/// Filename of the native local Unix socket when it fits directly inside the state directory.
pub const DAEMON_SOCKET_FILE: &str = "daemon.sock";

/// Owner-only Protobuf handoff state filename inside `<state_dir>`.
pub const HANDOFF_STATE_FILE: &str = "handoff.pb";

/// Environment variable pointing a newly spawned daemon process to its handoff state file.
pub const ENV_HANDOFF_PATH: &str = "SIGO_HANDOFF_PATH";

/// Current wall-clock timestamp in milliseconds since the Unix epoch.
pub fn now_ms_u64() -> u64 {
    use sigo_types::time::{Clock, SystemClock};
    u64::try_from(SystemClock.now().0).unwrap_or(0)
}

/// Safe direct Unix socket path length ceiling leaving room for generation suffixes and NUL byte.
#[cfg(target_os = "macos")]
pub const MAX_DIRECT_SOCKET_PATH_BYTES: usize = 96;

#[cfg(not(target_os = "macos"))]
pub const MAX_DIRECT_SOCKET_PATH_BYTES: usize = 100;

/// Resolved local Unix socket endpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SocketEndpoint {
    pub path: PathBuf,
    pub is_fallback: bool,
}

/// Structured failure from inspecting native Unix socket permissions (`sigo doctor`).
#[derive(Debug)]
pub enum SocketPermissionError {
    Missing,
    UnsafeMode {
        path: PathBuf,
        expected_mode: &'static str,
    },
    WrongOwner {
        path: PathBuf,
    },
    UnexpectedFile {
        path: PathBuf,
    },
    Unreadable(std::io::Error),
}

impl fmt::Display for SocketPermissionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing => f.write_str("native socket does not exist"),
            Self::UnsafeMode {
                path,
                expected_mode,
            } => write!(
                f,
                "unsafe permissions on {}: expected mode {expected_mode}",
                path.display()
            ),
            Self::WrongOwner { path } => write!(f, "wrong owner on {}", path.display()),
            Self::UnexpectedFile { path } => {
                write!(f, "unexpected filesystem entry at {}", path.display())
            }
            Self::Unreadable(error) => write!(f, "could not inspect native socket: {error}"),
        }
    }
}

impl std::error::Error for SocketPermissionError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unreadable(error) => Some(error),
            _ => None,
        }
    }
}

impl From<std::io::Error> for SocketPermissionError {
    fn from(error: std::io::Error) -> Self {
        Self::Unreadable(error)
    }
}

/// Returns the Rust CLI and Host daemon state directory.
///
/// Honors `SIGO_STATE_DIR` when set and non-empty; otherwise uses `<HOME>/.sigo-host`
/// (completely distinct from the legacy TypeScript `~/.sigo` directory).
pub fn default_state_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("SIGO_STATE_DIR")
        && !explicit.is_empty()
    {
        return PathBuf::from(explicit);
    }
    installed_state_dir()
}

/// Returns `<HOME>/.sigo-host`, the state directory of the Installed environment (ADR-0100),
/// whatever `SIGO_STATE_DIR` says.
pub fn installed_state_dir() -> PathBuf {
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(DEFAULT_STATE_DIR_NAME);
    }
    PathBuf::from(DEFAULT_STATE_DIR_NAME)
}

/// Returns the Rust runtime store directory for signed releases (`<HOME>/.sigo-host/runtime`).
pub fn runtime_store_dir(home: &Path) -> PathBuf {
    if let Ok(explicit) = std::env::var("SIGO_RUNTIME_DIR")
        && !explicit.is_empty()
    {
        return PathBuf::from(explicit);
    }
    home.join(DEFAULT_STATE_DIR_NAME).join("runtime")
}

/// The path of `executable` that still names a Sigo runtime after an update: a selected release is
/// `<runtime store>/current/sigo`, whichever version that is by then.
pub fn lasting_executable(executable: &Path) -> PathBuf {
    let launcher = executable
        .parent()
        .and_then(Path::parent)
        .filter(|versions| versions.ends_with("versions"))
        .and_then(Path::parent)
        .map(|store| store.join("current").join("sigo"))
        .filter(|launcher| {
            let real = fs::canonicalize(launcher).ok();
            real.is_some() && real == fs::canonicalize(executable).ok()
        });
    launcher.unwrap_or_else(|| executable.to_path_buf())
}

/// Resolves an absolute path by canonicalizing the deepest existing ancestor and appending
/// any remaining components. Does not create missing directories.
pub fn canonical_path(path: &Path) -> std::io::Result<PathBuf> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    canonicalize_prefix(&abs)
}

fn canonicalize_prefix(path: &Path) -> std::io::Result<PathBuf> {
    match fs::canonicalize(path) {
        Ok(real) => Ok(real),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let Some(parent) = path.parent() else {
                return Ok(path.to_path_buf());
            };
            if parent == path {
                return Ok(path.to_path_buf());
            }
            let base = canonicalize_prefix(parent)?;
            match path.file_name() {
                Some(name) => Ok(base.join(name)),
                None => Ok(base),
            }
        }
        Err(err) => Err(err),
    }
}

/// Computes the local Unix socket path for `state_dir`.
///
/// Prefers `<canonical_state_dir>/daemon.sock` when within platform `sun_path` limits;
/// falls back to `/tmp/sigo-<euid>/<sha256(canonical_state_dir)>.sock` when too long.
pub fn resolve_socket_endpoint(state_dir: &Path) -> std::io::Result<SocketEndpoint> {
    let canonical = canonical_path(state_dir)?;
    let direct = canonical.join(DAEMON_SOCKET_FILE);
    let direct_len = direct.as_os_str().as_encoded_bytes().len();
    if direct_len <= MAX_DIRECT_SOCKET_PATH_BYTES {
        return Ok(SocketEndpoint {
            path: direct,
            is_fallback: false,
        });
    }
    let dir = fallback_socket_dir();
    let hash = sha256_hex(canonical.as_os_str().as_encoded_bytes());
    Ok(SocketEndpoint {
        path: dir.join(format!("{hash}.sock")),
        is_fallback: true,
    })
}

/// Returns the short private fallback directory `/tmp/sigo-<euid>`.
pub fn fallback_socket_dir() -> PathBuf {
    #[cfg(unix)]
    {
        PathBuf::from(format!("/tmp/sigo-{}", effective_user_id()))
    }
    #[cfg(not(unix))]
    {
        std::env::temp_dir().join("sigo-socket")
    }
}

/// Ensures the socket parent directory exists as a real `0700` directory owned by the current UID
/// (never following a symlink).
pub fn ensure_private_socket_dir(dir: &Path) -> Result<(), SocketPermissionError> {
    match fs::symlink_metadata(dir) {
        Ok(_) => verify_private_dir(dir),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            builder.mode(0o700);
            builder.create(dir)?;
            verify_private_dir(dir)
        }
        Err(err) => Err(SocketPermissionError::Unreadable(err)),
    }
}

/// Inspects the native daemon socket and its parent directory without creating any files.
pub fn inspect_native_socket(state_dir: &Path) -> Result<SocketEndpoint, SocketPermissionError> {
    let endpoint = resolve_socket_endpoint(state_dir)?;
    let Some(parent) = endpoint.path.parent() else {
        return Err(SocketPermissionError::Missing);
    };

    // If the state directory itself does not exist yet (fresh computer), report Missing cleanly
    // rather than an error, and never create anything on disk.
    match fs::symlink_metadata(parent) {
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(SocketPermissionError::Missing);
        }
        Err(err) => return Err(SocketPermissionError::Unreadable(err)),
    }

    verify_private_dir(parent)?;

    let meta = match fs::symlink_metadata(&endpoint.path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(SocketPermissionError::Missing);
        }
        Err(err) => return Err(SocketPermissionError::Unreadable(err)),
    };

    if meta.file_type().is_symlink() {
        verify_owner(&endpoint.path, &meta)?;
        let target = fs::read_link(&endpoint.path)?;
        let target_str = target.to_string_lossy();
        if !is_valid_socket_generation(&endpoint.path, &target_str) {
            return Err(SocketPermissionError::UnexpectedFile {
                path: endpoint.path,
            });
        }
        let target_path = parent.join(target);
        verify_private_socket(&target_path)?;
        return Ok(endpoint);
    }

    verify_private_socket(&endpoint.path)?;
    Ok(endpoint)
}

fn verify_private_dir(dir: &Path) -> Result<(), SocketPermissionError> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.file_type().is_dir() {
        return Err(SocketPermissionError::UnexpectedFile {
            path: dir.to_path_buf(),
        });
    }
    verify_owner(dir, &meta)?;
    #[cfg(unix)]
    {
        let mode = meta.permissions().mode() & 0o777;
        if mode != 0o700 {
            return Err(SocketPermissionError::UnsafeMode {
                path: dir.to_path_buf(),
                expected_mode: "700",
            });
        }
    }
    Ok(())
}

fn verify_private_socket(path: &Path) -> Result<(), SocketPermissionError> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(unix)]
    if !meta.file_type().is_socket() {
        return Err(SocketPermissionError::UnexpectedFile {
            path: path.to_path_buf(),
        });
    }
    verify_owner(path, &meta)?;
    #[cfg(unix)]
    {
        let mode = meta.permissions().mode() & 0o777;
        if mode != 0o600 {
            return Err(SocketPermissionError::UnsafeMode {
                path: path.to_path_buf(),
                expected_mode: "600",
            });
        }
    }
    Ok(())
}

fn verify_owner(path: &Path, meta: &fs::Metadata) -> Result<(), SocketPermissionError> {
    #[cfg(unix)]
    {
        if meta.uid() != effective_user_id() {
            return Err(SocketPermissionError::WrongOwner {
                path: path.to_path_buf(),
            });
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (path, meta);
    }
    Ok(())
}

fn is_valid_socket_generation(stable: &Path, target: &str) -> bool {
    if target.contains('/') || target.contains('\\') {
        return false;
    }
    let stem = stable
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("daemon");
    let prefix = &stem[..stem.len().min(32)];
    let Some(rest) = target.strip_prefix(&format!("{prefix}-")) else {
        return false;
    };
    let Some(hex) = rest.strip_suffix(".sock") else {
        return false;
    };
    hex.len() == 16 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    fn temp_root(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}-{nanos}", std::process::id()));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn short_state_dir_uses_direct_socket_and_long_state_dir_uses_private_fallback() {
        let root = temp_root("sigo-path");
        let short_ep = resolve_socket_endpoint(&root).unwrap();
        assert!(!short_ep.is_fallback);
        assert!(short_ep.path.ends_with(DAEMON_SOCKET_FILE));

        let deep = root
            .join("a_very_long_directory_segment_1234567890")
            .join("another_very_long_directory_segment_1234567890")
            .join("state");
        let long_ep = resolve_socket_endpoint(&deep).unwrap();
        assert!(long_ep.is_fallback);
        assert!(long_ep.path.starts_with(fallback_socket_dir()));
        assert!(
            long_ep.path.as_os_str().as_encoded_bytes().len() <= MAX_DIRECT_SOCKET_PATH_BYTES + 8
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn private_socket_dir_rejects_symlinks_and_unsafe_modes() {
        let root = temp_root("sigo-sockdir");
        let target = root.join("real");
        ensure_private_socket_dir(&target).unwrap();
        let link = root.join("link");
        symlink(&target, &link).unwrap();

        let err = ensure_private_socket_dir(&link).unwrap_err();
        assert!(matches!(err, SocketPermissionError::UnexpectedFile { .. }));

        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        let err = ensure_private_socket_dir(&target).unwrap_err();
        assert!(matches!(
            err,
            SocketPermissionError::UnsafeMode {
                expected_mode: "700",
                ..
            }
        ));

        fs::set_permissions(&target, fs::Permissions::from_mode(0o700)).unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inspect_native_socket_on_fresh_dir_reports_missing_without_creating_files() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let fresh =
            PathBuf::from("/tmp").join(format!("sigo-fresh-{}-{nanos}", std::process::id()));
        assert!(!fresh.exists());
        let err = inspect_native_socket(&fresh).unwrap_err();
        assert!(matches!(err, SocketPermissionError::Missing));
        assert!(!fresh.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_selected_release_is_named_by_the_path_that_updates_keep() {
        let store = std::env::temp_dir().join(format!("sigo-lasting-{}", std::process::id()));
        let release = |version: &str| store.join("versions").join(version).join("sigo");
        for version in ["1.0.0", "1.1.0"] {
            fs::create_dir_all(release(version).parent().unwrap()).unwrap();
            fs::write(release(version), version).unwrap();
        }
        symlink("versions/1.1.0", store.join("current")).unwrap();
        let selected = store.join("current").join("sigo");
        assert_eq!(lasting_executable(&release("1.1.0")), selected);
        // Not the selected one, and not a release at all.
        assert_eq!(lasting_executable(&release("1.0.0")), release("1.0.0"));
        assert_eq!(lasting_executable(&selected), selected);
        fs::remove_dir_all(&store).unwrap();
    }
}

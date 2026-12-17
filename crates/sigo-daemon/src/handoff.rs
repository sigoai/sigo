//! Daemon planned-restart handoff wiring.
//!
//! Handoff envelope persistence and stream/core export/import live in `sigo-terminal-streams`;
//! this module re-exports them and keeps the listener socket-generation fallback used by the
//! Host daemon's RPC listener startup.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};

pub use sigo_terminal_streams::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HANDOFF_STATE_FILE, HandoffCore, HandoffCredit,
    HandoffEnvelope, HandoffSizeEvent, HandoffStream, take_handoff_file, write_handoff_file,
};

/// Fallback when listener fd inheritance is unavailable: binds a new generation Unix socket
/// (`<stem>-<16hex>.sock`, `0600`) in the same `0700` directory and atomically `rename`s a symlink
/// onto `stable_socket_path` (ADR-0062).
#[cfg(unix)]
pub fn bind_atomic_generation_socket(
    stable_socket_path: &Path,
) -> io::Result<(std::os::unix::net::UnixListener, PathBuf)> {
    let parent = stable_socket_path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "socket path has no parent"))?;
    let stem = stable_socket_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("daemon");
    let prefix = &stem[..stem.len().min(32)];
    let gen_hex = &uuid::Uuid::new_v4().simple().to_string()[..16];
    let gen_name = format!("{prefix}-{gen_hex}.sock");
    let gen_path = parent.join(&gen_name);

    let listener = std::os::unix::net::UnixListener::bind(&gen_path)?;
    fs::set_permissions(&gen_path, fs::Permissions::from_mode(0o600))?;

    let link_tmp = parent.join(format!("{gen_name}.link"));
    let _ = fs::remove_file(&link_tmp);
    symlink(&gen_name, &link_tmp)?;
    fs::rename(&link_tmp, stable_socket_path)?;
    Ok((listener, gen_path))
}

//! Planned daemon restart handoff: owner-only `handoff.pb` persistence and atomic
//! socket-generation symlink swap fallback (ADR-0072 / SIGO-819). The descriptors named in the file
//! are inherited through `sigo_platform::fd`.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use prost::Message;
use sigo_records::records::{ClientInstanceId, ControlHolder, TerminalGrid};

use crate::control::{Client, ControllerId, HandedOverControl};
use crate::resume_ring::SizeEvent;

pub use sigo_host_state::{ENV_HANDOFF_PATH, HANDOFF_STATE_FILE};

/// Current handoff file format version. Version 2 records who held control so the next Host
/// daemon can wait for them under a Control grace (ADR-0095). Version 3 records whose resume cursor
/// each stream serves, so a Trusted device continues its output too.
pub const HANDOFF_FORMAT_VERSION: u32 = 3;

mod wire;
pub use wire::*;

/// Atomically writes `envelope` to `<state_dir>/handoff.pb` with mode `0600`.
pub fn write_handoff_file(state_dir: &Path, envelope: &HandoffEnvelope) -> io::Result<PathBuf> {
    fs::create_dir_all(state_dir)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700));

    let path = state_dir.join(HANDOFF_STATE_FILE);
    let tmp = state_dir.join(format!("{HANDOFF_STATE_FILE}.{}.tmp", std::process::id()));
    let encoded = envelope.encode_to_vec();

    let mut file = {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        opts.open(&tmp)?
    };
    file.write_all(&encoded)?;
    file.sync_all()?;
    drop(file);
    #[cfg(unix)]
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Reads and immediately removes a handoff file so secrets/rings are not left on disk.
pub fn take_handoff_file(path: &Path) -> io::Result<HandoffEnvelope> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::symlink_metadata(path)?;
        if !meta.file_type().is_file() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "handoff file must be a regular file",
            ));
        }
        if meta.uid() != sigo_platform::host::effective_user_id() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "handoff file has wrong owner",
            ));
        }
        if (meta.permissions().mode() & 0o077) != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "handoff file must be owner-only (0600)",
            ));
        }
    }
    let bytes = fs::read(path)?;
    let _ = fs::remove_file(path);
    let env = HandoffEnvelope::decode(bytes.as_slice())
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    if env.version != HANDOFF_FORMAT_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unsupported handoff version {}", env.version),
        ));
    }
    Ok(env)
}

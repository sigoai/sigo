//! Planned daemon restart handoff: owner-only `handoff.pb` persistence and atomic
//! socket-generation symlink swap fallback (ADR-0072 / SIGO-819). The descriptors named in the file
//! are inherited through `sigo_platform::fd`.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};

use prost::Message;

/// Owner-only Protobuf handoff state filename inside `<stateDir>`.
pub const HANDOFF_STATE_FILE: &str = "handoff.pb";

/// Environment variable pointing a newly spawned daemon process to its handoff state file.
pub const ENV_HANDOFF_PATH: &str = "SIGO_HANDOFF_PATH";

/// Current handoff file format version.
pub const HANDOFF_FORMAT_VERSION: u32 = 1;

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffCredit {
    #[prost(uint32, tag = "1")]
    pub channel: u32,
    #[prost(uint32, tag = "2")]
    pub owed_bytes: u32,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffCore {
    #[prost(string, tag = "1")]
    pub socket_path: String,
    #[prost(string, tag = "2")]
    pub core_id: String,
    #[prost(bool, tag = "3")]
    pub has_core_name: bool,
    #[prost(string, tag = "4")]
    pub core_name: String,
    #[prost(bool, tag = "5")]
    pub has_core_version: bool,
    #[prost(string, tag = "6")]
    pub core_version: String,
    #[prost(bool, tag = "7")]
    pub framed: bool,
    #[prost(bool, tag = "8")]
    pub size_control: bool,
    #[prost(string, repeated, tag = "9")]
    pub features: Vec<String>,
    #[prost(string, repeated, tag = "10")]
    pub methods: Vec<String>,
    #[prost(uint64, tag = "11")]
    pub next_rpc_id: u64,
    #[prost(bytes = "vec", tag = "12")]
    pub unparsed_inbound: Vec<u8>,
    #[prost(message, repeated, tag = "13")]
    pub outstanding_credit: Vec<HandoffCredit>,
    /// Inherited raw file descriptor number (`-1` when unavailable).
    #[prost(int32, tag = "14")]
    pub fd: i32,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffSizeEvent {
    #[prost(uint64, tag = "1")]
    pub offset: u64,
    #[prost(uint32, tag = "2")]
    pub cols: u32,
    #[prost(uint32, tag = "3")]
    pub rows: u32,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffStream {
    #[prost(string, tag = "1")]
    pub stream_id: String,
    #[prost(string, tag = "2")]
    pub environment_id: String,
    #[prost(string, tag = "3")]
    pub core_id: String,
    #[prost(string, tag = "4")]
    pub address: String,
    #[prost(uint32, tag = "5")]
    pub observe_channel: u32,
    #[prost(uint32, tag = "6")]
    pub pty_pid: u32,
    #[prost(uint64, tag = "7")]
    pub pty_created_ms: u64,
    #[prost(uint32, tag = "8")]
    pub cols: u32,
    #[prost(uint32, tag = "9")]
    pub rows: u32,
    #[prost(bool, tag = "10")]
    pub resize_notifications: bool,
    #[prost(bool, tag = "11")]
    pub size_control: bool,
    #[prost(bool, tag = "12")]
    pub automatic_input: bool,
    #[prost(uint64, tag = "13")]
    pub start_offset: u64,
    #[prost(uint64, tag = "14")]
    pub end_offset: u64,
    #[prost(bytes = "vec", tag = "15")]
    pub ring_bytes: Vec<u8>,
    #[prost(message, repeated, tag = "16")]
    pub size_events: Vec<HandoffSizeEvent>,
    #[prost(bool, tag = "17")]
    pub has_last_evicted_grid: bool,
    #[prost(uint32, tag = "18")]
    pub last_evicted_cols: u32,
    #[prost(uint32, tag = "19")]
    pub last_evicted_rows: u32,
    #[prost(bool, tag = "20")]
    pub had_control_holder: bool,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffEnvelope {
    #[prost(uint32, tag = "1")]
    pub version: u32,
    #[prost(string, tag = "2")]
    pub daemon_id: String,
    #[prost(uint64, tag = "3")]
    pub generation: u64,
    /// Inherited local RPC Unix listener fd (`-1` when atomic socket rename fallback is used).
    #[prost(int32, tag = "4")]
    pub listener_fd: i32,
    #[prost(string, tag = "5")]
    pub socket_path: String,
    #[prost(message, repeated, tag = "6")]
    pub cores: Vec<HandoffCore>,
    #[prost(message, repeated, tag = "7")]
    pub streams: Vec<HandoffStream>,
}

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
        if meta.uid() != crate::paths::current_euid() {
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

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        dir
    }

    #[test]
    fn handoff_file_roundtrip_is_owner_only_and_deleted_on_take() {
        let dir = temp_dir("sigo-handoff");
        let envelope = HandoffEnvelope {
            version: HANDOFF_FORMAT_VERSION,
            daemon_id: "d-1".to_owned(),
            generation: 2,
            listener_fd: 7,
            socket_path: dir.join("daemon.sock").to_string_lossy().into_owned(),
            cores: vec![HandoffCore {
                socket_path: "/tmp/hc.sock".to_owned(),
                core_id: "core-1".to_owned(),
                has_core_name: true,
                core_name: "local".to_owned(),
                has_core_version: true,
                core_version: "0.1.23".to_owned(),
                framed: true,
                size_control: true,
                features: vec!["size_control".to_owned()],
                methods: vec!["hello".to_owned()],
                next_rpc_id: 42,
                unparsed_inbound: vec![1, 2, 3],
                outstanding_credit: vec![HandoffCredit {
                    channel: 5,
                    owed_bytes: 128,
                }],
                fd: 9,
            }],
            streams: vec![HandoffStream {
                stream_id: "s-1".to_owned(),
                environment_id: "env-1".to_owned(),
                core_id: "core-1".to_owned(),
                address: "t1".to_owned(),
                observe_channel: 5,
                pty_pid: 1234,
                pty_created_ms: 9999,
                cols: 80,
                rows: 24,
                resize_notifications: true,
                size_control: true,
                automatic_input: true,
                start_offset: 100,
                end_offset: 105,
                ring_bytes: b"hello".to_vec(),
                size_events: vec![HandoffSizeEvent {
                    offset: 100,
                    cols: 80,
                    rows: 24,
                }],
                has_last_evicted_grid: false,
                last_evicted_cols: 0,
                last_evicted_rows: 0,
                had_control_holder: true,
            }],
        };

        let path = write_handoff_file(&dir, &envelope).unwrap();
        let mode = fs::symlink_metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let loaded = take_handoff_file(&path).unwrap();
        assert_eq!(loaded, envelope);
        assert!(!path.exists(), "handoff file must be unlinked after take");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_generation_socket_passes_inspect_native_socket() {
        let dir = fs::canonicalize(temp_dir("sigo-gensock")).unwrap();
        let stable = dir.join("daemon.sock");
        let (_listener, gen_path) = bind_atomic_generation_socket(&stable).unwrap();
        assert!(gen_path.exists());
        let inspected = crate::paths::inspect_native_socket(&dir).unwrap();
        assert_eq!(inspected.path, stable);
        let _ = fs::remove_dir_all(&dir);
    }
}

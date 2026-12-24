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

pub use sigo_host_core::{ENV_HANDOFF_PATH, HANDOFF_STATE_FILE};

/// Current handoff file format version. Version 2 records who held control so the next Host
/// daemon can wait for them under a Control grace (ADR-0095). Version 3 records whose resume cursor
/// each stream serves, so a Trusted device continues its output too.
pub const HANDOFF_FORMAT_VERSION: u32 = 3;

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffCredit {
    #[prost(uint32, tag = "1")]
    pub channel: u32,
    #[prost(uint32, tag = "2")]
    pub owed_bytes: u32,
}

#[derive(Clone, PartialEq, Eq, Message)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "prost message persisted in handoff.pb across daemon restarts; reshaping needs HANDOFF_FORMAT_VERSION bump (P4)"
)]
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
#[expect(
    clippy::struct_excessive_bools,
    reason = "prost message persisted in handoff.pb across daemon restarts; reshaping needs HANDOFF_FORMAT_VERSION bump (P4)"
)]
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
    /// Who held control when the restart began; absent when nobody did.
    #[prost(message, optional, tag = "20")]
    pub control: Option<HandoffControl>,
    /// Whose resume cursors this stream serves.
    #[prost(string, tag = "21")]
    pub resume_scope: String,
}

/// The client that held a terminal's control across a planned restart.
#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffControl {
    #[prost(oneof = "HandoffController", tags = "1, 2")]
    pub controller: Option<HandoffController>,
    /// The holder's device name when it held control as a Trusted device.
    #[prost(string, optional, tag = "3")]
    pub device_name: Option<String>,
    /// Whether the holder appeared to other viewers as a Trusted device rather than the computer.
    #[prost(bool, tag = "4")]
    pub holder_is_device: bool,
    /// The holder's `ClientInstanceId`. A Host daemon from before Terminal Records 9 leaves it out;
    /// its holder then has no claim to return to, so the file keeps its version.
    #[prost(bytes = "vec", tag = "5")]
    pub client_instance: Vec<u8>,
}

/// The authenticated caller behind a client that can hold control. Also stored in `terminal-control.pb`, so a change here
/// needs a version bump of both files.
#[derive(Clone, PartialEq, Eq, prost::Oneof)]
pub enum HandoffController {
    #[prost(message, tag = "1")]
    Device(HandoffDevice),
    #[prost(message, tag = "2")]
    Local(HandoffLocal),
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffDevice {
    #[prost(string, tag = "1")]
    pub device_id: String,
    #[prost(int64, tag = "2")]
    pub enrollment: i64,
}

#[derive(Clone, PartialEq, Eq, Message)]
pub struct HandoffLocal {
    #[prost(uint32, tag = "1")]
    pub pid: u32,
    #[prost(uint64, tag = "2")]
    pub start_time_us: u64,
}

impl HandoffController {
    /// `None` for a caller without an identity to recognize later.
    pub(crate) fn from_id(id: &ControllerId) -> Option<Self> {
        match id {
            ControllerId::Device {
                device_id,
                enrollment,
            } => Some(Self::Device(HandoffDevice {
                device_id: device_id.clone(),
                enrollment: *enrollment,
            })),
            ControllerId::Local { pid, start_time_us } => Some(Self::Local(HandoffLocal {
                pid: *pid,
                start_time_us: *start_time_us,
            })),
            ControllerId::Anonymous { .. } => None,
        }
    }

    pub(crate) fn to_id(&self) -> ControllerId {
        match self {
            Self::Device(device) => ControllerId::Device {
                device_id: device.device_id.clone(),
                enrollment: device.enrollment,
            },
            Self::Local(local) => ControllerId::Local {
                pid: local.pid,
                start_time_us: local.start_time_us,
            },
        }
    }
}

impl HandoffControl {
    pub(crate) fn from_handed(handed: &HandedOverControl) -> Option<Self> {
        let controller = HandoffController::from_id(&handed.client.caller)?;
        let (holder_is_device, device_name) = match &handed.holder {
            ControlHolder::Computer => (false, None),
            ControlHolder::Device { name } => (true, name.clone()),
        };
        Some(Self {
            controller: Some(controller),
            device_name,
            holder_is_device,
            client_instance: handed.client.instance.0.to_vec(),
        })
    }

    pub(crate) fn to_handed(&self) -> Option<HandedOverControl> {
        let client = Client {
            caller: self.controller.as_ref()?.to_id(),
            instance: ClientInstanceId(self.client_instance.as_slice().try_into().ok()?),
        };
        let holder = if self.holder_is_device {
            ControlHolder::Device {
                name: self.device_name.clone(),
            }
        } else {
            ControlHolder::Computer
        };
        Some(HandedOverControl { client, holder })
    }
}

/// Terminal grids of a [`HandoffStream`], parsed from its `u32` wire fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffGrids {
    pub grid: TerminalGrid,
    pub size_events: Vec<SizeEvent>,
    pub last_evicted_grid: Option<TerminalGrid>,
}

/// A handoff grid dimension does not fit the `u16` terminal grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("handoff terminal grid {cols}x{rows} exceeds the u16 grid range")]
pub struct HandoffGridError {
    pub cols: u32,
    pub rows: u32,
}

fn handoff_grid(cols: u32, rows: u32) -> Result<TerminalGrid, HandoffGridError> {
    match (u16::try_from(cols), u16::try_from(rows)) {
        (Ok(cols), Ok(rows)) => Ok(TerminalGrid { cols, rows }),
        _ => Err(HandoffGridError { cols, rows }),
    }
}

impl HandoffStream {
    /// Parses every grid of this stream; one out-of-range dimension rejects the stream.
    pub fn grids(&self) -> Result<HandoffGrids, HandoffGridError> {
        let size_events = self
            .size_events
            .iter()
            .map(|ev| {
                handoff_grid(ev.cols, ev.rows).map(|grid| SizeEvent {
                    offset: ev.offset,
                    grid,
                })
            })
            .collect::<Result<_, _>>()?;
        let last_evicted_grid = if self.has_last_evicted_grid {
            Some(handoff_grid(
                self.last_evicted_cols,
                self.last_evicted_rows,
            )?)
        } else {
            None
        };
        Ok(HandoffGrids {
            grid: handoff_grid(self.cols, self.rows)?,
            size_events,
            last_evicted_grid,
        })
    }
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
        if meta.uid() != sigo_host_core::current_euid() {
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

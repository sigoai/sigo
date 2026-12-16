//! Core connection fd handoff state for planned daemon restarts (ADR-0072 / SIGO-828).
//!
//! When a new daemon process replaces an existing one, live `herdr-core` Unix sockets are passed
//! across processes along with each connection's unparsed inbound bytes and outstanding byte
//! credit so terminal output experiences zero gaps and zero duplicates.

use crate::framing::HandshakeIdentity;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[cfg(unix)]
use std::os::fd::{FromRawFd, IntoRawFd, OwnedFd};

/// Serializable metadata paired with a transferred `herdr-core` socket file descriptor.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CoreHandoffMetadata {
    pub socket_path: PathBuf,
    pub core_id: String,
    pub core_name: Option<String>,
    pub core_version: Option<String>,
    pub framed: bool,
    pub size_control: bool,
    pub features: Vec<String>,
    pub methods: Vec<String>,
    pub next_rpc_id: u64,
    /// Unparsed bytes already read from the Unix socket prior to handoff.
    pub unparsed_inbound: Vec<u8>,
    /// Outstanding unreturned byte credit per channel (`channel_id -> owed_bytes`).
    pub outstanding_credit: BTreeMap<u32, u32>,
}

impl CoreHandoffMetadata {
    pub fn identity(&self) -> HandshakeIdentity {
        HandshakeIdentity {
            id: self.core_id.clone(),
            name: self.core_name.clone(),
            version: self.core_version.clone(),
            framed: self.framed,
            size_control: self.size_control,
            features: self.features.clone(),
            methods: self.methods.clone(),
        }
    }
}

/// Live `herdr-core` socket transferred out of or into a `CoreSession`.
#[cfg(unix)]
#[derive(Debug)]
pub struct CoreConnectionHandoff {
    pub stream: std::os::unix::net::UnixStream,
    pub metadata: CoreHandoffMetadata,
}

#[cfg(unix)]
impl CoreConnectionHandoff {
    /// Split into an `OwnedFd` (for `SCM_RIGHTS` passing) and serializable `CoreHandoffMetadata`.
    pub fn into_fd_and_metadata(self) -> (OwnedFd, CoreHandoffMetadata) {
        let fd: OwnedFd = self.stream.into();
        (fd, self.metadata)
    }

    /// Reconstruct from a received `OwnedFd` and deserialized `CoreHandoffMetadata`.
    pub fn from_fd_and_metadata(fd: OwnedFd, metadata: CoreHandoffMetadata) -> Self {
        let raw = fd.into_raw_fd();
        // SAFETY: `fd` is a uniquely owned valid file descriptor representing a Unix stream socket
        // transferred via `SCM_RIGHTS` or `into_fd_and_metadata`.
        let stream = unsafe { std::os::unix::net::UnixStream::from_raw_fd(raw) };
        Self { stream, metadata }
    }
}

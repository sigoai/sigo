//! Local Unix peer identity shared by Access, Inbox and the Host daemon.

/// Transport origin for a local owner session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerOrigin {
    /// Authenticated via kernel peer credentials on the local Unix domain socket.
    UnixSocket,
}

impl PeerOrigin {
    /// Caller kind recorded in RPC tracing spans.
    pub fn caller_kind(self) -> &'static str {
        match self {
            Self::UnixSocket => "local",
        }
    }
}

/// Verified identity of a peer connected over the local Unix domain socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerCredentials {
    pub uid: u32,
    pub pid: u32,
    pub start_time_us: u64,
    pub is_local_owner: bool,
    pub origin: PeerOrigin,
}

impl PeerCredentials {
    /// Constructs non-owner placeholder credentials (e.g. to reject Relay callers on owner-only RPCs).
    pub fn non_owner() -> Self {
        Self {
            uid: 0,
            pid: 0,
            start_time_us: 0,
            is_local_owner: false,
            origin: PeerOrigin::UnixSocket,
        }
    }
}

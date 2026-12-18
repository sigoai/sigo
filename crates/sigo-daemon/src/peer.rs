//! Local Unix socket peer credentials, process start-time authentication, and OS process
//! lineage inspection (ADR-0062, ADR-0063, ADR-0072).

use std::io;

#[cfg(unix)]
use std::os::fd::AsFd;

#[cfg(all(test, unix))]
pub use sigo_platform::process::ProcessIdentity;
#[cfg(unix)]
use sigo_platform::{
    host::effective_user_id,
    peer_auth::{PeerAuth, SystemPeerAuth},
};

pub use sigo_access::{PeerCredentials, PeerOrigin};

/// Extracts and verifies the peer credentials and process start time of a connected `UnixStream`.
#[cfg(unix)]
pub fn identify_unix_peer(stream: &tokio::net::UnixStream) -> io::Result<PeerCredentials> {
    identify_peer(&SystemPeerAuth, stream)
}

#[cfg(unix)]
fn identify_peer(auth: &dyn PeerAuth, socket: &impl AsFd) -> io::Result<PeerCredentials> {
    let peer = auth.identify(socket.as_fd())?;
    Ok(PeerCredentials {
        uid: peer.uid,
        pid: peer.pid,
        start_time_us: peer.start_time_us,
        is_local_owner: peer.uid == effective_user_id(),
        origin: PeerOrigin::UnixSocket,
    })
}

/// Re-verifies that the process described by `peer` is still the same live process (no PID reuse).
#[cfg(all(test, unix))]
pub fn still_same_process(peer: &PeerCredentials) -> bool {
    peer.origin == PeerOrigin::UnixSocket
        && SystemPeerAuth.is_same_process(peer.pid, peer.start_time_us)
}

/// Reads the live OS process identity (`ppid`, `pgid`, `tpgid`, `uid`, start time) for `pid`.
#[cfg(all(test, unix))]
pub fn read_process_identity(pid: u32) -> Option<ProcessIdentity> {
    sigo_platform::process::inspect_process(pid)
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use sigo_platform::peer_auth::FakePeerAuth;
    use tokio::net::UnixStream;

    use super::*;

    #[tokio::test]
    async fn identifies_self_as_local_owner_with_nonzero_start_time() {
        let (a, _b) = UnixStream::pair().unwrap();
        let peer = identify_unix_peer(&a).unwrap();
        assert_eq!(peer.pid, std::process::id());
        assert_eq!(peer.uid, effective_user_id());
        assert!(peer.is_local_owner);
        assert_eq!(peer.origin, PeerOrigin::UnixSocket);
        assert!(peer.start_time_us > 0);
        assert!(still_same_process(&peer));

        let proc_info = read_process_identity(peer.pid).expect("self process identity");
        assert_eq!(proc_info.pid, peer.pid);
        assert_eq!(proc_info.uid, peer.uid);
        assert_eq!(proc_info.start_time_us, peer.start_time_us);
        assert!(proc_info.started_at_ms > 1_000_000_000_000);
        assert!(proc_info.parent > 0);
    }

    #[test]
    fn peer_of_another_user_is_not_the_local_owner() {
        let (socket, _other) = std::os::unix::net::UnixStream::pair().unwrap();
        let mut process = read_process_identity(std::process::id()).unwrap();
        process.uid = effective_user_id() + 1;
        let peer = identify_peer(&FakePeerAuth(process.clone()), &socket).unwrap();
        assert_eq!(peer.uid, process.uid);
        assert!(!peer.is_local_owner);
    }

    #[test]
    fn loopback_owner_is_distinct_from_unix_peer() {
        let loopback = PeerCredentials::loopback_owner(501);
        assert!(loopback.is_local_owner);
        assert!(loopback.is_loopback_workbench());
        assert!(!still_same_process(&loopback));
    }
}

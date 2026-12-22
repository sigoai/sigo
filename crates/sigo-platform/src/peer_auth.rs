//! Kernel-verified identity of the process at the other end of a Unix socket.

use std::io;
use std::mem::{MaybeUninit, size_of};
use std::os::fd::{AsRawFd, BorrowedFd};

use crate::process::{ProcessIdentity, inspect_process};

/// Authenticates local socket peers.
pub trait PeerAuth: Send + Sync {
    /// Identifies the peer of a connected socket. Fails closed when the peer has exited or its
    /// identity changes during the inspection.
    fn identify(&self, socket: BorrowedFd<'_>) -> io::Result<ProcessIdentity>;

    /// Reports whether `pid` is still the process that started at `start_time_us`.
    fn is_same_process(&self, pid: u32, start_time_us: u64) -> bool;
}

/// Asks the kernel: `LOCAL_PEERCRED` on macOS, `SO_PEERCRED` on Linux.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemPeerAuth;

impl PeerAuth for SystemPeerAuth {
    fn identify(&self, socket: BorrowedFd<'_>) -> io::Result<ProcessIdentity> {
        platform::identify(socket)
    }

    fn is_same_process(&self, pid: u32, start_time_us: u64) -> bool {
        inspect_process(pid).is_some_and(|process| process.start_time_us == start_time_us)
    }
}

fn denied(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, message)
}

fn peer_pid(pid: libc::pid_t) -> io::Result<u32> {
    u32::try_from(pid)
        .ok()
        .filter(|&pid| pid > 0)
        .ok_or_else(|| denied("peer pid unavailable"))
}

fn inspect_peer(pid: u32) -> io::Result<ProcessIdentity> {
    inspect_process(pid).ok_or_else(|| denied("peer process exited or changed identity"))
}

/// Reads a socket option whose value is the plain C type `T`.
///
/// # Safety
///
/// `T` must be the type that the kernel documents for `option`, and valid for any bit pattern.
unsafe fn socket_option<T>(
    socket: BorrowedFd<'_>,
    level: libc::c_int,
    option: libc::c_int,
) -> io::Result<T> {
    let mut value = MaybeUninit::<T>::zeroed();
    let mut length = libc::socklen_t::try_from(size_of::<T>())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    // SAFETY: `value` is writable for `length` bytes.
    let status = unsafe {
        libc::getsockopt(
            socket.as_raw_fd(),
            level,
            option,
            value.as_mut_ptr().cast(),
            &raw mut length,
        )
    };
    if status != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the value was zeroed and then filled, and the caller allows any bit pattern.
    Ok(unsafe { value.assume_init() })
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{BorrowedFd, ProcessIdentity, denied, inspect_peer, io, peer_pid, socket_option};

    pub(super) fn identify(socket: BorrowedFd<'_>) -> io::Result<ProcessIdentity> {
        // SAFETY: the option returns `xucred`, which holds only integers.
        let credentials: libc::xucred =
            unsafe { socket_option(socket, libc::SOL_LOCAL, libc::LOCAL_PEERCRED)? };
        // SAFETY: the option returns `pid_t`.
        let pid: libc::pid_t =
            unsafe { socket_option(socket, libc::SOL_LOCAL, libc::LOCAL_PEERPID)? };
        let pid = peer_pid(pid)?;
        let process = inspect_peer(pid)?;
        // A second look guards against PID reuse between the two queries.
        if inspect_peer(pid)?.start_time_us != process.start_time_us {
            return Err(denied(
                "peer process start time changed during verification",
            ));
        }
        // The socket records the user that connected, which is the one to authorize.
        Ok(ProcessIdentity {
            uid: credentials.cr_uid,
            ..process
        })
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::os::fd::{FromRawFd, OwnedFd};

    use super::{BorrowedFd, ProcessIdentity, denied, inspect_peer, io, peer_pid, socket_option};

    pub(super) fn identify(socket: BorrowedFd<'_>) -> io::Result<ProcessIdentity> {
        // Holding the pidfd keeps the kernel from reusing the PID during the inspection.
        let _pinned = peer_pidfd(socket);
        // SAFETY: the option returns `ucred`, which holds only integers.
        let credentials: libc::ucred =
            unsafe { socket_option(socket, libc::SOL_SOCKET, libc::SO_PEERCRED)? };
        let process = inspect_peer(peer_pid(credentials.pid)?)?;
        if process.uid != credentials.uid {
            return Err(denied("peer uid changed during inspection"));
        }
        Ok(process)
    }

    /// `None` before Linux 6.5, which introduced the option.
    fn peer_pidfd(socket: BorrowedFd<'_>) -> Option<OwnedFd> {
        // SAFETY: the option returns a descriptor number.
        let pidfd: libc::c_int =
            unsafe { socket_option(socket, libc::SOL_SOCKET, libc::SO_PEERPIDFD) }.ok()?;
        // SAFETY: the kernel opened this descriptor for the caller.
        (pidfd >= 0).then(|| unsafe { OwnedFd::from_raw_fd(pidfd) })
    }
}

/// Reports one fixed peer for every socket.
#[cfg(feature = "test-support")]
#[derive(Debug, Clone)]
pub struct FakePeerAuth(pub ProcessIdentity);

#[cfg(feature = "test-support")]
impl PeerAuth for FakePeerAuth {
    fn identify(&self, _socket: BorrowedFd<'_>) -> io::Result<ProcessIdentity> {
        Ok(self.0.clone())
    }

    fn is_same_process(&self, pid: u32, start_time_us: u64) -> bool {
        self.0.pid == pid && self.0.start_time_us == start_time_us
    }
}

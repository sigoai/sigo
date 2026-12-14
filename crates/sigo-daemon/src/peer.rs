//! Local Unix socket peer credentials and process start-time authentication (ADR-0062, ADR-0072).

use std::io;

#[cfg(unix)]
use std::os::fd::AsRawFd;

/// Verified identity of a peer connected over the local Unix domain socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerCredentials {
    pub uid: u32,
    pub pid: u32,
    pub start_time_us: u64,
    pub is_local_owner: bool,
}

#[cfg(target_os = "macos")]
mod platform {
    use std::io;
    use std::mem::{MaybeUninit, size_of};
    use std::os::fd::RawFd;

    use super::PeerCredentials;

    const SOL_LOCAL: libc::c_int = 0;
    const LOCAL_PEERCRED: libc::c_int = 0x001;
    const LOCAL_PEERPID: libc::c_int = 0x002;
    const PROC_PIDTBSDINFO: libc::c_int = 3;
    const SZOMB: u32 = 5;

    fn read_bsd_start_time_us(pid: libc::pid_t) -> io::Result<u64> {
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let expected = size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: `info` points to a valid writable `proc_bsdinfo` buffer of size `expected`.
        let written = unsafe {
            libc::proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), expected)
        };
        if written < expected {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `proc_pidinfo` filled all `expected` bytes of `proc_bsdinfo`.
        let info = unsafe { info.assume_init() };
        if info.pbi_pid as libc::pid_t != pid || info.pbi_status == SZOMB {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer process exited or changed identity",
            ));
        }
        let sec = info.pbi_start_tvsec;
        let usec = info.pbi_start_tvusec;
        Ok(sec.saturating_mul(1_000_000).saturating_add(usec))
    }

    pub fn identify(fd: RawFd) -> io::Result<PeerCredentials> {
        let mut cred = MaybeUninit::<libc::xucred>::zeroed();
        let mut cred_len = size_of::<libc::xucred>() as libc::socklen_t;
        // SAFETY: `cred` is a valid writable `xucred` buffer and `cred_len` holds its byte size.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                SOL_LOCAL,
                LOCAL_PEERCRED,
                cred.as_mut_ptr().cast(),
                &mut cred_len,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `getsockopt(LOCAL_PEERCRED)` succeeded and initialized `cred`.
        let cred = unsafe { cred.assume_init() };

        let mut pid: libc::pid_t = 0;
        let mut pid_len = size_of::<libc::pid_t>() as libc::socklen_t;
        // SAFETY: `pid` is a valid writable `pid_t` and `pid_len` holds its byte size.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                SOL_LOCAL,
                LOCAL_PEERPID,
                (&mut pid as *mut libc::pid_t).cast(),
                &mut pid_len,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        if pid <= 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer pid unavailable",
            ));
        }

        let start_time_us = read_bsd_start_time_us(pid)?;
        // Re-check process identity to guard against PID reuse races.
        let confirm_start_us = read_bsd_start_time_us(pid)?;
        if confirm_start_us != start_time_us {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer process start time changed during verification",
            ));
        }

        // SAFETY: `geteuid` has no preconditions and always succeeds.
        let daemon_euid = unsafe { libc::geteuid() };
        Ok(PeerCredentials {
            uid: cred.cr_uid,
            pid: pid as u32,
            start_time_us,
            is_local_owner: cred.cr_uid == daemon_euid,
        })
    }

    pub fn still_same_process(peer: &PeerCredentials) -> bool {
        let Ok(pid) = libc::pid_t::try_from(peer.pid) else {
            return false;
        };
        read_bsd_start_time_us(pid).is_ok_and(|ts| ts == peer.start_time_us)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;
    use std::io;
    use std::mem::{MaybeUninit, size_of};
    use std::os::fd::{FromRawFd, OwnedFd, RawFd};
    use std::os::unix::fs::MetadataExt;

    use super::PeerCredentials;

    // Linux 6.5+ SO_PEERPIDFD socket option number on x86_64/aarch64.
    const SO_PEERPIDFD: libc::c_int = 77;

    fn read_proc_start_time_us(pid: libc::pid_t) -> io::Result<(u64, u64)> {
        let proc_dir = format!("/proc/{pid}");
        let inode_before = fs::metadata(&proc_dir)?.ino();
        let stat = fs::read_to_string(format!("{proc_dir}/stat"))?;
        let close_paren = stat.rfind(')').ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "malformed /proc/<pid>/stat")
        })?;
        let fields: Vec<&str> = stat[close_paren + 1..].split_whitespace().collect();
        // Field 3 (index 0 after ')') is state; field 22 (index 19 after ')') is starttime in ticks.
        let state = fields.first().copied().unwrap_or("");
        if state == "Z" {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer process is a zombie",
            ));
        }
        let ticks: u64 = fields
            .get(19)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "missing starttime in /proc stat",
                )
            })?
            .parse()
            .map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "invalid starttime in /proc stat",
                )
            })?;
        let inode_after = fs::metadata(&proc_dir)?.ino();
        if inode_before != inode_after {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer /proc entry changed during inspection",
            ));
        }
        // SAFETY: `sysconf(_SC_CLK_TCK)` is safe with no preconditions.
        let clk_tck = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        let hz = if clk_tck > 0 { clk_tck as u64 } else { 100 };
        let start_us = ticks.saturating_mul(1_000_000) / hz;
        Ok((start_us, inode_after))
    }

    fn try_peer_pidfd(fd: RawFd) -> Option<OwnedFd> {
        let mut pidfd: RawFd = -1;
        let mut len = size_of::<RawFd>() as libc::socklen_t;
        // SAFETY: `pidfd` is a valid writable `c_int` and `len` holds its byte size.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                SO_PEERPIDFD,
                (&mut pidfd as *mut RawFd).cast(),
                &mut len,
            )
        };
        if rc == 0 && pidfd >= 0 {
            // SAFETY: kernel returned a newly opened owned pidfd descriptor.
            Some(unsafe { OwnedFd::from_raw_fd(pidfd) })
        } else {
            None
        }
    }

    pub fn identify(fd: RawFd) -> io::Result<PeerCredentials> {
        // Hold pidfd across inspection on Linux 6.5+ to pin the exact process handle.
        let _pinned_pidfd = try_peer_pidfd(fd);

        let mut cred = MaybeUninit::<libc::ucred>::zeroed();
        let mut len = size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: `cred` is a valid writable `ucred` buffer and `len` holds its byte size.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                cred.as_mut_ptr().cast(),
                &mut len,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `getsockopt(SO_PEERCRED)` succeeded and initialized `cred`.
        let cred = unsafe { cred.assume_init() };
        if cred.pid <= 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer pid unavailable",
            ));
        }

        let (start_time_us, _) = read_proc_start_time_us(cred.pid)?;
        // SAFETY: `geteuid` has no preconditions and always succeeds.
        let daemon_euid = unsafe { libc::geteuid() };
        Ok(PeerCredentials {
            uid: cred.uid,
            pid: cred.pid as u32,
            start_time_us,
            is_local_owner: cred.uid == daemon_euid,
        })
    }

    pub fn still_same_process(peer: &PeerCredentials) -> bool {
        let Ok(pid) = libc::pid_t::try_from(peer.pid) else {
            return false;
        };
        read_proc_start_time_us(pid).is_ok_and(|(ts, _)| ts == peer.start_time_us)
    }
}

/// Extracts and verifies the peer credentials and process start time of a connected `UnixStream`.
#[cfg(unix)]
pub fn identify_unix_peer(stream: &tokio::net::UnixStream) -> io::Result<PeerCredentials> {
    platform::identify(stream.as_raw_fd())
}

/// Re-verifies that the process described by `peer` is still the same live process (no PID reuse).
#[cfg(unix)]
pub fn still_same_process(peer: &PeerCredentials) -> bool {
    platform::still_same_process(peer)
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use tokio::net::UnixStream;

    use super::*;

    #[tokio::test]
    async fn identifies_self_as_local_owner_with_nonzero_start_time() {
        let (a, _b) = UnixStream::pair().unwrap();
        let peer = identify_unix_peer(&a).unwrap();
        assert_eq!(peer.pid, std::process::id());
        // SAFETY: `geteuid` has no preconditions.
        assert_eq!(peer.uid, unsafe { libc::geteuid() });
        assert!(peer.is_local_owner);
        assert!(peer.start_time_us > 0);
        assert!(still_same_process(&peer));
    }
}

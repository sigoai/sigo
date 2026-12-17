//! Local Unix socket peer credentials, process start-time authentication, and OS process
//! lineage inspection (ADR-0062, ADR-0063, ADR-0072).

use std::io;

#[cfg(unix)]
use std::os::fd::AsRawFd;

/// Transport origin for a local owner session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerOrigin {
    /// Authenticated via kernel peer credentials on the local Unix domain socket.
    UnixSocket,
    /// Authenticated via the HMAC-signed Local owner HTTP cookie on loopback `/api/channel/local`.
    LoopbackCookie,
}

impl PeerOrigin {
    /// Caller kind recorded in RPC tracing spans.
    pub fn caller_kind(self) -> &'static str {
        match self {
            Self::UnixSocket => "local",
            Self::LoopbackCookie => "loopback",
        }
    }
}

/// Verified identity of a peer connected over the local Unix domain socket or loopback workbench.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerCredentials {
    pub uid: u32,
    pub pid: u32,
    pub start_time_us: u64,
    pub is_local_owner: bool,
    pub origin: PeerOrigin,
}

impl PeerCredentials {
    /// Constructs credentials for a cookie-authenticated Local workbench session on loopback.
    pub fn loopback_owner(uid: u32) -> Self {
        Self {
            uid,
            pid: 0,
            start_time_us: 0,
            is_local_owner: true,
            origin: PeerOrigin::LoopbackCookie,
        }
    }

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

    /// Returns `true` only for a cookie-authenticated Local workbench browser session.
    pub fn is_loopback_workbench(&self) -> bool {
        self.is_local_owner && self.origin == PeerOrigin::LoopbackCookie
    }
}

/// Kernel-observed identity snapshot of one live OS process used for fail-closed Agent context
/// lineage attribution (ADR-0063).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub pid: u32,
    pub parent: u32,
    pub group: u32,
    pub foreground_group: i32,
    pub uid: u32,
    /// Monotonic kernel process start identity (macOS: epoch microseconds; Linux: boot ticks).
    pub started: u64,
    /// Start identity normalized to microseconds (matches `PeerCredentials.start_time_us`).
    pub start_time_us: u64,
    /// Approximate UNIX epoch milliseconds when the process started (for ±10s core pane check).
    pub started_at_ms: i64,
}

#[cfg(target_os = "macos")]
mod platform {
    use std::io;
    use std::mem::{MaybeUninit, size_of};
    use std::os::fd::RawFd;

    use super::{PeerCredentials, PeerOrigin, ProcessIdentity};

    const SOL_LOCAL: libc::c_int = 0;
    const LOCAL_PEERCRED: libc::c_int = 0x001;
    const LOCAL_PEERPID: libc::c_int = 0x002;
    const PROC_PIDTBSDINFO: libc::c_int = 3;
    const SZOMB: u32 = 5;

    pub fn read_process_identity(pid: u32) -> Option<ProcessIdentity> {
        if pid == 0 {
            return None;
        }
        let pid_t = libc::pid_t::try_from(pid).ok()?;
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let expected = size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: `info` points to a valid writable `proc_bsdinfo` buffer of size `expected`.
        let written = unsafe {
            libc::proc_pidinfo(
                pid_t,
                PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                expected,
            )
        };
        if written != expected {
            return None;
        }
        // SAFETY: `proc_pidinfo` filled all `expected` bytes of `proc_bsdinfo`.
        let info = unsafe { info.assume_init() };
        if info.pbi_pid != pid || info.pbi_status == SZOMB {
            return None;
        }
        let started = info
            .pbi_start_tvsec
            .saturating_mul(1_000_000)
            .saturating_add(info.pbi_start_tvusec);
        if started == 0 {
            return None;
        }
        let started_at_ms = i64::try_from(started / 1_000).ok()?;
        Some(ProcessIdentity {
            pid,
            parent: info.pbi_ppid,
            group: info.pbi_pgid,
            foreground_group: info.e_tpgid as i32,
            uid: info.pbi_uid,
            started,
            start_time_us: started,
            started_at_ms,
        })
    }

    fn read_bsd_start_time_us(pid: libc::pid_t) -> io::Result<u64> {
        let Ok(pid_u32) = u32::try_from(pid) else {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "invalid peer pid",
            ));
        };
        read_process_identity(pid_u32)
            .map(|proc| proc.start_time_us)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "peer process exited or changed identity",
                )
            })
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
            origin: PeerOrigin::UnixSocket,
        })
    }

    pub fn still_same_process(peer: &PeerCredentials) -> bool {
        if peer.origin != PeerOrigin::UnixSocket {
            return false;
        }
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
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{PeerCredentials, PeerOrigin, ProcessIdentity};

    // Linux 6.5+ SO_PEERPIDFD socket option number on x86_64/aarch64.
    const SO_PEERPIDFD: libc::c_int = 77;

    fn system_uptime_ms() -> Option<i64> {
        let raw = fs::read_to_string("/proc/uptime").ok()?;
        let first = raw.split_whitespace().next()?;
        let secs: f64 = first.parse().ok()?;
        if !secs.is_finite() || secs < 0.0 {
            return None;
        }
        Some((secs * 1_000.0) as i64)
    }

    fn now_unix_ms() -> Option<i64> {
        let dur = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
        i64::try_from(dur.as_millis()).ok()
    }

    pub fn read_process_identity(pid: u32) -> Option<ProcessIdentity> {
        if pid == 0 {
            return None;
        }
        let proc_dir = format!("/proc/{pid}");
        let dir_meta = fs::metadata(&proc_dir).ok()?;
        let inode_before = dir_meta.ino();
        let uid = dir_meta.uid();
        let stat = fs::read_to_string(format!("{proc_dir}/stat")).ok()?;
        let space_pos = stat.find(' ')?;
        if stat[..space_pos].parse::<u32>().ok()? != pid {
            return None;
        }
        // `comm` is parenthesized and may itself contain closing parentheses.
        let close_paren = stat.rfind(')')?;
        let rest = stat.get(close_paren + 2..)?;
        let fields: Vec<&str> = rest.split_whitespace().collect();
        // Index 0 after ') ' is state; 1 is ppid; 2 is pgrp; 5 is tpgid; 19 is starttime (ticks).
        let state = *fields.first()?;
        if state == "Z" {
            return None;
        }
        let parent: u32 = fields.get(1)?.parse().ok()?;
        let group: u32 = fields.get(2)?.parse().ok()?;
        let foreground_group: i32 = fields.get(5)?.parse().ok()?;
        let ticks: u64 = fields.get(19)?.parse().ok()?;
        let inode_after = fs::metadata(&proc_dir).ok()?.ino();
        if inode_before != inode_after {
            return None;
        }
        // SAFETY: `sysconf(_SC_CLK_TCK)` is safe with no preconditions.
        let clk_tck = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        let hz = if clk_tck > 0 { clk_tck as u64 } else { 100 };
        let start_time_us = ticks.saturating_mul(1_000_000) / hz;
        let now_ms = now_unix_ms()?;
        let uptime_ms = system_uptime_ms()?;
        let offset_ms = i64::try_from(ticks.saturating_mul(1_000) / hz).ok()?;
        let started_at_ms = now_ms.saturating_sub(uptime_ms).saturating_add(offset_ms);
        Some(ProcessIdentity {
            pid,
            parent,
            group,
            foreground_group,
            uid,
            started: ticks,
            start_time_us,
            started_at_ms,
        })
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

        let proc_info = read_process_identity(cred.pid as u32).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer process exited or changed identity",
            )
        })?;
        if proc_info.uid != cred.uid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer uid changed during inspection",
            ));
        }
        // SAFETY: `geteuid` has no preconditions and always succeeds.
        let daemon_euid = unsafe { libc::geteuid() };
        Ok(PeerCredentials {
            uid: cred.uid,
            pid: cred.pid as u32,
            start_time_us: proc_info.start_time_us,
            is_local_owner: cred.uid == daemon_euid,
            origin: PeerOrigin::UnixSocket,
        })
    }

    pub fn still_same_process(peer: &PeerCredentials) -> bool {
        if peer.origin != PeerOrigin::UnixSocket {
            return false;
        }
        read_process_identity(peer.pid).is_some_and(|p| p.start_time_us == peer.start_time_us)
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

/// Reads the live OS process identity (`ppid`, `pgid`, `tpgid`, `uid`, start time) for `pid`.
#[cfg(unix)]
pub fn read_process_identity(pid: u32) -> Option<ProcessIdentity> {
    platform::read_process_identity(pid)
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
    fn loopback_owner_is_distinct_from_unix_peer() {
        let loopback = PeerCredentials::loopback_owner(501);
        assert!(loopback.is_local_owner);
        assert!(loopback.is_loopback_workbench());
        assert!(!still_same_process(&loopback));
    }
}

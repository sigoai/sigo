//! Process signals, liveness, and kernel-reported identity.

use std::io;
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

/// Signals that Sigo sends to processes it supervises.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Interrupt,
    Kill,
    Terminate,
    User1,
}

impl Signal {
    fn number(self) -> libc::c_int {
        match self {
            Self::Interrupt => libc::SIGINT,
            Self::Kill => libc::SIGKILL,
            Self::Terminate => libc::SIGTERM,
            Self::User1 => libc::SIGUSR1,
        }
    }
}

/// Kernel snapshot of one live process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub pid: u32,
    pub parent: u32,
    pub group: u32,
    /// Foreground process group of the controlling terminal; not positive without one.
    pub foreground_group: i32,
    pub uid: u32,
    /// Kernel start identity (macOS: epoch microseconds; Linux: clock ticks since boot).
    pub started: u64,
    /// `started` converted to microseconds, from the same platform-specific origin.
    pub start_time_us: u64,
    /// Approximate start time in Unix epoch milliseconds.
    pub started_at_ms: i64,
}

/// Sends `signal` to exactly one process.
pub fn signal_process(pid: u32, signal: Signal) -> io::Result<()> {
    send(positive_pid(pid)?, signal.number())
}

/// Sends `signal` to every process in the group led by `group`.
pub fn signal_process_group(group: u32, signal: Signal) -> io::Result<()> {
    let group = positive_pid(group)?;
    if group == 1 {
        // `kill(-1)` addresses every process that the user may signal.
        return Err(invalid_pid());
    }
    send(-group, signal.number())
}

/// Moves this process into a process group of its own, so a signal to the caller's group does not
/// reach it. Fails for a session leader, which already leads its group.
pub fn lead_own_process_group() -> io::Result<()> {
    // SAFETY: `setpgid` takes plain integers and accesses no memory of this process.
    if unsafe { libc::setpgid(0, 0) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Starts `command` in a session of its own, without the terminal of this process. The child leads a
/// process group with its own id.
pub fn detach_from_terminal(command: &mut Command) {
    // SAFETY: `lead_own_session` runs between `fork` and `exec`. It calls only `setsid`, which is
    // async-signal-safe, and reads `errno`; it allocates nothing and takes no lock.
    unsafe {
        command.pre_exec(lead_own_session);
    }
}

fn lead_own_session() -> io::Result<()> {
    // SAFETY: `setsid` takes no arguments and accesses no memory of this process.
    if unsafe { libc::setsid() } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The path of this executable without symlinks. On macOS `std::env::current_exe` returns the
/// symlink that started it, which names the selected runtime and not this one.
pub fn current_executable() -> io::Result<PathBuf> {
    std::env::current_exe()?.canonicalize()
}

/// Reports whether `pid` exists, including zombies and processes of other users.
pub fn is_process_alive(pid: u32) -> bool {
    let Ok(pid) = positive_pid(pid) else {
        return false;
    };
    match send(pid, 0) {
        Ok(()) => true,
        Err(error) => error.raw_os_error() == Some(libc::EPERM),
    }
}

/// Reads the identity of a live process. Zombies and unreadable processes return `None`.
pub fn inspect_process(pid: u32) -> Option<ProcessIdentity> {
    inspect::inspect(positive_pid(pid).ok()?)
}

/// The file that a live process runs, or `None` when the kernel no longer knows a path for it.
pub fn executable_path(pid: u32) -> Option<PathBuf> {
    inspect::executable_path(positive_pid(pid).ok()?).filter(|path| path.is_file())
}

/// Rejects the zero and negative values that `kill` treats as wildcards.
fn positive_pid(pid: u32) -> io::Result<libc::pid_t> {
    libc::pid_t::try_from(pid)
        .ok()
        .filter(|&pid| pid > 0)
        .ok_or_else(invalid_pid)
}

fn invalid_pid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "invalid process or group ID")
}

fn send(target: libc::pid_t, signal: libc::c_int) -> io::Result<()> {
    // SAFETY: `kill` takes plain integers and accesses no memory of this process.
    if unsafe { libc::kill(target, signal) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
mod inspect {
    use std::ffi::OsString;
    use std::mem::{MaybeUninit, size_of};
    use std::os::unix::ffi::OsStringExt;
    use std::path::PathBuf;

    use super::ProcessIdentity;

    pub(super) fn executable_path(pid: libc::pid_t) -> Option<PathBuf> {
        let mut path = vec![0_u8; usize::try_from(libc::PROC_PIDPATHINFO_MAXSIZE).ok()?];
        let size = u32::try_from(path.len()).ok()?;
        // SAFETY: `path` is a writable buffer of exactly `size` bytes.
        let written = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), size) };
        path.truncate(usize::try_from(written).ok().filter(|&length| length > 0)?);
        Some(OsString::from_vec(path).into())
    }

    pub(super) fn inspect(pid: libc::pid_t) -> Option<ProcessIdentity> {
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::zeroed();
        let size = libc::c_int::try_from(size_of::<libc::proc_bsdinfo>()).ok()?;
        // SAFETY: `info` is a writable buffer of exactly `size` bytes.
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if written != size {
            return None;
        }
        // SAFETY: the buffer was zeroed and then filled, and every field is a plain integer.
        let info = unsafe { info.assume_init() };
        let started = info
            .pbi_start_tvsec
            .saturating_mul(1_000_000)
            .saturating_add(info.pbi_start_tvusec);
        if i64::from(info.pbi_pid) != i64::from(pid)
            || info.pbi_status == libc::SZOMB
            || started == 0
        {
            return None;
        }
        Some(ProcessIdentity {
            pid: info.pbi_pid,
            parent: info.pbi_ppid,
            group: info.pbi_pgid,
            // The kernel stores a signed process group in this unsigned field.
            foreground_group: info.e_tpgid.cast_signed(),
            uid: info.pbi_uid,
            started,
            start_time_us: started,
            started_at_ms: i64::try_from(started / 1_000).ok()?,
        })
    }
}

#[cfg(target_os = "linux")]
mod inspect {
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    use std::path::PathBuf;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use super::ProcessIdentity;

    pub(super) fn executable_path(pid: libc::pid_t) -> Option<PathBuf> {
        fs::read_link(format!("/proc/{pid}/exe")).ok()
    }

    pub(super) fn inspect(pid: libc::pid_t) -> Option<ProcessIdentity> {
        let proc_dir = format!("/proc/{pid}");
        let before = fs::metadata(&proc_dir).ok()?;
        let stat = fs::read_to_string(format!("{proc_dir}/stat")).ok()?;
        // A different inode means that the PID was reused during the read.
        if fs::metadata(&proc_dir).ok()?.ino() != before.ino() {
            return None;
        }

        // The command name is parenthesized and may itself contain spaces and parentheses.
        let (_, after_name) = stat.rsplit_once(") ")?;
        let fields: Vec<&str> = after_name.split_whitespace().collect();
        if *fields.first()? == "Z" {
            return None;
        }
        let started: u64 = fields.get(19)?.parse().ok()?;
        let ticks_per_second = clock_ticks_per_second();
        let since_boot_ms = i64::try_from(started.saturating_mul(1_000) / ticks_per_second).ok()?;
        Some(ProcessIdentity {
            pid: u32::try_from(pid).ok()?,
            parent: fields.get(1)?.parse().ok()?,
            group: fields.get(2)?.parse().ok()?,
            foreground_group: fields.get(5)?.parse().ok()?,
            uid: before.uid(),
            started,
            start_time_us: started.saturating_mul(1_000_000) / ticks_per_second,
            started_at_ms: boot_time_ms()?.saturating_add(since_boot_ms),
        })
    }

    fn clock_ticks_per_second() -> u64 {
        // SAFETY: `sysconf` takes a plain integer and has no preconditions.
        let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        u64::try_from(ticks)
            .ok()
            .filter(|&ticks| ticks > 0)
            .unwrap_or(100)
    }

    fn boot_time_ms() -> Option<i64> {
        let uptime = fs::read_to_string("/proc/uptime").ok()?;
        let uptime_seconds: f64 = uptime.split_whitespace().next()?.parse().ok()?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
        let now_ms = i64::try_from(now.as_millis()).ok()?;
        let uptime_ms = i64::try_from(
            Duration::try_from_secs_f64(uptime_seconds)
                .ok()?
                .as_millis(),
        )
        .ok()?;
        Some(now_ms.saturating_sub(uptime_ms))
    }
}

// Process open-file inspection (macOS libproc / Linux procfs).
pub fn open_files_for_pid(pid: u32) -> io::Result<Vec<PathBuf>> {
    if pid == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "pid must be non-zero",
        ));
    }
    platform::open_files_for_pid(pid)
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::OsStr;
    use std::io;
    use std::mem::{MaybeUninit, size_of};
    use std::os::unix::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::ptr;

    const PROC_PIDLISTFDS: libc::c_int = 1;
    const PROC_PIDFDVNODEPATHINFO: libc::c_int = 2;
    const PROX_FDTYPE_VNODE: u32 = 1;

    // Mirrors `struct proc_fileinfo` and `struct vnode_fdinfowithpath` from `<sys/proc_info.h>`.
    #[repr(C)]
    #[expect(
        clippy::struct_field_names,
        reason = "field names mirror `struct proc_fileinfo` in <sys/proc_info.h> so the layout can be checked against the header"
    )]
    struct ProcFileInfo {
        fi_openflags: u32,
        fi_status: u32,
        fi_offset: libc::off_t,
        fi_type: i32,
        fi_guardflags: u32,
    }

    #[repr(C)]
    struct VnodeFdInfoWithPath {
        pfi: ProcFileInfo,
        pvip: libc::vnode_info_path,
    }

    pub(super) fn open_files_for_pid(pid: u32) -> io::Result<Vec<PathBuf>> {
        let pid_t = libc::pid_t::try_from(pid).map_err(|_| {
            io::Error::new(io::ErrorKind::InvalidInput, "pid exceeds platform pid_t")
        })?;

        // First call with null buffer returns the current byte size of the fd list.
        // SAFETY: `proc_pidinfo` accepts a null pointer and zero length to query the required size.
        let required = unsafe { libc::proc_pidinfo(pid_t, PROC_PIDLISTFDS, 0, ptr::null_mut(), 0) };
        if required < 0 {
            return Err(io::Error::last_os_error());
        }
        if required == 0 {
            // Confirm whether the process still exists; `kill(pid, 0)` returns ESRCH if gone.
            // SAFETY: signal 0 only checks process existence/permission.
            if unsafe { libc::kill(pid_t, 0) } != 0 {
                return Err(io::Error::last_os_error());
            }
            return Ok(Vec::new());
        }

        let fd_size = size_of::<libc::proc_fdinfo>();
        let estimated = (usize::try_from(required).unwrap_or(0) / fd_size).saturating_add(32);
        let mut fds = vec![MaybeUninit::<libc::proc_fdinfo>::zeroed(); estimated];
        let buf_bytes = libc::c_int::try_from(estimated.saturating_mul(fd_size))
            .map_err(|_| io::Error::new(io::ErrorKind::OutOfMemory, "fd buffer overflow"))?;

        // SAFETY: `fds` has capacity `buf_bytes` bytes of writable `proc_fdinfo` entries.
        let written = unsafe {
            libc::proc_pidinfo(
                pid_t,
                PROC_PIDLISTFDS,
                0,
                fds.as_mut_ptr().cast(),
                buf_bytes,
            )
        };
        if written < 0 {
            return Err(io::Error::last_os_error());
        }
        let count = (usize::try_from(written).unwrap_or(0) / fd_size).min(fds.len());

        let expected_vnode = libc::c_int::try_from(size_of::<VnodeFdInfoWithPath>())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "vnode info size overflow"))?;
        let mut paths = Vec::new();
        for slot in fds.get(..count).unwrap_or_default() {
            // SAFETY: `proc_pidinfo` initialized the first `count` `proc_fdinfo` entries.
            let fd_info = unsafe { slot.assume_init() };
            if fd_info.proc_fdtype != PROX_FDTYPE_VNODE {
                continue;
            }
            let mut vnode = MaybeUninit::<VnodeFdInfoWithPath>::zeroed();
            // SAFETY: `vnode` is a writable `vnode_fdinfowithpath` buffer of `expected_vnode` bytes.
            let vnode_written = unsafe {
                libc::proc_pidfdinfo(
                    pid_t,
                    fd_info.proc_fd,
                    PROC_PIDFDVNODEPATHINFO,
                    vnode.as_mut_ptr().cast(),
                    expected_vnode,
                )
            };
            if vnode_written != expected_vnode {
                continue;
            }
            // SAFETY: `proc_pidfdinfo` filled all `expected_vnode` bytes.
            let vnode = unsafe { vnode.assume_init() };
            let raw = vnode.pvip.vip_path.as_flattened();
            let Some(nul_pos) = raw.iter().position(|&b| b == 0) else {
                continue;
            };
            if nul_pos == 0 {
                continue;
            }
            let bytes: Vec<u8> = raw
                .get(..nul_pos)
                .unwrap_or_default()
                .iter()
                .map(|&b| b.cast_unsigned())
                .collect();
            paths.push(PathBuf::from(OsStr::from_bytes(&bytes)));
        }
        Ok(paths)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;
    use std::io;
    use std::path::PathBuf;

    pub(super) fn open_files_for_pid(pid: u32) -> io::Result<Vec<PathBuf>> {
        let fd_dir = format!("/proc/{pid}/fd");
        let entries = fs::read_dir(fd_dir)?;
        let mut paths = Vec::new();
        for entry in entries.flatten() {
            let Ok(target) = fs::read_link(entry.path()) else {
                continue;
            };
            if target.is_absolute() {
                paths.push(target);
            }
        }
        Ok(paths)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod platform {
    use std::io;
    use std::path::PathBuf;

    pub fn open_files_for_pid(_pid: u32) -> io::Result<Vec<PathBuf>> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "open_files_for_pid is unsupported on this platform",
        ))
    }
}

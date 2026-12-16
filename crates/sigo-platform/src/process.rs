//! Process signals, liveness, and kernel-reported identity.

use std::io;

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
    use std::mem::{MaybeUninit, size_of};

    use super::ProcessIdentity;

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
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::ProcessIdentity;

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
        Some(now_ms.saturating_sub((uptime_seconds * 1_000.0) as i64))
    }
}

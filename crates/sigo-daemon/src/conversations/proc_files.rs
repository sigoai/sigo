//! Shared process open-file inspection for local agent conversation discovery
//! (ADR-0086, SIGO-1032, reused by SIGO-1033 and SIGO-1034).
//!
//! Returned paths are OS-resolved canonical paths (for example `/private/tmp/...` on macOS).

use std::io;
use std::path::PathBuf;

/// Returns the file paths currently held open by the local process `pid`.
///
/// On macOS this queries `libproc` (`proc_pidinfo` / `proc_pidfdinfo`); on Linux it inspects
/// `/proc/<pid>/fd`. Returns an error if `pid == 0`, if the process does not exist, or if the
/// platform does not support open-file inspection.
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

    pub fn open_files_for_pid(pid: u32) -> io::Result<Vec<PathBuf>> {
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
        let estimated = (required as usize / fd_size).saturating_add(32);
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
        let count = (written as usize / fd_size).min(fds.len());

        let expected_vnode = size_of::<VnodeFdInfoWithPath>() as libc::c_int;
        let mut paths = Vec::new();
        for slot in &fds[..count] {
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
            let bytes: Vec<u8> = raw[..nul_pos].iter().map(|&b| b as u8).collect();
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

    pub fn open_files_for_pid(pid: u32) -> io::Result<Vec<PathBuf>> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    #[test]
    fn rejects_zero_pid() {
        let err = open_files_for_pid(0).expect_err("pid 0 must fail");
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn lists_file_held_open_by_real_child_process_and_errors_after_exit() {
        let dir = std::env::temp_dir().join(format!(
            "sigo-proc-files-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("held.lock");
        let file = File::create(&target).unwrap();
        let canonical = fs::canonicalize(&target).unwrap();

        // Spawn a real child process with stdin redirected from `target` so the child holds an open
        // vnode fd to `target` without needing any shell or external helper script.
        let mut child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::from(file))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep child");

        let pid = child.id();
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut found = false;
        while Instant::now() < deadline {
            if let Ok(files) = open_files_for_pid(pid)
                && files.iter().any(|p| p == &canonical)
            {
                found = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let _ = child.kill();
        let _ = child.wait();
        let after_exit = open_files_for_pid(pid);
        let _ = fs::remove_dir_all(&dir);

        assert!(
            found,
            "expected open_files_for_pid({pid}) to include {}",
            canonical.display()
        );
        assert!(
            after_exit.is_err(),
            "expected open_files_for_pid({pid}) to fail after process exits, got {after_exit:?}"
        );
    }
}

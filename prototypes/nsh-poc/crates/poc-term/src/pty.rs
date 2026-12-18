//! Minimal PTY: forkpty + `zsh -f` (or any argv). PROTOTYPE.
use std::ffi::CString;
use std::os::fd::RawFd;

pub struct Pty {
    pub fd: RawFd,
    pub pid: libc::pid_t,
}

impl Pty {
    pub fn spawn(argv: &[&str], env: &[(&str, &str)], cols: u16, rows: u16, cwd: Option<&str>) -> std::io::Result<Self> {
        let mut fd: libc::c_int = -1;
        let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
        let c_argv: Vec<CString> = argv.iter().map(|a| CString::new(*a).unwrap()).collect();
        let c_env: Vec<CString> = env.iter().map(|(k, v)| CString::new(format!("{k}={v}")).unwrap()).collect();
        let c_cwd = cwd.map(|c| CString::new(c).unwrap());
        // SAFETY: forkpty; the child only calls async-signal-safe functions before exec.
        let pid = unsafe { libc::forkpty(&mut fd, std::ptr::null_mut(), std::ptr::null_mut(), &ws as *const _ as *mut _) };
        if pid < 0 {
            return Err(std::io::Error::last_os_error());
        }
        if pid == 0 {
            // SAFETY: child process.
            unsafe {
                if let Some(c) = &c_cwd {
                    libc::chdir(c.as_ptr());
                }
                let mut argp: Vec<*const libc::c_char> = c_argv.iter().map(|a| a.as_ptr()).collect();
                argp.push(std::ptr::null());
                let mut envp: Vec<*const libc::c_char> = c_env.iter().map(|a| a.as_ptr()).collect();
                envp.push(std::ptr::null());
                libc::execve(argp[0], argp.as_ptr(), envp.as_ptr());
                libc::_exit(127);
            }
        }
        Ok(Self { fd, pid })
    }

    pub fn write_all(&self, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            // SAFETY: valid fd.
            let n = unsafe { libc::write(self.fd, bytes.as_ptr().cast(), bytes.len()) };
            if n <= 0 {
                if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return;
            }
            bytes = &bytes[n as usize..];
        }
    }

    pub fn read(&self, buf: &mut [u8]) -> isize {
        // SAFETY: valid fd and buffer.
        unsafe { libc::read(self.fd, buf.as_mut_ptr().cast(), buf.len()) }
    }

    pub fn resize(&self, cols: u16, rows: u16, xpix: u16, ypix: u16) {
        let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: xpix, ws_ypixel: ypix };
        // SAFETY: valid fd.
        unsafe { libc::ioctl(self.fd, libc::TIOCSWINSZ, &ws) };
    }
}

impl Drop for Pty {
    fn drop(&mut self) {
        // SAFETY: owned fd / child.
        unsafe {
            libc::kill(self.pid, libc::SIGHUP);
            libc::close(self.fd);
        }
    }
}

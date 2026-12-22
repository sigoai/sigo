//! Terminal modes, size, and interruptible reads.

use std::io;
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd};
use std::time::Duration;

/// How much terminal processing a [`RawTerminalGuard`] turns off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawMode {
    /// Every byte passes through unchanged in both directions (`cfmakeraw`).
    Full,
    /// Keys arrive one at a time and without echo, and Ctrl+C is an ordinary key. Output
    /// processing stays on, so `\n` still starts a new line.
    KeysWithOutputProcessing,
    /// Keys arrive one at a time and without echo, but Ctrl+C still interrupts the process.
    KeysWithSignals,
}

/// Keeps a terminal in raw mode and restores its original settings on drop.
pub struct RawTerminalGuard<F: AsFd> {
    terminal: F,
    original: libc::termios,
    restore: libc::c_int,
}

impl<F: AsFd> RawTerminalGuard<F> {
    /// Fails when `terminal` is not a terminal.
    pub fn enter(terminal: F, mode: RawMode) -> io::Result<Self> {
        let fd = terminal.as_fd();
        let mut original = MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `original` is writable.
        check(unsafe { libc::tcgetattr(fd.as_raw_fd(), original.as_mut_ptr()) })?;
        // SAFETY: `tcgetattr` succeeded, so it filled `original`.
        let original = unsafe { original.assume_init() };

        let mut raw = original;
        match mode {
            // SAFETY: `raw` is an initialized `termios`.
            RawMode::Full => unsafe { libc::cfmakeraw(&raw mut raw) },
            RawMode::KeysWithOutputProcessing => {
                raw.c_iflag &=
                    !(libc::BRKINT | libc::ICRNL | libc::INPCK | libc::ISTRIP | libc::IXON);
                raw.c_cflag |= libc::CS8;
                raw.c_lflag &= !(libc::ECHO | libc::ICANON | libc::IEXTEN | libc::ISIG);
                read_single_bytes(&mut raw);
            }
            RawMode::KeysWithSignals => {
                raw.c_lflag &= !(libc::ICANON | libc::ECHO);
                read_single_bytes(&mut raw);
            }
        }
        set_attributes(fd, libc::TCSANOW, &raw)?;

        let restore = match mode {
            // Flushing clears PENDIN on macOS, so the restored settings equal the original ones.
            RawMode::Full | RawMode::KeysWithSignals => libc::TCSAFLUSH,
            // The session goes on after this mode ends, so keep what the user already typed.
            RawMode::KeysWithOutputProcessing => libc::TCSANOW,
        };
        Ok(Self {
            terminal,
            original,
            restore,
        })
    }
}

impl<F: AsFd> Drop for RawTerminalGuard<F> {
    fn drop(&mut self) {
        // Nothing can be done when the terminal is already gone.
        let _ = set_attributes(self.terminal.as_fd(), self.restore, &self.original);
    }
}

fn read_single_bytes(settings: &mut libc::termios) {
    settings.c_cc[libc::VMIN] = 1;
    settings.c_cc[libc::VTIME] = 0;
}

fn set_attributes(
    fd: BorrowedFd<'_>,
    when: libc::c_int,
    settings: &libc::termios,
) -> io::Result<()> {
    // SAFETY: `settings` is an initialized `termios`.
    check(unsafe { libc::tcsetattr(fd.as_raw_fd(), when, settings) })
}

fn check(status: libc::c_int) -> io::Result<()> {
    if status == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalSize {
    pub columns: u16,
    pub rows: u16,
}

/// `None` when `terminal` is not a terminal or reports an empty size.
pub fn terminal_size(terminal: impl AsFd) -> Option<TerminalSize> {
    let mut size = MaybeUninit::<libc::winsize>::zeroed();
    let fd = terminal.as_fd().as_raw_fd();
    // SAFETY: `TIOCGWINSZ` writes one `winsize`, for which `size` has room.
    check(unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, size.as_mut_ptr()) }).ok()?;
    // SAFETY: `winsize` holds only integers and was zeroed first.
    let size = unsafe { size.assume_init() };
    (size.ws_col > 0 && size.ws_row > 0).then_some(TerminalSize {
        columns: size.ws_col,
        rows: size.ws_row,
    })
}

/// Reads what is available within `timeout`, bypassing the buffer of `std::io::Stdin`.
///
/// `None` means that nothing arrived in time or a signal interrupted the wait. `Some(0)` is the
/// end of the input.
pub fn read_timeout(
    input: impl AsFd,
    buffer: &mut [u8],
    timeout: Duration,
) -> io::Result<Option<usize>> {
    let fd = input.as_fd().as_raw_fd();
    let mut poll = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    let timeout = libc::c_int::try_from(timeout.as_millis()).unwrap_or(libc::c_int::MAX);
    // SAFETY: `poll` is one writable `pollfd`.
    match unsafe { libc::poll(&raw mut poll, 1, timeout) } {
        0 => return Ok(None),
        -1 => return interrupted_or_error(),
        _ => {}
    }
    if poll.revents & (libc::POLLERR | libc::POLLNVAL) != 0 {
        return Err(io::Error::other("input descriptor is not readable"));
    }
    // SAFETY: `buffer` is writable for its length.
    let count = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
    match usize::try_from(count) {
        Ok(count) => Ok(Some(count)),
        Err(_) => interrupted_or_error(),
    }
}

fn interrupted_or_error() -> io::Result<Option<usize>> {
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::Interrupted {
        return Ok(None);
    }
    Err(error)
}

/// Opens a pseudo-terminal and returns its controlling side and its terminal side.
#[cfg(feature = "test-support")]
pub fn open_pseudo_terminal() -> io::Result<(std::os::fd::OwnedFd, std::os::fd::OwnedFd)> {
    use std::os::fd::{FromRawFd, OwnedFd};
    use std::ptr::null_mut;

    let (mut controller, mut terminal) = (-1, -1);
    // SAFETY: both descriptors are writable, and the null arguments select the defaults.
    check(unsafe {
        libc::openpty(
            &raw mut controller,
            &raw mut terminal,
            null_mut(),
            null_mut(),
            null_mut(),
        )
    })?;
    // SAFETY: `openpty` succeeded, so `controller` is open and has no other owner.
    let controller = unsafe { OwnedFd::from_raw_fd(controller) };
    // SAFETY: `openpty` succeeded, so `terminal` is open and has no other owner.
    let terminal = unsafe { OwnedFd::from_raw_fd(terminal) };
    Ok((controller, terminal))
}

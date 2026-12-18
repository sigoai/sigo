//! File descriptors that cross an `exec` boundary.

use std::collections::BTreeSet;
use std::io;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::sync::Mutex;

use sigo_types::sync::MutexExt;

const LAST_STDIO_FD: libc::c_int = 2;

/// Descriptors owned by live [`InheritableFd`] guards.
///
/// The lock also serializes every close-on-exec change in this module, so a descriptor can never
/// look inherited to [`adopt_inherited_fd`] while this process already owns it.
static GUARDED: Mutex<BTreeSet<libc::c_int>> = Mutex::new(BTreeSet::new());

/// Duplicate of a descriptor that child processes inherit.
///
/// Every process spawned while the guard is alive receives the descriptor, so drop the guard as
/// soon as the intended child has started.
#[derive(Debug)]
pub struct InheritableFd {
    /// `None` only while dropping.
    fd: Option<OwnedFd>,
    number: libc::c_int,
}

impl InheritableFd {
    pub fn duplicate(source: impl AsFd) -> io::Result<Self> {
        let fd = source.as_fd().try_clone_to_owned()?;
        let number = fd.as_raw_fd();
        let mut guarded = GUARDED.lock_unpoisoned();
        set_close_on_exec(fd.as_fd(), false)?;
        guarded.insert(number);
        Ok(Self {
            fd: Some(fd),
            number,
        })
    }

    /// Descriptor number to pass to the child, which calls [`adopt_inherited_fd`] with it.
    pub fn number(&self) -> u32 {
        self.number.unsigned_abs()
    }
}

impl Drop for InheritableFd {
    fn drop(&mut self) {
        let mut guarded = GUARDED.lock_unpoisoned();
        // Close before releasing the number, and release it before another thread can reuse it.
        drop(self.fd.take());
        guarded.remove(&self.number);
    }
}

/// Takes ownership of a descriptor that this process inherited from its parent.
///
/// Only a descriptor without the close-on-exec flag can have been inherited. The standard library
/// sets that flag on everything it opens, and adoption sets it too, so descriptors that already
/// have an owner in this process are rejected, as are the standard streams.
pub fn adopt_inherited_fd(number: u32) -> io::Result<OwnedFd> {
    let raw = libc::c_int::try_from(number)
        .ok()
        .filter(|&raw| raw > LAST_STDIO_FD)
        .ok_or_else(not_inherited)?;
    let guarded = GUARDED.lock_unpoisoned();
    if guarded.contains(&raw) {
        return Err(not_inherited());
    }
    // SAFETY: `raw` is not -1. If it is not open, the flag check below fails with `EBADF` before
    // the descriptor is used for anything else.
    let borrowed = unsafe { BorrowedFd::borrow_raw(raw) };
    if descriptor_flags(borrowed)? & libc::FD_CLOEXEC != 0 {
        return Err(not_inherited());
    }
    set_close_on_exec(borrowed, true)?;
    // SAFETY: `raw` is open, and the checks above show that it was inherited and that nothing in
    // this process owns it yet. Setting close-on-exec makes any later adoption fail.
    Ok(unsafe { OwnedFd::from_raw_fd(raw) })
}

fn not_inherited() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "file descriptor was not inherited from the parent process",
    )
}

fn descriptor_flags(fd: BorrowedFd<'_>) -> io::Result<libc::c_int> {
    // SAFETY: `F_GETFD` takes no argument and accesses no memory.
    let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFD) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(flags)
}

pub(crate) fn set_close_on_exec(fd: BorrowedFd<'_>, enabled: bool) -> io::Result<()> {
    let flags = descriptor_flags(fd)?;
    let flags = if enabled {
        flags | libc::FD_CLOEXEC
    } else {
        flags & !libc::FD_CLOEXEC
    };
    // SAFETY: `F_SETFD` takes an integer argument and accesses no memory.
    if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

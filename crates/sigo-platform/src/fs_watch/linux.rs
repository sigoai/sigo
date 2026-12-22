//! One inotify instance and one blocked thread for each watched tree.

use std::collections::HashMap;
use std::ffi::{CString, OsStr};
use std::fs::{self, File};
use std::io::{self, PipeWriter, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::thread::{self, JoinHandle};

use super::{Exclusions, FsChange, FsEvent, FsEventSink, WatchScope};

const WATCH_MASK: u32 = libc::IN_CREATE
    | libc::IN_DELETE
    | libc::IN_MODIFY
    | libc::IN_CLOSE_WRITE
    | libc::IN_MOVED_FROM
    | libc::IN_MOVED_TO
    | libc::IN_ATTRIB;
const READ_BUFFER_BYTES: usize = 32 * 1024;
const HEADER_BYTES: usize = size_of::<libc::inotify_event>();

pub(super) struct Subscription {
    wake: PipeWriter,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        // The thread ends as soon as the pipe is readable.
        let _ = self.wake.write_all(&[1]);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub(super) fn watch(scope: &WatchScope, sink: FsEventSink) -> io::Result<Subscription> {
    let mut tree = WatchedTree {
        inotify: open_inotify()?,
        exclusions: Exclusions::new(scope),
        directories: HashMap::new(),
        sink,
    };
    // `std::io::pipe` uses `pipe2` with close-on-exec.
    let (stopped, wake) = io::pipe()?;
    tree.add_recursively(&scope.root);
    #[expect(
        clippy::disallowed_methods,
        reason = "blocking inotify reader; Subscription wakes and joins it on drop"
    )]
    let thread = thread::Builder::new()
        .name("sigo-files-inotify".to_owned())
        .spawn(move || tree.run(&stopped))?;
    Ok(Subscription {
        wake,
        thread: Some(thread),
    })
}

fn open_inotify() -> io::Result<File> {
    // SAFETY: the call takes only flags.
    let fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the kernel returned a new descriptor that nothing else owns.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) }.into())
}

struct WatchedTree {
    inotify: File,
    exclusions: Exclusions,
    /// Watched directories by watch descriptor.
    directories: HashMap<i32, PathBuf>,
    sink: FsEventSink,
}

impl WatchedTree {
    /// Watches `directory` and everything below it. Directories that vanish or cannot be read are
    /// skipped.
    fn add_recursively(&mut self, directory: &Path) {
        if self.exclusions.contains(directory) {
            return;
        }
        let Ok(path) = CString::new(directory.as_os_str().as_bytes()) else {
            return;
        };
        // SAFETY: `path` is NUL-terminated.
        let watch =
            unsafe { libc::inotify_add_watch(self.inotify.as_raw_fd(), path.as_ptr(), WATCH_MASK) };
        if watch < 0 {
            return;
        }
        self.directories.insert(watch, directory.to_path_buf());
        let Ok(entries) = fs::read_dir(directory) else {
            return;
        };
        for entry in entries.flatten() {
            // The type of a symbolic link is not a directory, so links are not followed.
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                self.add_recursively(&entry.path());
            }
        }
    }

    fn run(mut self, stopped: &impl AsRawFd) {
        let mut buffer = vec![0; READ_BUFFER_BYTES];
        while wait_for_events(&self.inotify, stopped).unwrap_or(false) {
            // The descriptor does not block, so the read fails once every event is consumed.
            while let Ok(length @ 1..) = (&self.inotify).read(&mut buffer) {
                // `read` never reports more bytes than the buffer holds.
                let mut events = buffer.get(..length).unwrap_or_default();
                while let Some((event, rest)) = RawEvent::parse(events) {
                    events = rest;
                    self.handle(&event);
                }
            }
        }
    }

    fn handle(&mut self, event: &RawEvent<'_>) {
        let has = |flags| event.mask & flags != 0;
        if has(libc::IN_Q_OVERFLOW) {
            (self.sink)(FsEvent::Overflow);
            return;
        }
        // Events about a watched directory itself have no name; its parent reports them too.
        let Some(directory) = self.directories.get(&event.watch) else {
            return;
        };
        if event.name.is_empty() {
            return;
        }
        let path = directory.join(event.name);
        let appeared = has(libc::IN_CREATE | libc::IN_MOVED_TO);
        if appeared && has(libc::IN_ISDIR) {
            self.add_recursively(&path);
        }
        let change = if has(libc::IN_DELETE | libc::IN_MOVED_FROM) {
            FsChange::Delete
        } else if appeared {
            FsChange::Create
        } else {
            FsChange::Update
        };
        (self.sink)(FsEvent::Changed { path, change });
    }
}

/// Blocks until `inotify` has events (`true`) or the subscription ends (`false`).
fn wait_for_events(inotify: &impl AsRawFd, stopped: &impl AsRawFd) -> io::Result<bool> {
    let descriptor = |fd: &dyn AsRawFd| libc::pollfd {
        fd: fd.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        let mut descriptors = [descriptor(inotify), descriptor(stopped)];
        // SAFETY: `descriptors` holds two writable entries.
        if unsafe { libc::poll(descriptors.as_mut_ptr(), 2, -1) } >= 0 {
            let [inotify, stopped] = descriptors;
            if stopped.revents != 0 {
                return Ok(false);
            }
            if inotify.revents & libc::POLLIN != 0 {
                return Ok(true);
            }
            return Err(io::Error::other("inotify descriptor failed"));
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

struct RawEvent<'a> {
    watch: i32,
    mask: u32,
    name: &'a OsStr,
}

impl<'a> RawEvent<'a> {
    /// Splits the first event from the bytes of one read.
    fn parse(bytes: &'a [u8]) -> Option<(Self, &'a [u8])> {
        // The header is `wd`, `mask`, `cookie`, and `len`, each four bytes long.
        let (header, rest) = bytes.split_at_checked(HEADER_BYTES)?;
        let field = |index: usize| {
            let start = index * size_of::<u32>();
            let bytes = header.get(start..start + size_of::<u32>())?;
            Some(u32::from_ne_bytes(bytes.try_into().ok()?))
        };
        let length = usize::try_from(field(3)?).ok()?;
        let (name, rest) = rest.split_at_checked(length)?;
        // The kernel pads the name with NUL bytes.
        let name = name.split(|&byte| byte == 0).next().unwrap_or_default();
        let event = Self {
            watch: field(0)?.cast_signed(),
            mask: field(1)?,
            name: OsStr::from_bytes(name),
        };
        Some((event, rest))
    }
}

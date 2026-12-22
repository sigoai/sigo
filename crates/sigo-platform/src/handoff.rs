//! Open descriptors passed to another running process over a Unix socket (`SCM_RIGHTS`).
//!
//! A child process inherits descriptors through [`crate::fd`] instead.

use std::io;
use std::mem::{MaybeUninit, size_of, size_of_val};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::ptr;

use crate::fd::set_close_on_exec;

/// Most descriptors in one message; both kernels accept at least this many.
pub const MAX_DESCRIPTORS: usize = 128;

/// Sends duplicates of `descriptors` together with one placeholder byte.
pub fn send_descriptors(socket: impl AsFd, descriptors: &[BorrowedFd<'_>]) -> io::Result<()> {
    if descriptors.is_empty() {
        return Ok(());
    }
    let mut message = Message::new(descriptors.len())?;
    let header = message.header();
    let payload = payload_bytes(descriptors.len())?;
    // The control buffer has room for one header with `payload` bytes, so the header and its data
    // are inside it.
    // SAFETY: `header` points to the live control buffer of `message`.
    let control = unsafe { libc::CMSG_FIRSTHDR(&raw const header) };
    if control.is_null() {
        return Err(io::Error::other("control buffer is too small"));
    }
    #[cfg_attr(
        any(target_os = "macos", target_env = "musl"),
        expect(
            trivial_numeric_casts,
            reason = "cmsg_len is u32 on macOS and musl but usize on glibc, so the cast is identity here"
        )
    )]
    // SAFETY: `CMSG_LEN` only computes a length from its argument.
    let cmsg_len = unsafe { libc::CMSG_LEN(payload) } as _;
    // SAFETY: `control` is a non-null header inside the control buffer and nothing else aliases it.
    let control_header = unsafe { &mut *control };
    control_header.cmsg_level = libc::SOL_SOCKET;
    control_header.cmsg_type = libc::SCM_RIGHTS;
    control_header.cmsg_len = cmsg_len;
    // SAFETY: `control` is a header inside the control buffer, so its data pointer is too.
    let data = unsafe { libc::CMSG_DATA(control) };
    // SAFETY: `BorrowedFd` has the layout of a raw descriptor, the buffer has `payload` data bytes
    // after the header, and the source and the buffer do not overlap.
    unsafe {
        ptr::copy_nonoverlapping(
            descriptors.as_ptr().cast::<u8>(),
            data,
            size_of_val(descriptors),
        );
    }
    // SAFETY: `header` points into `message`, which outlives the call.
    if unsafe { libc::sendmsg(socket.as_fd().as_raw_fd(), &raw const header, 0) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Receives the descriptors of one message, at most `max`. The result is empty at the end of the
/// stream and for a message without descriptors.
pub fn receive_descriptors(socket: impl AsFd, max: usize) -> io::Result<Vec<OwnedFd>> {
    if max == 0 {
        return Ok(Vec::new());
    }
    let mut message = Message::new(max)?;
    let mut header = message.header();
    // SAFETY: `header` points to the writable buffers of `message`, which outlives the call.
    if unsafe { libc::recvmsg(socket.as_fd().as_raw_fd(), &raw mut header, RECEIVE_FLAGS) } < 0 {
        return Err(io::Error::last_os_error());
    }

    let mut received = Vec::new();
    // The kernel filled the control buffer and `msg_controllen`, so the `CMSG` macros stay inside
    // it. Each descriptor in an `SCM_RIGHTS` message is open and owned by the receiver.
    // SAFETY: `header` points to the control buffer of `message` (see above).
    let mut control = unsafe { libc::CMSG_FIRSTHDR(&raw const header) };
    // SAFETY: `control` is null or a header inside the filled control buffer.
    while let Some(current) = unsafe { control.as_ref() } {
        if current.cmsg_level == libc::SOL_SOCKET && current.cmsg_type == libc::SCM_RIGHTS {
            // `cmsg_len` is `usize` on Linux glibc and `u32` on macOS and Linux musl.
            #[cfg_attr(
                all(target_os = "linux", target_env = "gnu"),
                expect(
                    clippy::unnecessary_cast,
                    trivial_numeric_casts,
                    reason = "`cmsg_len` is already `usize` on glibc"
                )
            )]
            let cmsg_len = current.cmsg_len as usize;
            // SAFETY: `CMSG_LEN` only computes a length from its argument.
            let header_len = unsafe { libc::CMSG_LEN(0) } as usize;
            let payload = cmsg_len.saturating_sub(header_len);
            // SAFETY: `control` is a header inside the filled control buffer.
            let data = unsafe { libc::CMSG_DATA(control) };
            for index in 0..payload / size_of::<libc::c_int>() {
                // SAFETY: descriptor `index` lies within the `payload` bytes after the header.
                let slot = unsafe { data.add(index * size_of::<libc::c_int>()) };
                // SAFETY: `slot` holds one descriptor; the read is unaligned because control data
                // has only byte alignment.
                let raw = unsafe { slot.cast::<libc::c_int>().read_unaligned() };
                // SAFETY: each `SCM_RIGHTS` descriptor is open and owned by the receiver.
                received.push(unsafe { OwnedFd::from_raw_fd(raw) });
            }
        }
        // SAFETY: `header` and `control` point into the filled control buffer.
        control = unsafe { libc::CMSG_NXTHDR(&raw const header, control) };
    }
    for descriptor in &received {
        set_close_on_exec(descriptor.as_fd(), true)?;
    }
    Ok(received)
}

/// Linux sets close-on-exec atomically; macOS has no such flag.
#[cfg(target_os = "linux")]
const RECEIVE_FLAGS: libc::c_int = libc::MSG_CMSG_CLOEXEC;
#[cfg(not(target_os = "linux"))]
const RECEIVE_FLAGS: libc::c_int = 0;

/// Buffers for one placeholder byte and the control data of a message.
struct Message {
    byte: [u8; 1],
    part: libc::iovec,
    /// `u64` elements give the buffer the alignment that `cmsghdr` needs.
    control: Vec<u64>,
    control_bytes: usize,
}

impl Message {
    fn new(descriptors: usize) -> io::Result<Self> {
        let payload = payload_bytes(descriptors)?;
        // SAFETY: `CMSG_SPACE` only computes a size.
        let control_bytes = unsafe { libc::CMSG_SPACE(payload) } as usize;
        Ok(Self {
            byte: [0],
            part: libc::iovec {
                iov_base: ptr::null_mut(),
                iov_len: 1,
            },
            control: vec![0; control_bytes.div_ceil(size_of::<u64>())],
            control_bytes,
        })
    }

    /// Header whose pointers are valid while `self` is neither moved nor dropped.
    fn header(&mut self) -> libc::msghdr {
        self.part.iov_base = self.byte.as_mut_ptr().cast();
        // SAFETY: `msghdr` holds only integers and pointers, for which zero is a valid value.
        let mut header: libc::msghdr = unsafe { MaybeUninit::zeroed().assume_init() };
        header.msg_iov = &raw mut self.part;
        header.msg_iovlen = 1;
        header.msg_control = self.control.as_mut_ptr().cast();
        // glibc types the field as `size_t`; macOS and musl use the 32-bit `socklen_t`.
        #[cfg_attr(
            all(target_os = "linux", target_env = "gnu"),
            expect(
                trivial_numeric_casts,
                reason = "`msg_controllen` is already `usize` on glibc"
            )
        )]
        #[cfg_attr(
            not(all(target_os = "linux", target_env = "gnu")),
            expect(
                clippy::cast_possible_truncation,
                reason = "CMSG_SPACE for at most MAX_DESCRIPTORS descriptors is a few hundred bytes"
            )
        )]
        let controllen = self.control_bytes as _;
        header.msg_controllen = controllen;
        header
    }
}

fn payload_bytes(descriptors: usize) -> io::Result<libc::c_uint> {
    if descriptors > MAX_DESCRIPTORS {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "too many descriptors for one message",
        ));
    }
    libc::c_uint::try_from(descriptors * size_of::<libc::c_int>())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))
}
